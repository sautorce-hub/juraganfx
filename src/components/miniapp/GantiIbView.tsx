import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, CheckCircle2, Clock, FileImage, ShieldAlert, Upload } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';

/**
 * Ganti IB / Pindah IB ke Juragan FX: panduan + form pengajuan + status.
 * Persetujuan akhir mengikuti ketentuan Exness, tidak dijanjikan.
 */
interface IbChangeDto {
  id: number;
  exnessAccountNumber: string;
  fullName: string;
  email: string | null;
  note: string | null;
  status: string;
  statusLabel: string;
  adminNote: string | null;
  hasProof: boolean;
  createdAt: string;
}

const card =
  'rounded-2xl border border-orange-500/30 bg-zinc-950 p-4 shadow-[0_0_24px_rgba(249,115,22,0.08)]';
const inputCls =
  'w-full rounded-xl border border-orange-500/25 bg-black px-3 py-2.5 text-sm text-zinc-100 outline-none focus:border-orange-400';
const labelCls = 'mb-1 block text-[11px] font-semibold uppercase tracking-wide text-orange-300/80';

const STATUS_STYLE: Record<string, string> = {
  menunggu: 'bg-amber-500/15 text-amber-300',
  diproses: 'bg-sky-500/15 text-sky-300',
  disetujui: 'bg-emerald-500/15 text-emerald-300',
  ditolak: 'bg-red-500/15 text-red-300',
};

