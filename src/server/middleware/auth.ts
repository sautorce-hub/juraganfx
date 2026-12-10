import { NextFunction, Request, Response } from 'express';
import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { adminUsers, userSessions, users } from '../../db/schema.ts';
import { FeatureGateKey, STRICT_FINANCIAL_GATES, VIP_SUPER_ADMIN_BYPASS_GATES } from '../../lib/featureGates.ts';
import { hashToken, verifySessionToken } from '../utils/crypto.ts';
import { LedgerError } from '../services/ledger.ts';
import { getTierRank, getUserEffectiveTier } from '../services/gamification.ts';
import { getUserFeatureAccessSnapshot } from '../services/ibVerification.ts';

export type UserFeatureAccessSnapshot = Awaited<ReturnType<typeof getUserFeatureAccessSnapshot>>;

export interface AuthenticatedRequest extends Request {
  user?: typeof users.$inferSelect;
  sessionTokenHash?: string;
  isDevPreview?: boolean;
  featureAccess?: UserFeatureAccessSnapshot;
}

export interface AdminRequest extends Request {
  admin?: typeof adminUsers.$inferSelect;
}

function extractBearer(req: Request): string | null {
  const header = req.headers.authorization;
  if (!header || !header.startsWith('Bearer ')) return null;
  return header.slice('Bearer '.length).trim();
}

export async function resolveFeatureAccess(req: AuthenticatedRequest): Promise<UserFeatureAccessSnapshot> {
  if (!req.user) {
    throw new LedgerError('Authentication required', 401);
  }
  if (!req.featureAccess) {
    const snapshot = await getUserFeatureAccessSnapshot(db, req.user.id);
    // Dev preview sessions can never act as verified super admin
    if (req.isDevPreview && snapshot.isVipSuperAdmin) {
      snapshot.isVipSuperAdmin = false;
    }
    req.featureAccess = snapshot;
  }
  return req.featureAccess;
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
    const payload = verifySessionToken<{ kind: string; adminId: number; role: string; iat?: number }>(token);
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

    // Revocation: tokens issued before the admin's revocation watermark
    // (set by logout-all) are rejected even though their signature/expiry
    // are still valid.
    if (
      admin.tokensValidAfter &&
      payload.iat !== undefined &&
      payload.iat * 1000 < new Date(admin.tokensValidAfter).getTime()
    ) {
      return res.status(401).json({ error: 'Administrator session was revoked' });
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

export function requireVerifiedIb(options?: {
  allowEarnedBalance?: boolean;
  allowVipSuperAdmin?: boolean;
}) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const snapshot = await resolveFeatureAccess(req);
      if (snapshot.ibVerified) {
        return next();
      }
      if (options?.allowVipSuperAdmin && !req.isDevPreview && snapshot.isVipSuperAdmin) {
        return next();
      }
      if (options?.allowEarnedBalance && snapshot.hasEarnedBalance) {
        return next();
      }
      return res.status(403).json({
        error:
          'Verifikasi akun trading Exness atau HFM di bawah IB Admin Juragan FX diperlukan untuk mengakses fitur ini.',
        code: 'IB_VERIFICATION_REQUIRED',
        ibStatus: snapshot.ibStatus,
        ibStatusReason: snapshot.ibStatusReason,
        hasEarnedBalance: snapshot.hasEarnedBalance,
        currentTier: snapshot.currentTier,
      });
    } catch (err) {
      next(err);
    }
  };
}

