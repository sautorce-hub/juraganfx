import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { brokers, ibChangeRequests, users } from '../../db/schema.ts';
import { LedgerError } from './ledger.ts';
import { dispatchTelegramNotification } from './telegram.ts';
import { submitUserTradingAccount } from './ibVerification.ts';

/**
 * Ganti IB ke Juragan FX: member sendiri yang minta ganti partner ke
 * Exness (tutorial di Mini App), lalu setelah disetujui Exness member
 * mendaftarkan akun MT5 barunya di form. Verifikasi di Juragan FX
 * OTOMATIS via API partner Exness (submitUserTradingAccount): ditemukan
 * di bawah IB = langsung Terverifikasi + akun terhubung + tier/VIP
 * diperbarui + notifikasi bot, tanpa admin klik. Belum ditemukan =
 * Menunggu sinkronisasi Exness, dicek ulang berkala otomatis.
 * Admin panel hanya fallback manual (API gagal/LEFT/sengketa).
 * Bukti email persetujuan opsional: gambar saja, maks 3 MB, di luar
 * folder public, hanya admin & pemilik yang bisa akses.
 */

export const IB_CHANGE_STATUSES = ['menunggu', 'diproses', 'disetujui', 'ditolak'] as const;
export type IbChangeStatus = (typeof IB_CHANGE_STATUSES)[number];

export const IB_CHANGE_STATUS_LABELS: Record<IbChangeStatus, string> = {
  menunggu: 'Menunggu sinkronisasi Exness',
  diproses: 'Menunggu verifikasi admin',
  disetujui: 'Terverifikasi',
  ditolak: 'Ditolak',
};

const PROOF_MAX_BYTES = 3 * 1024 * 1024;

type IbChangeRow = typeof ibChangeRequests.$inferSelect;

