import fs from 'node:fs';
import path from 'node:path';
import { Router, type NextFunction, type Request, type Response } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { ROBOT_STRATEGY_CODES } from '../../lib/robotEngine.ts';
import { AuthenticatedRequest, requireFeatureGate, requireUserAuth } from '../middleware/auth.ts';
import {
  createMt5Account,
  deleteMt5Account,
  listMt5Accounts,
  testMt5Connection,
} from '../services/mt5Accounts.ts';
import {
  createCustomRobot,
  createRobot,
  deleteRobot,
  emergencyStopRobots,
  getRobotStats,
  listRobots,
  setRobotActive,
} from '../services/robotTrading.ts';
import {
  authenticateEaToken,
  createEaPairingCode,
  eaHeartbeat,
  listEaAccounts,
  nextEaCommand,
  pairEaBridge,
  reportEaCommandResult,
  revokeEaAccount,
} from '../services/eaBridge.ts';

/**
 * Robot Trading XAU — gerbang VIP Gold (feature gate robot_trading)
 * ditegakkan di API, bukan hanya UI. Tanpa login 401, tier < Gold 403.
 * Mode Paper/Demo/Live; demo/live via EA Bridge di MT5 member (utama,
 * tanpa password MT5) atau MetaApi (fallback). Upload kustom tidak dieksekusi.
 */
export const robotRouter = Router();
robotRouter.use('/member/robots', requireUserAuth, requireFeatureGate('robot_trading'));
robotRouter.use('/member/mt5-accounts', requireUserAuth, requireFeatureGate('robot_trading'));
robotRouter.use('/member/ea-accounts', requireUserAuth, requireFeatureGate('robot_trading'));

const timeWib = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Format jam HH:MM');
const botFields = {
  name: z.string().trim().min(2).max(60),
  timeframe: z.enum(['M5', 'M15']).default('M5'),
  lotSize: z.number().min(0.01).max(5).default(0.01),
  riskPct: z.number().min(0.1).max(10).default(1),
  tpPips: z.number().int().min(10).max(3000).default(150),
  slPips: z.number().int().min(10).max(3000).default(150),
  activeStartWib: timeWib.default('14:00'),
  activeEndWib: timeWib.default('23:00'),
  isActive: z.boolean().default(true),
  executionMode: z.enum(['paper', 'demo', 'live']).default('paper'),
  mt5AccountId: z.number().int().positive().nullable().optional(),
  eaAccountId: z.number().int().positive().nullable().optional(),
  maxDailyLossUsd: z.number().min(1).max(100000).default(50),
  liveRiskConfirmed: z.boolean().optional(),
};

robotRouter.get('/member/robots', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await listRobots(req.user!.id)); } catch (e) { next(e); }
});

robotRouter.post('/member/robots', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z
      .object({ ...botFields, strategy: z.enum(ROBOT_STRATEGY_CODES) })
      .parse(req.body);
    res.status(201).json({ bot: await createRobot(req.user!.id, input) });
  } catch (e) { next(e); }
});

robotRouter.post('/member/robots/custom-upload', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z
      .object({
        ...botFields,
        fileName: z.string().min(1).max(120),
        // maks ~2 MB file => ~2,8 jt karakter base64 (limit JSON app 4mb)
        contentBase64: z.string().min(1).max(2_900_000),
      })
      .parse(req.body);
    const { fileName, contentBase64, ...botInput } = input;
    res.status(201).json({
      bot: await createCustomRobot(req.user!.id, botInput, { fileName, contentBase64 }),
    });
  } catch (e) { next(e); }
});

robotRouter.get('/member/robots/stats', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await getRobotStats(req.user!.id)); } catch (e) { next(e); }
});

robotRouter.patch('/member/robots/:id', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { isActive, liveRiskConfirmed } = z
      .object({ isActive: z.boolean(), liveRiskConfirmed: z.boolean().optional() })
      .parse(req.body);
    res.json({
      bot: await setRobotActive(req.user!.id, Number(req.params.id), isActive, liveRiskConfirmed),
    });
  } catch (e) { next(e); }
});

robotRouter.post('/member/robots/emergency-stop', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { closePositions } = z
      .object({ closePositions: z.boolean().default(false) })
      .parse(req.body ?? {});
    res.json(await emergencyStopRobots(req.user!.id, closePositions));
  } catch (e) { next(e); }
});

// --- Akun Exness MT5 (demo/live) untuk robot ---
robotRouter.get('/member/mt5-accounts', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await listMt5Accounts(req.user!.id)); } catch (e) { next(e); }
});

robotRouter.post('/member/mt5-accounts', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z
      .object({
        mode: z.enum(['demo', 'live']),
        server: z.string().trim().min(3).max(80),
        login: z.string().trim().min(4).max(20),
        password: z.string().min(1).max(128),
        riskAgreed: z.literal(true, {
          message: 'Centang persetujuan risiko dulu.',
        }),
      })
      .parse(req.body);
    const { riskAgreed: _riskAgreed, ...accountInput } = input;
    res.status(201).json({ account: await createMt5Account(req.user!.id, accountInput) });
  } catch (e) { next(e); }
});

