import { Router } from 'express';
import { z } from 'zod';
import { AuthenticatedRequest, requireUserAuth } from '../middleware/auth.ts';
import {
  addMemberJournalEntry,
  analyzeXauChart,
  claimDailyMission,
  closePaperPosition,
  createXauAlert,
  deleteMemberJournalEntry,
  deleteXauAlert,
  getDailyMissions,
  getMemberJournal,
  getMemberNotifications,
  getNotifPrefs,
  getPaperPositions,
  getPoll,
  getTierChallenge,
  getWeeklyLeaderboard,
  listXauAlerts,
  openPaperPosition,
  recordMemberActivity,
  setNotifPrefs,
  setXauAlertActive,
  votePoll,
} from '../services/memberFeatures.ts';

/**
 * Fitur member konsep D — semua asli, tersimpan DB, cukup login
 * (tidak dikunci tier VIP) supaya benar-benar bisa dipakai member.
 */
export const memberRouter = Router();
memberRouter.use('/member', requireUserAuth);

memberRouter.get('/member/alerts', async (req: AuthenticatedRequest, res, next) => {
  try { res.json({ alerts: await listXauAlerts(req.user!.id) }); } catch (e) { next(e); }
});
memberRouter.post('/member/alerts', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { level } = z.object({ level: z.number().positive() }).parse(req.body);
    res.status(201).json({ alert: await createXauAlert(req.user!.id, level) });
  } catch (e) { next(e); }
});
memberRouter.patch('/member/alerts/:id', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { isActive } = z.object({ isActive: z.boolean() }).parse(req.body);
    res.json(await setXauAlertActive(req.user!.id, Number(req.params.id), isActive));
  } catch (e) { next(e); }
});
memberRouter.delete('/member/alerts/:id', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await deleteXauAlert(req.user!.id, Number(req.params.id))); } catch (e) { next(e); }
});

memberRouter.get('/member/journal', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await getMemberJournal(req.user!.id)); } catch (e) { next(e); }
});
memberRouter.post('/member/journal', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({
      direction: z.enum(['BUY', 'SELL']),
      lotSize: z.number().positive().max(100),
      entryPrice: z.number().positive().optional(),
      exitPrice: z.number().positive().optional(),
      notes: z.string().min(1).max(2000),
      emotionsTag: z.string().max(40).optional(),
    }).parse(req.body);
    res.status(201).json({ entry: await addMemberJournalEntry(req.user!.id, input) });
  } catch (e) { next(e); }
});
memberRouter.delete('/member/journal/:id', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await deleteMemberJournalEntry(req.user!.id, Number(req.params.id))); } catch (e) { next(e); }
});

memberRouter.get('/member/leaderboard-weekly', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await getWeeklyLeaderboard(req.user!.id)); } catch (e) { next(e); }
});

memberRouter.get('/member/missions', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await getDailyMissions(req.user!.id)); } catch (e) { next(e); }
});
memberRouter.post('/member/missions/:code/claim', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await claimDailyMission(req.user!.id, String(req.params.code))); } catch (e) { next(e); }
});
memberRouter.post('/member/activity', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { action } = z.object({ action: z.string().min(1).max(60) }).parse(req.body);
    res.json(await recordMemberActivity(req.user!.id, action));
  } catch (e) { next(e); }
});

memberRouter.get('/member/tier-challenge', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await getTierChallenge(req.user!.id)); } catch (e) { next(e); }
});

memberRouter.get('/member/poll', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await getPoll(req.user!.id)); } catch (e) { next(e); }
});
memberRouter.post('/member/poll', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { choice } = z.object({ choice: z.enum(['naik', 'turun']) }).parse(req.body);
    res.json(await votePoll(req.user!.id, choice));
  } catch (e) { next(e); }
});

memberRouter.get('/member/paper', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await getPaperPositions(req.user!.id)); } catch (e) { next(e); }
});
memberRouter.post('/member/paper/open', async (req: AuthenticatedRequest, res, next) => {
  try {
    const { side, lotSize } = z.object({
      side: z.enum(['BUY', 'SELL']),
      lotSize: z.number().positive().max(10).default(0.01),
    }).parse(req.body);
    res.status(201).json({ position: await openPaperPosition(req.user!.id, side, lotSize) });
  } catch (e) { next(e); }
});
memberRouter.post('/member/paper/:id/close', async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await closePaperPosition(req.user!.id, Number(req.params.id))); } catch (e) { next(e); }
});

memberRouter.get('/member/notif-prefs', async (req: AuthenticatedRequest, res, next) => {
  try { res.json({ prefs: await getNotifPrefs(req.user!.id) }); } catch (e) { next(e); }
});
memberRouter.patch('/member/notif-prefs', async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z.object({
      notifyRebate: z.boolean().optional(),
      notifyWithdrawal: z.boolean().optional(),
      notifyReferral: z.boolean().optional(),
      notifySignals: z.boolean().optional(),
      notifyAnnouncements: z.boolean().optional(),
      notifyEconomic: z.boolean().optional(),
    }).parse(req.body);
    res.json({ prefs: await setNotifPrefs(req.user!.id, input as Record<string, boolean>) });
  } catch (e) { next(e); }
});
memberRouter.get('/member/notifications', async (req: AuthenticatedRequest, res, next) => {
  try { res.json({ notifications: await getMemberNotifications(req.user!.id) }); } catch (e) { next(e); }
});

memberRouter.get('/member/chart-analysis', async (_req, res, next) => {
  try { res.json(await analyzeXauChart()); } catch (e) { next(e); }
});