export function GantiIbView() {
  const [requests, setRequests] = useState<IbChangeDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [accountNumber, setAccountNumber] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [agreed, setAgreed] = useState(false);

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ requests: IbChangeDto[] }>('/api/member/ib-change');
      setRequests(res.requests);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal memuat pengajuan.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const submit = async () => {
    setSubmitting(true);
    setMsg(null);
    try {
      if (!agreed) throw new Error('Centang persetujuan dulu.');
      let proofContentBase64: string | undefined;
      if (proofFile) {
        if (!/^image\/(jpeg|png|webp)$/.test(proofFile.type)) {
          throw new Error('Bukti harus gambar JPG, PNG, atau WebP.');
        }
        if (proofFile.size > 3 * 1024 * 1024) throw new Error('Bukti melebihi batas 3 MB.');
        proofContentBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
          reader.onerror = () => reject(new Error('File bukti tidak terbaca.'));
          reader.readAsDataURL(proofFile);
        });
      }
      await apiRequest('/api/member/ib-change', {
        method: 'POST',
        body: JSON.stringify({
          exnessAccountNumber: accountNumber.trim(),
          fullName: fullName.trim(),
          email: email.trim() || undefined,
          note: note.trim() || undefined,
          proofFileName: proofFile?.name,
          proofContentBase64,
        }),
      });
      hapticResult('success');
      setMsg({
        ok: true,
        text: 'Pengajuan ganti IB terkirim, status Menunggu. Admin akan memproses dan kamu dapat notifikasi bot saat status berubah.',
      });
      setAccountNumber('');
      setNote('');
      setProofFile(null);
      setAgreed(false);
      await load();
    } catch (err) {
      hapticResult('error');
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal mengirim pengajuan.' });
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-full bg-black px-4 py-5 text-zinc-100">
      <div className="mb-1 flex items-center gap-2">
        <ArrowRightLeft className="h-6 w-6 text-orange-400" />
        <h2 className="text-xl font-extrabold tracking-tight">
          Ganti <span className="text-orange-400">IB</span> Exness
        </h2>
      </div>
      <p className="mb-4 text-xs leading-relaxed text-zinc-400">
        Sudah punya akun Exness di IB lain? Pindah ke IB Juragan FX supaya dapat cashback rebate
        40–70%, sinyal, dan robot trading. Proses akhir mengikuti ketentuan Exness — persetujuan
        tidak bisa dijanjikan, tapi tim kami bantu kawal pengajuannya.
      </p>

      {msg && (
        <div
          className={`mb-4 rounded-xl border px-3 py-2.5 text-sm ${
            msg.ok
              ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300'
              : 'border-red-500/40 bg-red-500/10 text-red-300'
          }`}
        >
          {msg.text}
        </div>
      )}

      <div className={`${card} mb-3`}>
        <p className="mb-2 font-bold text-orange-300">Langkah pindah IB</p>
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-zinc-300">
          <li>Isi form pengajuan di bawah: nomor akun Exness, nama sesuai akun, email Exness.</li>
          <li>
            Lampirkan screenshot akun Exness kamu (opsional, mempercepat verifikasi). Jangan
            lampirkan password apa pun.
          </li>
          <li>Admin memeriksa dan memproses pengajuan; status bisa kamu pantau di halaman ini.</li>
          <li>
            Bila Exness meminta konfirmasi dari sisi kamu (email/live chat Exness), ikuti arahan
            admin di catatan status atau tiket Support.
          </li>
          <li>
            Setelah disetujui Exness, hubungkan akun di menu Akun Trading untuk verifikasi IB dan
            cashback mulai terhitung dari komisi terkonfirmasi.
          </li>
        </ol>
        <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-300">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Syarat umum Exness: akun tidak sedang punya posisi terbuka saat proses dan memenuhi
          ketentuan partner Exness. Ketentuan bisa berubah mengikuti kebijakan Exness.
        </p>
      </div>

      <div className={`${card} mb-3`}>
        <p className="mb-3 font-bold text-orange-300">Form pengajuan</p>
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Nomor akun Exness</label>
            <input
              className={inputCls}
              inputMode="numeric"
              value={accountNumber}
              onChange={(e) => setAccountNumber(e.target.value.replace(/[^\d]/g, ''))}
              placeholder="Contoh 123456789"
              maxLength={20}
            />
          </div>
          <div>
            <label className={labelCls}>Nama sesuai akun Exness</label>
            <input
              className={inputCls}
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              placeholder="Nama lengkap"
              maxLength={120}
            />
          </div>
          <div>
            <label className={labelCls}>Email Exness (opsional)</label>
            <input
              className={inputCls}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="email@contoh.com"
              maxLength={160}
            />
          </div>
          <div>
            <label className={labelCls}>Catatan (opsional)</label>
            <textarea
              className={inputCls}
              rows={3}
              value={note}
              onChange={(e) => setNote(e.target.value)}
              placeholder="Mis. IB lama sudah tidak aktif, akun tidak ada posisi terbuka."
              maxLength={1000}
            />
          </div>
          <div>
            <label className={labelCls}>Bukti screenshot (opsional, JPG/PNG/WebP maks 3 MB)</label>
            <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-orange-500/40 bg-black px-3 py-3 text-sm text-zinc-300">
              {proofFile ? <FileImage className="h-4 w-4 text-orange-400" /> : <Upload className="h-4 w-4 text-orange-400" />}
              {proofFile ? proofFile.name : 'Pilih screenshot akun Exness'}
              <input
                type="file"
                accept="image/jpeg,image/png,image/webp"
                className="hidden"
                onChange={(e) => setProofFile(e.target.files?.[0] ?? null)}
              />
            </label>
          </div>
          <button
            onClick={() => {
              hapticTap();
              setAgreed(!agreed);
            }}
            className="flex w-full items-start gap-2 rounded-xl border border-orange-500/25 bg-black px-3 py-3 text-left text-xs leading-relaxed text-zinc-300"
          >
            <span
              className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${
                agreed ? 'border-orange-400 bg-orange-500 text-black' : 'border-zinc-600'
              }`}
            >
              {agreed ? <CheckCircle2 className="h-4 w-4" /> : null}
            </span>
            Saya mengajukan pindah IB akun Exness ini ke Juragan FX dan paham persetujuan akhir
            mengikuti ketentuan Exness.
          </button>
          <button
            disabled={submitting || !accountNumber || !fullName.trim() || !agreed}
            onClick={() => void submit()}
            className="w-full rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 py-3.5 text-sm font-extrabold text-black shadow-[0_0_24px_rgba(249,115,22,0.35)] transition active:scale-[0.99] disabled:opacity-40"
          >
            {submitting ? 'Mengirim…' : 'Ajukan Ganti IB'}
          </button>
        </div>
      </div>

      <div className={card}>
        <p className="mb-2 font-bold text-orange-300">Status pengajuan saya</p>
        {loading ? (
          <p className="py-4 text-center text-sm text-zinc-500">Memuat…</p>
        ) : requests.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-zinc-400">
            <Clock className="h-4 w-4 text-orange-400/70" /> Belum ada pengajuan ganti IB.
          </p>
        ) : (
          requests.map((r) => (
            <div key={r.id} className="border-b border-zinc-900 py-3 last:border-0">
              <div className="flex items-center justify-between gap-2">
                <p className="text-sm font-bold">Akun {r.exnessAccountNumber}</p>
                <span
                  className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                    STATUS_STYLE[r.status] || 'bg-zinc-800 text-zinc-300'
                  }`}
                >
                  {r.statusLabel}
                </span>
              </div>
              <p className="mt-0.5 text-[11px] text-zinc-500">
                {new Date(r.createdAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB
                {r.hasProof ? ' · bukti terlampir' : ''}
              </p>
              {r.adminNote && <p className="mt-1 text-xs text-orange-200">Catatan admin: {r.adminNote}</p>}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
