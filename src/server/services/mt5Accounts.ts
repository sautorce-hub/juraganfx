import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { mt5Accounts, mt5AuditLogs, robotBots } from '../../db/schema.ts';
import { LedgerError } from './ledger.ts';
import {
  MetaApiError,
  isMetaApiConfigured,
  metaApiAccountInformation,
  metaApiCreateAccount,
  metaApiDeployAccount,
  metaApiGetAccount,
  metaApiRegion,
  metaApiRemoveAccount,
  metaApiSymbols,
  metaApiUndeployAccount,
  pickXauSymbol,
} from './metaApi.ts';
import { decryptMt5Password, encryptMt5Password, maskMt5Login, mt5EncryptionConfigured } from './mt5Crypto.ts';

/**
 * Akun MT5 Exness member (demo/live) untuk Robot Trading via MetaApi.
 * Password trading terenkripsi AES-256-GCM, tidak pernah masuk response/log.
 * Tanpa METAAPI_TOKEN: akun tersimpan status menunggu_metaapi dan tes
 * koneksi menjelaskan apa adanya — tidak pura-pura terhubung.
 */

export const MT5_MAGIC = 770001;
export const MT5_MAX_ACCOUNTS_PER_USER = 4;

type Mt5AccountRow = typeof mt5Accounts.$inferSelect;

export function serializeMt5Account(row: Mt5AccountRow) {
  return {
    id: row.id,
    mode: row.mode,
    server: row.server,
    loginMasked: maskMt5Login(row.login),
    status: row.status,
    statusLabel:
      row.status === 'terhubung'
        ? 'Terhubung'
        : row.status === 'menghubungkan'
          ? 'Menghubungkan…'
          : row.status === 'menunggu_metaapi'
            ? 'Menunggu aktivasi MetaApi admin'
            : row.status === 'gagal'
              ? 'Gagal terhubung'
              : 'Terputus',
    region: row.region,
    xauSymbol: row.xauSymbol,
    balance: row.balance !== null ? Number(row.balance) : null,
    equity: row.equity !== null ? Number(row.equity) : null,
    currency: row.currency,
    investorMode: row.investorMode,
    lastCheckedAt: row.lastCheckedAt ? row.lastCheckedAt.toISOString() : null,
    lastError: row.lastError,
    createdAt: row.createdAt.toISOString(),
  };
}

async function audit(userId: number, mt5AccountId: number | null, action: string, detail?: string) {
  await db
    .insert(mt5AuditLogs)
    .values({ userId, mt5AccountId, action, detail: detail ? detail.slice(0, 300) : null })
    .catch(() => null);
}

export async function listMt5Accounts(userId: number) {
  const rows = await db
    .select()
    .from(mt5Accounts)
    .where(eq(mt5Accounts.userId, userId))
    .orderBy(desc(mt5Accounts.createdAt));
  return {
    accounts: rows.map(serializeMt5Account),
    metaApiConfigured: isMetaApiConfigured(),
    encryptionConfigured: mt5EncryptionConfigured(),
    disclaimer:
      'Gunakan password trading MT5 (bukan password investor, bukan password web Exness). Password tersimpan terenkripsi di server dan tidak pernah ditampilkan lagi. Jangan kirim password lewat chat.',
  };
}

export interface Mt5AccountInput {
  mode: 'demo' | 'live';
  server: string;
  login: string;
  password: string;
}