export function requireFeatureGate(
  featureKey: FeatureGateKey,
  options?: { allowEarnedBalance?: boolean }
) {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const snapshot = await resolveFeatureAccess(req);
      const gate = snapshot.gates[featureKey];
      const canBypassVip =
        !req.isDevPreview &&
        snapshot.isVipSuperAdmin &&
        VIP_SUPER_ADMIN_BYPASS_GATES.has(featureKey);

      if (canBypassVip && gate.allowed) {
        return next();
      }

      const isBrokerGate = STRICT_FINANCIAL_GATES.has(featureKey);

      if (isBrokerGate && !snapshot.ibVerified) {
        if (options?.allowEarnedBalance && snapshot.hasEarnedBalance) {
          return next();
        }
        return res.status(403).json({
          error:
            'Verifikasi akun trading Exness atau HFM di bawah IB Admin Juragan FX diperlukan untuk mengakses fitur ini.',
          code: 'IB_VERIFICATION_REQUIRED',
          ibStatus: snapshot.ibStatus,
          ibStatusReason: snapshot.ibStatusReason,
          membershipStatus: snapshot.membershipStatus,
          brokerConnected: snapshot.brokerConnected,
          hasEarnedBalance: snapshot.hasEarnedBalance,
          featureKey,
          minTier: gate.minTier,
          minTierName: gate.minTierName,
          currentTier: snapshot.currentTier,
        });
      }

      if (!isBrokerGate && (!snapshot.hasActiveMembership || snapshot.currentRank === 0)) {
        if (options?.allowEarnedBalance && snapshot.hasEarnedBalance) {
          return next();
        }
        const isExpired = snapshot.membershipStatus === 'expired';
        return res.status(403).json({
          error: isExpired
            ? 'Membership VIP Anda telah kedaluwarsa. Hubungkan akun broker IB dan capai volume lot yang disyaratkan.'
            : 'Membership Juragan FX belum aktif. Daftar lewat link IB dan hubungkan akun broker.',
          code: isExpired ? 'MEMBERSHIP_EXPIRED' : 'MEMBERSHIP_REQUIRED',
          ibStatus: snapshot.ibStatus,
          ibStatusReason: snapshot.ibStatusReason,
          membershipStatus: snapshot.membershipStatus,
          brokerConnected: snapshot.brokerConnected,
          hasEarnedBalance: snapshot.hasEarnedBalance,
          featureKey,
          minTier: gate.minTier,
          minTierName: gate.minTierName,
          currentTier: snapshot.currentTier,
        });
      }

      if (gate.allowed) {
        return next();
      }

      if (options?.allowEarnedBalance && snapshot.hasEarnedBalance) {
        return next();
      }

      return res.status(403).json({
        error: `Fitur ${gate.labelId} membutuhkan minimal membership ${gate.minTierName}.`,
        code: 'MEMBERSHIP_TIER_REQUIRED',
        featureKey,
        minTier: gate.minTier,
        minTierName: gate.minTierName,
        currentTier: gate.currentTier,
        currentLots: gate.currentLots,
        requiredLots: gate.requiredLots,
        missingLots: gate.missingLots,
        progressPct: gate.progressPct,
        benefits: gate.benefits,
        membershipStatus: snapshot.membershipStatus,
        brokerConnected: snapshot.brokerConnected,
      });
    } catch (err) {
      next(err);
    }
  };
}

export function requireMembershipTier(minTier: 'bronze' | 'silver' | 'gold' | 'platinum' | 'diamond') {
  return async (req: AuthenticatedRequest, res: Response, next: NextFunction) => {
    try {
      if (!req.user) {
        return res.status(401).json({ error: 'Authentication required' });
      }
      const eff = await getUserEffectiveTier(db, req.user.id);
      const isSuperAdmin = !req.isDevPreview && eff.isVipSuperAdmin;
      if (eff.rank === 0 && !isSuperAdmin) {
        const isExpired = eff.membershipStatus === 'expired';
        return res.status(403).json({
          error: isExpired
            ? 'Membership VIP Anda telah kedaluwarsa.'
            : 'Membership Juragan FX belum aktif. Daftar via link IB dan hubungkan akun broker terverifikasi.',
          code: isExpired ? 'MEMBERSHIP_EXPIRED' : 'MEMBERSHIP_REQUIRED',
          ibStatus: eff.ibStatus,
          membershipStatus: eff.membershipStatus,
          requiredTier: minTier,
          currentTier: 'unverified',
        });
      }
      if (!isSuperAdmin && eff.rank < getTierRank(minTier)) {
        return res.status(403).json({
          error: `Feature requires ${minTier.toUpperCase()} VIP membership or higher`,
          code: 'MEMBERSHIP_TIER_REQUIRED',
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
      const isSuperAdmin = !req.isDevPreview && eff.isVipSuperAdmin;
      if (eff.rank === 0 && !isSuperAdmin) {
        const isExpired = eff.membershipStatus === 'expired';
        return res.status(403).json({
          error: isExpired
            ? 'Membership VIP Anda telah kedaluwarsa.'
            : 'Membership Juragan FX belum aktif. Daftar via link IB dan hubungkan akun broker terverifikasi.',
          code: isExpired ? 'MEMBERSHIP_EXPIRED' : 'MEMBERSHIP_REQUIRED',
          ibStatus: eff.ibStatus,
          membershipStatus: eff.membershipStatus,
          requiredFeature: featureKey,
          currentTier: 'unverified',
        });
      }
      if (!isSuperAdmin && !eff.features[featureKey]) {
        return res.status(403).json({
          error: `Your current membership (${eff.tier.toUpperCase()}) does not include access to ${featureKey}`,
          code: 'MEMBERSHIP_TIER_REQUIRED',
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
    const zodLike = err as unknown as { issues?: Array<{ path?: Array<string | number>; message?: string }> };
    const issues = Array.isArray(zodLike.issues) ? zodLike.issues : [];
    const formatted =
      issues.length > 0
        ? issues
            .map((issue) => {
              const field = issue.path && issue.path.length > 0 ? issue.path.join('.') : 'input';
              return `${field}: ${issue.message || 'Invalid value'}`;
            })
            .join('; ')
        : 'Validation error';
    return res.status(400).json({ error: formatted, details: issues });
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