robotRouter.post('/member/mt5-accounts/:id/test', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await testMt5Connection(req.user!.id, Number(req.params.id))); } catch (e) { next(e); }
});

robotRouter.delete('/member/mt5-accounts/:id', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await deleteMt5Account(req.user!.id, Number(req.params.id))); } catch (e) { next(e); }
});

robotRouter.delete('/member/robots/:id', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await deleteRobot(req.user!.id, Number(req.params.id))); } catch (e) { next(e); }
});

// --- EA Bridge MT5 (tanpa MetaApi): pairing + akun EA member ---
robotRouter.get('/member/ea-accounts', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await listEaAccounts(req.user!.id)); } catch (e) { next(e); }
});

robotRouter.post('/member/ea-accounts/pairing-code', async (req: AuthenticatedRequest, res, next) => {
  try { res.status(201).json(await createEaPairingCode(req.user!.id)); } catch (e) { next(e); }
});

robotRouter.delete('/member/ea-accounts/:id', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await revokeEaAccount(req.user!.id, Number(req.params.id))); } catch (e) { next(e); }
});

robotRouter.get('/member/ea-accounts/download', (_req: AuthenticatedRequest, res, next) => {
  try {
    const candidates = [
      path.join(process.cwd(), 'ea', 'JuraganFX_Bridge.mq5'),
      path.join(process.cwd(), 'public', 'JuraganFX_Bridge.mq5'),
      path.join(process.cwd(), 'dist', 'JuraganFX_Bridge.mq5'),
    ];
    const file = candidates.find((c) => fs.existsSync(c));
    if (!file) {
      res.status(404).json({ error: 'File EA belum tersedia di server.' });
      return;
    }
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="JuraganFX_Bridge.mq5"');
    res.send(fs.readFileSync(file, 'utf8'));
  } catch (e) { next(e); }
});

// --- API untuk EA di MT5 member (autentikasi token EA, bukan sesi member) ---
const eaPairLimiter = rateLimit({ windowMs: 15 * 60 * 1000, max: 30, standardHeaders: true, legacyHeaders: false });
const eaPollLimiter = rateLimit({ windowMs: 60 * 1000, max: 120, standardHeaders: true, legacyHeaders: false });

const eaAccountInfo = {
  login: z.string().trim().min(4).max(20),
  server: z.string().trim().min(3).max(80),
  mode: z.enum(['demo', 'live']),
  balance: z.number().nullable().optional(),
  equity: z.number().nullable().optional(),
  currency: z.string().max(10).nullable().optional(),
  xauSymbol: z.string().max(30).nullable().optional(),
  algoTrading: z.boolean().nullable().optional(),
};

type EaRequest = Request & { eaAccount?: Awaited<ReturnType<typeof authenticateEaToken>> };
async function requireEaAuth(req: EaRequest, res: Response, next: NextFunction) {
  const header = req.headers.authorization || '';
  const token = header.startsWith('Bearer ') ? header.slice(7) : '';
  const account = await authenticateEaToken(token).catch(() => null);
  if (!account) {
    res.status(401).json({ error: 'Token EA tidak valid atau sudah dicabut. Pairing ulang dari Mini App.' });
    return;
  }
  req.eaAccount = account;
  next();
}

robotRouter.post('/ea-bridge/pair', eaPairLimiter, async (req, res, next) => {
  try {
    const input = z.object({ code: z.string().trim().min(6).max(30), ...eaAccountInfo }).parse(req.body);
    const { code, ...info } = input;
    res.json(await pairEaBridge(code, info));
  } catch (e) { next(e); }
});

robotRouter.post('/ea-bridge/heartbeat', eaPollLimiter, requireEaAuth, async (req: EaRequest, res, next) => {
  try {
    const input = z
      .object({
        ...eaAccountInfo,
        positions: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
        closedDeals: z.array(z.record(z.string(), z.unknown())).max(50).optional(),
      })
      .parse(req.body);
    res.json(await eaHeartbeat(req.eaAccount!, input));
  } catch (e) { next(e); }
});

robotRouter.get('/ea-bridge/next-command', eaPollLimiter, requireEaAuth, async (req: EaRequest, res, next) => {
  try { res.json(await nextEaCommand(req.eaAccount!)); } catch (e) { next(e); }
});

robotRouter.post('/ea-bridge/command-result', eaPollLimiter, requireEaAuth, async (req: EaRequest, res, next) => {
  try {
    const input = z
      .object({
        commandId: z.number().int().positive(),
        success: z.boolean(),
        ticket: z.string().max(40).nullable().optional(),
        orderId: z.string().max(40).nullable().optional(),
        price: z.number().nullable().optional(),
        profitUsd: z.number().nullable().optional(),
        symbol: z.string().max(30).nullable().optional(),
        error: z.string().max(500).nullable().optional(),
        retcode: z.number().int().nullable().optional(),
      })
      .parse(req.body);
    res.json(await reportEaCommandResult(req.eaAccount!, input));
  } catch (e) { next(e); }
});
