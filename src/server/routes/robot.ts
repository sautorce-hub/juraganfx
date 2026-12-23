import { Router } from 'express';
import { z } from 'zod';
import { ROBOT_STRATEGY_CODES } from '../../lib/robotEngine.ts';
import { AuthenticatedRequest, requireFeatureGate, requireUserAuth } from '../middleware/auth.ts';
import {
  createCustomRobot,
  createRobot,
  deleteRobot,
  getRobotStats,
  listRobots,
  setRobotActive,
} from '../services/robotTrading.ts';

/**
 * Robot Trading XAU — gerbang VIP Gold (feature gate robot_trading)
 * ditegakkan di API, bukan hanya UI. Tanpa login 401, tier < Gold 403.
 * Posisi PAPER/latihan harga asli; upload kustom tidak dieksekusi.
 */
export const robotRouter = Router();
robotRouter.use('/member/robots', requireUserAuth, requireFeatureGate('robot_trading'));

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
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    res.json({ bot: await setRobotActive(req.user!.id, Number(req.params.id), isActive) });
  } catch (e) { next(e); }
});

robotRouter.delete('/member/robots/:id', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await deleteRobot(req.user!.id, Number(req.params.id))); } catch (e) { next(e); }
});