export async function createMt5Account(userId: number, input: Mt5AccountInput) {
  if (!mt5EncryptionConfigured()) {
    throw new LedgerError('Enkripsi MT5 belum diatur admin di server (MT5_ENCRYPTION_KEY).', 503);
  }
  const server = input.server.trim();
  const login = input.login.trim();
  if (!/^\d{4,20}$/.test(login)) {
    throw new LedgerError('Nomor akun MT5 harus berupa angka.', 400);
  }
  if (!/^Exness[-A-Za-z0-9]*$/i.test(server)) {
    throw new LedgerError('Server harus server MT5 Exness, contoh Exness-MT5Trial9 atau Exness-MT5Real8.', 400);
  }
  const isTrial = /trial|demo/i.test(server);
  if (input.mode === 'demo' && !isTrial) {
    throw new LedgerError('Mode Demo butuh server demo/trial Exness (mengandung Trial/Demo).', 400);
  }
  if (input.mode === 'live' && isTrial) {
    throw new LedgerError('Server trial/demo tidak bisa dipakai mode Live. Pilih mode Demo.', 400);
  }
  const existing = await db.select({ id: mt5Accounts.id }).from(mt5Accounts).where(eq(mt5Accounts.userId, userId));
  if (existing.length >= MT5_MAX_ACCOUNTS_PER_USER) {
    throw new LedgerError(`Maksimal ${MT5_MAX_ACCOUNTS_PER_USER} akun MT5 per member.`, 400);
  }
  let row: Mt5AccountRow;
  try {
    [row] = await db
      .insert(mt5Accounts)
      .values({
        userId,
        mode: input.mode,
        server,
        login,
        passwordEncrypted: encryptMt5Password(input.password),
        status: isMetaApiConfigured() ? 'menghubungkan' : 'menunggu_metaapi',
        lastError: isMetaApiConfigured()
          ? null
          : 'Tersimpan terenkripsi. Menunggu admin mengaktifkan MetaApi sebelum bisa tes koneksi.',
      })
      .returning();
  } catch (err) {
    const msg = err instanceof Error ? err.message : '';
    if (msg.includes('mt5_accounts_user_login_server_uniq') || msg.includes('unique')) {
      throw new LedgerError('Akun MT5 ini sudah terdaftar di akunmu.', 409);
    }
    throw err;
  }
  await audit(userId, row.id, 'mt5_account_created', `${input.mode} ${server} ${maskMt5Login(login)}`);
  return serializeMt5Account(row);
}

async function loadOwned(userId: number, id: number): Promise<Mt5AccountRow> {
  const [row] = await db
    .select()
    .from(mt5Accounts)
    .where(and(eq(mt5Accounts.id, id), eq(mt5Accounts.userId, userId)));
  if (!row) throw new LedgerError('Akun MT5 tidak ditemukan.', 404);
  return row;
}

// Rate limit tes koneksi per member (anti spam provisioning MetaApi berbayar).
const testAttempts = new Map<number, number[]>();
function assertTestRateLimit(userId: number) {
  const now = Date.now();
  const windowMs = 10 * 60 * 1000;
  const list = (testAttempts.get(userId) ?? []).filter((t) => now - t < windowMs);
  if (list.length >= 5) {
    throw new LedgerError('Terlalu sering tes koneksi. Tunggu 10 menit lalu coba lagi.', 429);
  }
  list.push(now);
  testAttempts.set(userId, list);
}

/**
 * Tes koneksi sungguhan bila token ada: provisioning (bila belum ada id),
 * deploy, cek connectionStatus, baca account-information + deteksi simbol
 * XAU. Tanpa token: status jujur menunggu_metaapi.
 */
