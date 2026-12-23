import fs from 'node:fs';
import { Router } from 'express';
import { z } from 'zod';
import {
  AdminRequest,
  AuthenticatedRequest,
  requireAdminAuth,
  requireUserAuth,
} from '../middleware/auth.ts';
import {
  IB_CHANGE_STATUSES,
  adminListIbChangeRequests,
  adminReviewIbChangeRequest,
  createIbChangeRequest,
  getIbChangeProof,
  listMyIbChangeRequests,
  recheckMyIbChangeRequest,
} from '../services/ibChange.ts';

/**
 * Ganti IB ke Juragan FX: member minta ganti partner sendiri ke Exness
 * (tutorial), lalu mendaftarkan akun baru; verifikasi OTOMATIS via API
 * partner Exness + cek ulang berkala. Admin hanya fallback manual.
 */
export const ibChangeRouter = Router();

ibChangeRouter.get('/member/ib-change', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try { res.json(await listMyIbChangeRequests(req.user!.id)); } catch (e) { next(e); }
});

ibChangeRouter.post('/member/ib-change', requireUserAuth, async (req: AuthenticatedRequest, res, next) => {
  try {
    const input = z
      .object({
        exnessAccountNumber: z.string().trim().min(4).max(20),
        fullName: z.string().trim().min(2).max(120),
        email: z.string().trim().email().max(160).optional().nullable(),
        note: z.string().trim().max(1000).optional().nullable(),
        proofFileName: z.string().max(160).optional().nullable(),
        // maks 3 MB gambar => ~4 jt karakter base64 (limit JSON app 4mb,
        // jadi bukti praktis di bawah ~2,8 MB; divalidasi lagi di service)
        proofContentBase64: z.string().max(4_100_000).optional().nullable(),
      })
      .parse(req.body);
    const request = await createIbChangeRequest(req.user!.id, {
      exnessAccountNumber: input.exnessAccountNumber,
      fullName: input.fullName,
      email: input.email,
      note: input.note,
      proof: input.proofContentBase64
        ? { fileName: input.proofFileName || 'bukti.jpg', contentBase64: input.proofContentBase64 }
        : null,
    });
    res.status(201).json({ request });
  } catch (e) { next(e); }
});

ibChangeRouter.post(
  '/member/ib-change/:id/recheck',
  requireUserAuth,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      res.json({ request: await recheckMyIbChangeRequest(req.user!.id, Number(req.params.id)) });
    } catch (e) { next(e); }
  }
);

ibChangeRouter.get(
  '/member/ib-change/:id/proof',
  requireUserAuth,
  async (req: AuthenticatedRequest, res, next) => {
    try {
      const proof = await getIbChangeProof(Number(req.params.id), { userId: req.user!.id });
      res.setHeader('Content-Type', proof.mime);
      res.setHeader('Content-Disposition', `inline; filename="${proof.fileName.replace(/"/g, '')}"`);
      fs.createReadStream(proof.filePath).pipe(res);
    } catch (e) { next(e); }
  }
);

ibChangeRouter.get('/admin/ib-change', requireAdminAuth, async (req: AdminRequest, res, next) => {
  try {
    const status = typeof req.query.status === 'string' ? req.query.status : undefined;
    res.json(await adminListIbChangeRequests(status));
  } catch (e) { next(e); }
});

ibChangeRouter.patch('/admin/ib-change/:id', requireAdminAuth, async (req: AdminRequest, res, next) => {
  try {
    const input = z
      .object({
        status: z.enum(IB_CHANGE_STATUSES),
        adminNote: z.string().trim().max(1000).optional().nullable(),
      })
      .parse(req.body);
    res.json({
      request: await adminReviewIbChangeRequest(req.admin!.id, Number(req.params.id), input.status, input.adminNote),
    });
  } catch (e) { next(e); }
});

ibChangeRouter.get(
  '/admin/ib-change/:id/proof',
  requireAdminAuth,
  async (req: AdminRequest, res, next) => {
    try {
      const proof = await getIbChangeProof(Number(req.params.id), { admin: true });
      res.setHeader('Content-Type', proof.mime);
      res.setHeader('Content-Disposition', `inline; filename="${proof.fileName.replace(/"/g, '')}"`);
      fs.createReadStream(proof.filePath).pipe(res);
    } catch (e) { next(e); }
  }
);
