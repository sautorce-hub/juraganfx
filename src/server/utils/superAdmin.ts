import { eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { appSettings } from '../../db/schema.ts';
import type { DbOrTx } from '../services/ledger.ts';

export const VIP_SUPER_ADMIN_HANDLE = 'kenz_saa';
export const DEFAULT_KENZ_SAA_TELEGRAM_ID = '5336448628';
export const TELEGRAM_SUPER_ADMIN_IDS_SETTING_KEY = 'telegram_super_admin_ids';

const NUMERIC_TELEGRAM_ID_RE = /^\d{5,20}$/;

export function parseTelegramIdCsv(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const unique = new Set<string>();
  for (const part of raw.split(/[\s,;]+/)) {
    const trimmed = part.trim();
    if (NUMERIC_TELEGRAM_ID_RE.test(trimmed)) {
      unique.add(trimmed);
    }
  }
  return Array.from(unique);
}

export function getEnvSuperAdminTelegramIds(): Set<string> {
  const ids = new Set<string>([DEFAULT_KENZ_SAA_TELEGRAM_ID]);
  for (const id of parseTelegramIdCsv(process.env.TELEGRAM_ADMIN_KENZ_SAA_ID)) {
    ids.add(id);
  }
  for (const id of parseTelegramIdCsv(process.env.TELEGRAM_SUPER_ADMIN_IDS)) {
    ids.add(id);
  }
  return ids;
}

export async function getConfiguredSuperAdminTelegramIds(dbConn: DbOrTx = db): Promise<Set<string>> {
  const ids = getEnvSuperAdminTelegramIds();
  try {
    const [row] = await dbConn
      .select()
      .from(appSettings)
      .where(eq(appSettings.key, TELEGRAM_SUPER_ADMIN_IDS_SETTING_KEY));
    if (row?.value) {
      for (const id of parseTelegramIdCsv(row.value)) {
        ids.add(id);
      }
    }
  } catch {
    // Ignore DB lookup errors during early bootstrap before table creation
  }
  return ids;
}

export async function isSuperAdminTelegramId(
  telegramId: string | null | undefined,
  dbConn: DbOrTx = db
): Promise<boolean> {
  if (!telegramId) return false;
  const cleanId = telegramId.trim();
  if (!NUMERIC_TELEGRAM_ID_RE.test(cleanId)) return false;
  const allowedIds = await getConfiguredSuperAdminTelegramIds(dbConn);
  return allowedIds.has(cleanId);
}

export async function isUserVipSuperAdmin(
  dbConn: DbOrTx,
  user:
    | {
        telegramId?: string | null;
        isBanned?: boolean | null;
      }
    | null
    | undefined,
  options?: { isDevPreview?: boolean }
): Promise<boolean> {
  if (!user || user.isBanned || options?.isDevPreview) {
    return false;
  }
  // Never authorize by mutable Telegram username alone; verify numeric Telegram User ID strictly
  return isSuperAdminTelegramId(user.telegramId, dbConn);
}