export async function testMt5Connection(userId: number, id: number) {
  assertTestRateLimit(userId);
  const row = await loadOwned(userId, id);
  if (!isMetaApiConfigured()) {
    const [updated] = await db
      .update(mt5Accounts)
      .set({
        status: 'menunggu_metaapi',
        lastCheckedAt: new Date(),
        lastError:
          'MetaApi belum diaktifkan admin (token belum dipasang di server), jadi koneksi ke Exness belum bisa diuji. Akunmu tersimpan terenkripsi dan siap diuji setelah aktivasi.',
        updatedAt: new Date(),
      })
      .where(eq(mt5Accounts.id, id))
      .returning();
    await audit(userId, id, 'mt5_test_no_token');
    return {
      account: serializeMt5Account(updated),
      connected: false,
      message: updated.lastError,
    };
  }

  try {
    let metaapiAccountId = row.metaapiAccountId;
    let region = row.region || metaApiRegion();
    if (!metaapiAccountId) {
      const created = await metaApiCreateAccount({
        name: `JuraganFX-${row.mode}-${maskMt5Login(row.login)}`,
        login: row.login,
        password: decryptMt5Password(row.passwordEncrypted),
        server: row.server,
        magic: MT5_MAGIC,
      });
      metaapiAccountId = created.id;
    }
    await metaApiDeployAccount(metaapiAccountId).catch(() => null);

    // Poll status sebentar; terminal cloud butuh waktu start.
    let connectionStatus = '';
    let state = '';
    for (let attempt = 0; attempt < 8; attempt++) {
      const dto = await metaApiGetAccount(metaapiAccountId);
      state = dto.state || '';
      connectionStatus = dto.connectionStatus || dto.replicas?.[0]?.connectionStatus || '';
      region = dto.region || dto.replicas?.[0]?.region || region;
      if (connectionStatus === 'CONNECTED') break;
      if (attempt < 7) await new Promise((r) => setTimeout(r, 4000));
    }

    if (connectionStatus !== 'CONNECTED') {
      const [updated] = await db
        .update(mt5Accounts)
        .set({
          status: 'menghubungkan',
          metaapiAccountId,
          region,
          lastCheckedAt: new Date(),
          lastError: `Terminal MetaApi sedang start (state ${state || '-'}, koneksi ${connectionStatus || 'belum'}). Tekan Tes Koneksi lagi 1-2 menit lagi.`,
          updatedAt: new Date(),
        })
        .where(eq(mt5Accounts.id, id))
        .returning();
      await audit(userId, id, 'mt5_test_connecting', connectionStatus || state);
      return { account: serializeMt5Account(updated), connected: false, message: updated.lastError };
    }

    const info = await metaApiAccountInformation(metaapiAccountId, region);
    const symbols = await metaApiSymbols(metaapiAccountId, region).catch(() => [] as string[]);
    const xauSymbol = pickXauSymbol(symbols) || row.xauSymbol;
    const investorMode = info.investorMode === true || info.tradeAllowed === false;
    const [updated] = await db
      .update(mt5Accounts)
      .set({
        status: 'terhubung',
        metaapiAccountId,
        region,
        xauSymbol,
        balance: info.balance !== undefined ? info.balance.toFixed(2) : null,
        equity: info.equity !== undefined ? info.equity.toFixed(2) : null,
        currency: info.currency || null,
        investorMode,
        lastCheckedAt: new Date(),
        lastError: investorMode
          ? 'Terhubung, tapi terdeteksi password investor/read-only: robot tidak bisa membuka order. Ganti dengan password trading MT5.'
          : xauSymbol
            ? null
            : 'Terhubung, tapi simbol XAU tidak ditemukan di akun ini.',
        updatedAt: new Date(),
      })
      .where(eq(mt5Accounts.id, id))
      .returning();
    await audit(userId, id, 'mt5_test_connected', `${row.mode} ${xauSymbol || 'no-xau'}`);
    return {
      account: serializeMt5Account(updated),
      connected: true,
      message: investorMode
        ? 'Terhubung read-only (password investor). Robot butuh password trading.'
        : `Terhubung ke Exness ${row.mode}. Balance ${info.balance ?? '-'} ${info.currency || ''}, simbol ${xauSymbol || 'XAU tidak ditemukan'}.`,
    };
  } catch (err) {
    const message =
      err instanceof MetaApiError
        ? err.message
        : err instanceof Error
          ? err.message.slice(0, 300)
          : 'Tes koneksi gagal.';
    const [updated] = await db
      .update(mt5Accounts)
      .set({ status: 'gagal', lastCheckedAt: new Date(), lastError: message, updatedAt: new Date() })
      .where(eq(mt5Accounts.id, id))
      .returning();
    await audit(userId, id, 'mt5_test_failed', message);
    return { account: serializeMt5Account(updated), connected: false, message };
  }
}

export async function deleteMt5Account(userId: number, id: number) {
  const row = await loadOwned(userId, id);
  // Bot yang memakai akun ini dimatikan + kembali paper agar tidak nyangkut.
  await db
    .update(robotBots)
    .set({
      isActive: false,
      executionMode: 'paper',
      mt5AccountId: null,
      lastReason: 'Akun MT5 diputuskan member. Bot dimatikan dan kembali mode paper.',
      updatedAt: new Date(),
    })
    .where(and(eq(robotBots.userId, userId), eq(robotBots.mt5AccountId, id)));
  if (row.metaapiAccountId && isMetaApiConfigured()) {
    await metaApiUndeployAccount(row.metaapiAccountId).catch(() => null);
    await metaApiRemoveAccount(row.metaapiAccountId).catch(() => null);
  }
  await db.delete(mt5Accounts).where(eq(mt5Accounts.id, id));
  await audit(userId, null, 'mt5_account_deleted', `${row.mode} ${row.server} ${maskMt5Login(row.login)}`);
  return { deleted: true, id };
}

export async function getOwnedMt5Account(userId: number, id: number): Promise<Mt5AccountRow | null> {
  const [row] = await db
    .select()
    .from(mt5Accounts)
    .where(and(eq(mt5Accounts.id, id), eq(mt5Accounts.userId, userId)));
  return row ?? null;
}