export function serializeIbChange(row: IbChangeRow, opts?: { admin?: boolean; userLabel?: string }) {
  return {
    id: row.id,
    userId: opts?.admin ? row.userId : undefined,
    userLabel: opts?.admin ? opts.userLabel : undefined,
    exnessAccountNumber: row.exnessAccountNumber,
    fullName: row.fullName,
    email: row.email,
    note: row.note,
    status: row.status,
    statusLabel: IB_CHANGE_STATUS_LABELS[row.status as IbChangeStatus] ?? row.status,
    adminNote: row.adminNote,
    autoCheckStatus: row.autoCheckStatus,
    autoCheckNote: row.autoCheckNote,
    lastAutoCheckAt: row.lastAutoCheckAt ? row.lastAutoCheckAt.toISOString() : null,
    autoCheckCount: row.autoCheckCount,
    hasProof: Boolean(row.proofFilePath),
    proofFileName: row.proofFileName,
    reviewedAt: row.reviewedAt ? row.reviewedAt.toISOString() : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function detectImageMime(buffer: Buffer): string | null {
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47
  ) {
    return 'image/png';
  }
  if (
    buffer.length >= 12 &&
    buffer.toString('ascii', 0, 4) === 'RIFF' &&
    buffer.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export interface IbChangeInput {
  exnessAccountNumber: string;
  fullName: string;
  email?: string | null;
  note?: string | null;
  proof?: { fileName: string; contentBase64: string } | null;
}

export async function createIbChangeRequest(userId: number, input: IbChangeInput) {
  const accountNumber = input.exnessAccountNumber.trim();
  if (!/^\d{4,20}$/.test(accountNumber)) {
    throw new LedgerError('Nomor akun Exness harus berupa angka.', 400);
  }
  const active = await db
    .select()
    .from(ibChangeRequests)
    .where(and(eq(ibChangeRequests.userId, userId), eq(ibChangeRequests.exnessAccountNumber, accountNumber)));
  if (active.some((r) => r.status === 'menunggu' || r.status === 'diproses')) {
    throw new LedgerError('Akun ini sudah didaftarkan dan masih menunggu sinkronisasi/verifikasi. Cek statusnya di bawah, atau tekan Cek Ulang Sekarang.', 409);
  }

  let proofPath: string | null = null;
  let proofMime: string | null = null;
  let proofSize: number | null = null;
  if (input.proof?.contentBase64) {
    const buffer = Buffer.from(input.proof.contentBase64, 'base64');
    if (buffer.length === 0) throw new LedgerError('File bukti kosong.', 400);
    if (buffer.length > PROOF_MAX_BYTES) throw new LedgerError('Bukti screenshot melebihi batas 3 MB.', 400);
    proofMime = detectImageMime(buffer);
    if (!proofMime) {
      throw new LedgerError('Bukti harus gambar JPG, PNG, atau WebP.', 400);
    }
    const dir = process.env.IB_CHANGE_UPLOAD_DIR || path.join(process.cwd(), 'data', 'ib-change-proofs');
    await fs.mkdir(dir, { recursive: true });
    const ext = proofMime === 'image/png' ? '.png' : proofMime === 'image/webp' ? '.webp' : '.jpg';
    proofPath = path.join(dir, `user${userId}-${Date.now()}-${crypto.randomBytes(6).toString('hex')}${ext}`);
    await fs.writeFile(proofPath, buffer, { mode: 0o600 });
    proofSize = buffer.length;
  }

  try {
    const [row] = await db
      .insert(ibChangeRequests)
      .values({
        userId,
        exnessAccountNumber: accountNumber,
        fullName: input.fullName.trim(),
        email: input.email?.trim() || null,
        note: input.note?.trim() || null,
        status: 'menunggu',
        proofFileName: input.proof ? path.basename(input.proof.fileName).slice(0, 120) : null,
        proofFilePath: proofPath,
        proofFileSize: proofSize,
        proofMime,
      })
      .returning();
    // Verifikasi otomatis langsung via API partner Exness.
    const checked = await autoVerifyIbChangeRequest(row).catch(() => row);
    return serializeIbChange(checked);
  } catch (err) {
    if (proofPath) await fs.unlink(proofPath).catch(() => null);
    throw err;
  }
}

/**
 * Cek otomatis satu pendaftaran akun baru ke API partner Exness.
 * - Ditemukan di bawah IB Juragan FX: status Terverifikasi, akun
 *   terhubung ke member, tier/VIP diperbarui, notifikasi bot terkirim
 *   (semua oleh submitUserTradingAccount), tanpa admin klik.
 * - Belum ditemukan / API belum tersedia: Menunggu sinkronisasi Exness,
 *   dicek ulang berkala oleh job ib_change_auto_recheck.
 * - LEFT: Ditolak dengan pesan khusus ganti IB kembali.
 * API error tidak pernah memverifikasi palsu.
 */
export async function autoVerifyIbChangeRequest(row: IbChangeRow): Promise<IbChangeRow> {
  const now = new Date();
  let status: IbChangeStatus = 'menunggu';
  let autoCheckStatus = 'belum_ditemukan';
  let note =
    'Akun baru belum ditemukan di daftar klien IB Juragan FX pada API Exness. Data Exness bisa butuh waktu sinkron; sistem mengecek ulang otomatis tiap jam.';
  try {
    const [exness] = await db.select().from(brokers).where(eq(brokers.code, 'exness'));
    if (!exness) throw new LedgerError('Broker Exness tidak ditemukan di sistem.', 500);
    const result = await submitUserTradingAccount({
      userId: row.userId,
      brokerId: exness.id,
      accountNumber: row.exnessAccountNumber,
      platform: 'MT5',
    });
    const account = result.account;
    if (account.status === 'verified') {
      status = 'disetujui';
      autoCheckStatus = 'terverifikasi_api';
      note = 'Terverifikasi otomatis via API partner Exness: akun ditemukan di bawah IB Juragan FX, terhubung ke profilmu, tier/VIP diperbarui.';
    } else if (account.status === 'rejected') {
      const reason = account.rejectedReason || account.verificationNote || '';
      if (/LEFT|keluar/i.test(reason)) {
        status = 'ditolak';
        autoCheckStatus = 'left';
        note =
          'Akun ini terdeteksi LEFT (sudah keluar dari jaringan IB Juragan FX). Minta ganti partner kembali ke Juragan FX lewat live chat Exness memakai link IB Juragan FX, buka akun MT5 baru setelah disetujui, lalu daftarkan lagi di sini.';
      } else {
        status = 'menunggu';
        autoCheckStatus = 'belum_ditemukan';
        note =
          'Akun baru belum ditemukan di daftar klien IB Juragan FX pada API Exness. Pastikan ganti partner sudah disetujui Exness dan akun ini akun baru setelah persetujuan; sistem mengecek ulang otomatis tiap jam.';
      }
    } else {
      status = 'menunggu';
      autoCheckStatus = 'api_error';
      note =
        'API partner Exness belum bisa memastikan akun ini sekarang. Status menunggu sinkronisasi Exness dan akan dicek ulang otomatis; tidak ada verifikasi palsu.';
    }
  } catch (err) {
    const message = err instanceof Error ? err.message : 'Cek API Exness gagal.';
    if (/sudah diklaim oleh member lain/i.test(message)) {
      status = 'diproses';
      autoCheckStatus = 'api_error';
      note = 'Nomor akun ini sudah terhubung ke member lain. Admin akan memeriksa manual (fallback) dengan bukti persetujuan Exness.';
    } else if (/sudah terdaftar di profil Anda/i.test(message)) {
      status = 'menunggu';
      autoCheckStatus = 'belum_ditemukan';
      note = 'Akun sudah terdaftar di profilmu dan menunggu hasil sinkronisasi Exness. Sistem mengecek ulang otomatis tiap jam.';
    } else {
      status = 'menunggu';
      autoCheckStatus = 'api_error';
      note = `Cek otomatis API Exness belum berhasil (${message.slice(0, 160)}). Akan dicek ulang otomatis; admin hanya fallback bila berlarut.`;
    }
  }
  const [updated] = await db
    .update(ibChangeRequests)
    .set({
      status,
      autoCheckStatus,
      autoCheckNote: note,
      lastAutoCheckAt: now,
      autoCheckCount: (row.autoCheckCount || 0) + 1,
      reviewedAt: status === 'disetujui' ? now : row.reviewedAt,
      updatedAt: now,
    })
    .where(eq(ibChangeRequests.id, row.id))
    .returning();
  return updated;
}

/** Tombol Cek Ulang Sekarang (rate limit 5 menit per pendaftaran). */
export async function recheckMyIbChangeRequest(userId: number, id: number) {
  const [row] = await db
    .select()
    .from(ibChangeRequests)
    .where(and(eq(ibChangeRequests.id, id), eq(ibChangeRequests.userId, userId)));
  if (!row) throw new LedgerError('Pendaftaran akun tidak ditemukan.', 404);
  if (row.status === 'disetujui') return serializeIbChange(row);
  if (row.lastAutoCheckAt && Date.now() - row.lastAutoCheckAt.getTime() < 5 * 60_000) {
    throw new LedgerError('Baru saja dicek. Tunggu 5 menit sebelum cek ulang manual; sistem juga mengecek otomatis tiap jam.', 429);
  }
  const checked = await autoVerifyIbChangeRequest(row);
  return serializeIbChange(checked);
}

/** Job berkala: cek ulang pendaftaran menunggu sinkronisasi (maks 7 hari). */
export async function runIbChangeAutoRecheck(now = new Date()) {
  const rows = await db
    .select()
    .from(ibChangeRequests)
    .where(eq(ibChangeRequests.status, 'menunggu'))
    .orderBy(desc(ibChangeRequests.createdAt))
    .limit(100);
  let checked = 0;
  let verified = 0;
  for (const row of rows) {
    if (now.getTime() - row.createdAt.getTime() > 7 * 24 * 3600_000) continue;
    if (row.lastAutoCheckAt && now.getTime() - row.lastAutoCheckAt.getTime() < 55 * 60_000) continue;
    if (checked >= 50) break;
    const result = await autoVerifyIbChangeRequest(row).catch(() => null);
    checked += 1;
    if (result?.status === 'disetujui') verified += 1;
  }
  return { checked, verified };
}

export async function listMyIbChangeRequests(userId: number) {
  const rows = await db
    .select()
    .from(ibChangeRequests)
    .where(eq(ibChangeRequests.userId, userId))
    .orderBy(desc(ibChangeRequests.createdAt));
  return { requests: rows.map((r) => serializeIbChange(r)) };
}

export async function adminListIbChangeRequests(status?: string) {
  const rows = await db
    .select()
    .from(ibChangeRequests)
    .orderBy(desc(ibChangeRequests.createdAt))
    .limit(200);
  const filtered = status ? rows.filter((r) => r.status === status) : rows;
  const userIds = [...new Set(filtered.map((r) => r.userId))];
  const userRows = userIds.length
    ? await db.select().from(users)
    : [];
  const labelById = new Map(
    userRows.map((u) => [
      u.id,
      `${u.firstName || 'Member'}${u.username ? ` @${u.username}` : ''} (ID ${u.id})`,
    ])
  );
  return {
    requests: filtered.map((r) =>
      serializeIbChange(r, { admin: true, userLabel: labelById.get(r.userId) || `ID ${r.userId}` })
    ),
  };
}

export async function adminReviewIbChangeRequest(
  adminId: number,
  id: number,
  status: IbChangeStatus,
  adminNote?: string | null
) {
  const [row] = await db.select().from(ibChangeRequests).where(eq(ibChangeRequests.id, id));
  if (!row) throw new LedgerError('Pendaftaran akun tidak ditemukan.', 404);
  const [updated] = await db
    .update(ibChangeRequests)
    .set({
      status,
      adminNote: adminNote?.trim() || row.adminNote,
      reviewedBy: adminId,
      reviewedAt: new Date(),
      updatedAt: new Date(),
    })
    .where(eq(ibChangeRequests.id, id))
    .returning();
  if (row.status !== status) {
    await dispatchTelegramNotification({
      userId: row.userId,
      category: 'announcement',
      title: `Ganti IB: ${IB_CHANGE_STATUS_LABELS[status]}`,
      body: `Pendaftaran akun baru Exness ${row.exnessAccountNumber} sekarang berstatus ${IB_CHANGE_STATUS_LABELS[status]}.${adminNote?.trim() ? ` Catatan admin: ${adminNote.trim()}` : ''} Cek detailnya di Mini App menu Ganti IB.`,
    }).catch(() => null);
  }
  return serializeIbChange(updated, { admin: true });
}

export async function getIbChangeProof(
  id: number,
  requester: { userId?: number; admin?: boolean }
): Promise<{ filePath: string; mime: string; fileName: string }> {
  const [row] = await db.select().from(ibChangeRequests).where(eq(ibChangeRequests.id, id));
  if (!row || !row.proofFilePath) throw new LedgerError('Bukti tidak ditemukan.', 404);
  if (!requester.admin && requester.userId !== row.userId) {
    throw new LedgerError('Tidak berhak mengakses bukti ini.', 403);
  }
  return {
    filePath: row.proofFilePath,
    mime: row.proofMime || 'image/jpeg',
    fileName: row.proofFileName || 'bukti-ganti-ib.jpg',
  };
}
