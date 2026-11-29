import { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { adminUsers, userSessions, users } from '../../db/schema.ts';
import { hashToken, verifySessionToken } from '../utils/crypto.ts';
import { LedgerError } from '../services/ledger.ts';
import { getTierRank, getUserEffectiveTier } from '../services/gamification.ts';

export interface AuthenticatedRequest extends Request {
  user?: typeof users.$inferSelect;
  sessionTokenHash?: string;
  isDevPreview?: boolean;
}

export interface AdminRequest extends Request {
  admin?: typeof adminUsers.$inferSelect;
}

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim();
}

export async function requireUserAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const token = extractBearer(req);
    if (!token) {
      return res.status(401).json({ error: 'Authentication required' });
    }
    const payload = verifySessionToken<{ kind: string; userId: number; isDevPreview?: boolean }>(token);
    if (!payload || payload.kind !== 'user' || !payload.userId) {
      return res.status(401).json({ error: 'Invalid or expired session' });
    }

    const tokenHash = hashToken(token);
    const [session] = await db
      .select()
      .from(userSessions)
      .where(eq(userSessions.tokenHash, tokenHash));

    if (!session || session.expiresAt < new Date()) {
      return res.status(401).json({ error: 'Session expired' });
    }

    const isDevPreview = session.authSource === 'dev_preview' || Boolean(payload.isDevPreview);
    if (isDevPreview && process.env.NODE_ENV === 'production') {
      return res.status(401).json({ error: 'Preview session is disabled in production' });
    }

    const [user] = await db.select().from(users).where(eq(users.id, payload.userId));
    if (!user || user.isBanned) {
      return res.status(403).json({ error: 'Account unavailable or suspended' });
    }

    req.user = user;
    req.sessionTokenHash = tokenHash;
    req.isDevPreview = isDevPreview;
    next();
  } catch (err) {
    next(err);
  }
}

export async function requireAdminAuth(req: AdminRequest, res: Response, next: NextFunction) {
  try {
    const token = extractBearer(req);
    if (!token) {
      return res.status(401).json({ error: 'Administrator authentication required' });
    }
    const payload = verifySessionToken<{ kind: string; adminId: number; role: string }>(token);
    if (!payload || payload.kind !== 'admin' || !payload.adminId) {
      return res.status(401).json({ error: 'Invalid or expired administrator session' });
    }

    const [admin] = await db
      .select()
      .from(adminUsers)
      .where(eq(adminUsers.id, payload.adminId));

    if (!admin || !admin.isActive) {
      return res.status(403).json({ error: 'Administrator account is inactive' });
    }

    req.admin = admin;
    next();
  } catch (err) {
    next(err);
  }
}

export function requireAdminRole(allowedRoles: string[]) {
  return (req: AdminRequest, res: Response, next: NextFunction) => {
    if (!req.admin) {
      return res.status(401).json({ error: 'Administrator authentication required' });
    }
    if (req.admin.roleSlug === 'super_admin' || allowedRoles.includes(req.admin.roleSlug)) {
      return next();
    }
    return res.status(403).json({ error: 'Insufficient role permissions for this action' });
  };
}

export function requireMembershipTier(minTier: 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond') {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const eff = await getUserEffectiveTier(db, req.user.id);
      if (eff.rank < getTierRank(minTier)) {
        return res.status(403).json({
          error: `Feature requires ${minTier.toUpperCase()} VIP membership or higher`,
          requiredTier: minTier,
          currentTier: eff.tier,
        });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function requireMembershipFeature(featureKey: string) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const eff = await getUserEffectiveTier(db, req.user.id);
      if (!eff.features[featureKey]) {
        return res.status(403).json({
          error: `Your current membership (${eff.tier.toUpperCase()}) does not include access to ${featureKey}`,
          requiredFeature: featureKey,
          currentTier: eff.tier,
        });
      }
      next();
    } catch (err) {
      next(err);
    }
  };
}

export function apiErrorHandler(err: unknown, _req: Request, res: Response, _next: NextFunction) {
  if (err instanceof LedgerError) {
    return res.status(err.statusCode).json({ error: err.message });
  }
  if (err && typeof err === 'object' && 'name' in err && err.name === 'ZodError') {
    return res.status(400).json({ error: 'Validation error', details: (err as { issues?: unknown }).issues });
  }
  if (
    err &&
    typeof err === 'object' &&
    'statusCode' in err &&
    typeof (err as { statusCode?: unknown }).statusCode === 'number' &&
    err instanceof Error
  ) {
    return res.status((err as { statusCode: number }).statusCode).json({ error: err.message });
  }
  console.error('Unhandled API error:', err);
  return res.status(500).json({ error: 'Internal server error' });
}

