import crypto from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import { and, desc, eq } from 'drizzle-orm';
import { db } from '../../db/index.ts';
import { ibChangeRequests, users } from '../../db/schema.ts';
import { LedgerError } from './ledger.ts';
import { dispatchTelegramNotification } from './telegram.ts';

/**
 * Pengajuan Ganti IB / Pindah IB ke Juragan FX. Status dikelola admin;
 * persetujuan akhir mengikuti ketentuan Exness, tidak dijanjikan.
 * Bukti screenshot opsional: gambar saja, maks 3 MB, disimpan di luar
 * folder public, hanya admin & pemilik yang bisa akses.
 */

export const IB_CHANGE_STATUSES = ['menunggu', 'diproses', 'disetujui', 'ditolak'] as const;
export type IbChangeStatus = (typeof IB_CHANGE_STATUSES)[number];

export const IB_CHANGE_STATUS_LABELS: Record<IbChangeStatus, string> = {
  menunggu: 'Menunggu',
  diproses: 'Diproses',
  disetujui: 'Disetujui',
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
    throw new LedgerError('Pengajuan ganti IB untuk akun ini masih berjalan. Cek statusnya di bawah.', 409);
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
    return serializeIbChange(row);
  } catch (err) {
    if (proofPath) await fs.unlink(proofPath).catch(() => null);
    throw err;
  }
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
  if (!row) throw new LedgerError('Pengajuan tidak ditemukan.', 404);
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
      body: `Pengajuan pindah IB akun Exness ${row.exnessAccountNumber} sekarang berstatus ${IB_CHANGE_STATUS_LABELS[status]}.${adminNote?.trim() ? ` Catatan admin: ${adminNote.trim()}` : ''} Proses akhir mengikuti ketentuan Exness. Cek detailnya di Mini App menu Ganti IB.`,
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
