import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRightLeft, CheckCircle2, Clock, Copy, FileImage, ShieldAlert, Upload } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';

/**
 * Ganti IB ke Juragan FX: member SENDIRI yang minta ganti partner ke
 * Exness (tutorial lengkap di halaman ini). Setelah disetujui Exness dan
 * membuka akun MT5 baru, member mendaftarkan akun barunya di form bawah.
 * Verifikasi di Juragan FX OTOMATIS via API partner Exness: ditemukan di
 * bawah IB = langsung Terverifikasi; belum ditemukan = Menunggu
 * sinkronisasi Exness dan dicek ulang berkala otomatis.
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
  autoCheckStatus: string | null;
  autoCheckNote: string | null;
  lastAutoCheckAt: string | null;
  hasProof: boolean;
  createdAt: string;
}

export interface GantiIbViewProps {
  brokers?: Array<{ code: string; name: string; ibLink: string }>;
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

export function GantiIbView({ brokers }: GantiIbViewProps) {
  const [requests, setRequests] = useState<IbChangeDto[]>([]);
  const [loading, setLoading] = useState(true);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [recheckingId, setRecheckingId] = useState<number | null>(null);
  const [copied, setCopied] = useState<string | null>(null);
  const [accountNumber, setAccountNumber] = useState('');
  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [note, setNote] = useState('');
  const [proofFile, setProofFile] = useState<File | null>(null);
  const [agreed, setAgreed] = useState(false);

  const ibLink =
    brokers?.find((b) => b.code.toLowerCase() === 'exness')?.ibLink ||
    'https://one.exnessonelink.com/a/phupbd8jd8';

  const templateId = `Halo Exness, saya ingin mengajukan ganti partner/IB (change partner) akun saya ke partner Juragan FX. Link partner baru saya: ${ibLink}. Mohon dibantu prosesnya dan beri tahu saya bila perlu verifikasi kepemilikan akun. Terima kasih.`;
  const templateEn = `Hello Exness, I would like to request a partner/IB change for my account to Juragan FX. My new partner link is: ${ibLink}. Please help process this request and let me know if you need any ownership verification. Thank you.`;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{ requests: IbChangeDto[] }>('/api/member/ib-change');
      setRequests(res.requests);
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal memuat status.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      hapticResult('success');
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setMsg({ ok: false, text: 'Gagal menyalin. Salin manual teksnya.' });
    }
  };

  const submit = async () => {
    setSubmitting(true);
    setMsg(null);
    try {
      if (!agreed) throw new Error('Centang pernyataan dulu.');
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
      const res = await apiRequest<{ request: IbChangeDto }>('/api/member/ib-change', {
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
        ok: res.request.status === 'disetujui',
        text:
          res.request.status === 'disetujui'
            ? 'Terverifikasi otomatis via API Exness. Akun barumu terhubung dan tier/VIP diperbarui.'
            : res.request.autoCheckNote ||
              'Akun terdaftar. Sistem mengecek otomatis ke API Exness dan mengecek ulang berkala.',
      });
      setAccountNumber('');
      setNote('');
      setProofFile(null);
      setAgreed(false);
      await load();
    } catch (err) {
      hapticResult('error');
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal mendaftarkan akun.' });
    } finally {
      setSubmitting(false);
    }
  };

  const recheck = async (r: IbChangeDto) => {
    setRecheckingId(r.id);
    setMsg(null);
    try {
      const res = await apiRequest<{ request: IbChangeDto }>(`/api/member/ib-change/${r.id}/recheck`, {
        method: 'POST',
      });
      setMsg({
        ok: res.request.status === 'disetujui',
        text: res.request.autoCheckNote || `Status sekarang: ${res.request.statusLabel}.`,
      });
      if (res.request.status === 'disetujui') hapticResult('success');
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Cek ulang gagal.' });
    } finally {
      setRecheckingId(null);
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
        Sudah punya akun Exness di IB lain? Kamu sendiri yang minta ganti partner ke Exness —
        ikuti tutorial di bawah. Setelah disetujui Exness, daftarkan akun barumu di form bawah
        dan verifikasi di Juragan FX berjalan <b className="text-zinc-200">otomatis via API Exness</b>.
        Cashback rebate 20–50% sesuai level. Sinyal XAU dan Robot Trading khusus VIP Gold ke atas.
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
        <p className="mb-2 font-bold text-orange-300">Tutorial ganti IB (kamu yang minta ke Exness)</p>
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-zinc-300">
          <li>
            Login <b>Personal Area Exness</b> dengan akunmu sendiri (email yang terdaftar di Exness).
          </li>
          <li>
            Buka <b>live chat / support Exness</b> dari dalam Personal Area itu, lalu minta{' '}
            <b>ganti partner/IB (change partner)</b> ke Juragan FX. Pakai template pesan siap
            salin di bawah supaya tidak salah kata.
          </li>
          <li>
            Berikan <b>link IB Juragan FX</b> ini ke support Exness:
            <span className="mt-1.5 flex items-center gap-2 rounded-xl border border-orange-500/30 bg-black px-3 py-2">
              <span className="min-w-0 flex-1 truncate font-mono text-[11px] text-orange-200">{ibLink}</span>
              <button
                onClick={() => void copyText('iblink', ibLink)}
                className="flex shrink-0 items-center gap-1 rounded-lg border border-orange-500/50 px-2.5 py-1 text-[11px] font-bold text-orange-300"
              >
                <Copy className="h-3 w-3" /> {copied === 'iblink' ? 'Tersalin ✓' : 'Salin Link IB'}
              </button>
            </span>
          </li>
          <li>
            Bila Exness meminta <b>verifikasi kepemilikan</b> (kode email, dokumen, atau pertanyaan
            keamanan), selesaikan dari akunmu sendiri. Jangan pernah berikan password Exness/MT5
            ke siapa pun, termasuk admin Juragan FX.
          </li>
          <li>
            Tunggu <b>email persetujuan Exness</b> bahwa partner sudah diganti. Proses dan syaratnya
            mengikuti ketentuan Exness, bisa berbeda tiap akun.
          </li>
          <li>
            Setelah disetujui, buka <b>akun trading MT5 baru</b> di Personal Area. Akun trading
            lama bisa tetap berada di IB lama — yang masuk Juragan FX adalah akun baru setelah
            persetujuan, jadi jangan daftarkan nomor akun lama.
          </li>
          <li>
            Kembali ke halaman ini dan isi form <b>“Sudah disetujui Exness? Daftarkan akun
            barumu”</b> di bawah. Sistem langsung mengecek nomor akun barumu ke API partner
            Exness secara otomatis.
          </li>
        </ol>

        <div className="mt-4 space-y-3">
          <div>
            <p className={labelCls}>Template pesan ke support Exness (Indonesia)</p>
            <p className="rounded-xl border border-zinc-800 bg-black px-3 py-2.5 text-xs leading-relaxed text-zinc-300">
              {templateId}
            </p>
            <button
              onClick={() => void copyText('tpl-id', templateId)}
              className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-orange-500/50 px-3 py-1.5 text-xs font-bold text-orange-300"
            >
              <Copy className="h-3.5 w-3.5" /> {copied === 'tpl-id' ? 'Tersalin ✓' : 'Salin Template Indonesia'}
            </button>
          </div>
          <div>
            <p className={labelCls}>Template pesan ke support Exness (English)</p>
            <p className="rounded-xl border border-zinc-800 bg-black px-3 py-2.5 text-xs leading-relaxed text-zinc-300">
              {templateEn}
            </p>
            <button
              onClick={() => void copyText('tpl-en', templateEn)}
              className="mt-1.5 flex items-center gap-1.5 rounded-lg border border-orange-500/50 px-3 py-1.5 text-xs font-bold text-orange-300"
            >
              <Copy className="h-3.5 w-3.5" /> {copied === 'tpl-en' ? 'Tersalin ✓' : 'Salin Template English'}
            </button>
          </div>
        </div>

        <p className="mt-3 flex items-start gap-1.5 text-[11px] leading-relaxed text-amber-300">
          <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          Admin Juragan FX tidak bisa mengajukan ganti partner atas namamu — permintaan harus dari
          pemilik akun ke Exness. Ketentuan bisa berubah mengikuti kebijakan Exness.
        </p>
      </div>

      <div className={`${card} mb-3`}>
        <p className="mb-1 font-bold text-orange-300">Sudah disetujui Exness? Daftarkan akun barumu</p>
        <p className="mb-3 text-[11px] leading-relaxed text-zinc-500">
          Isi nomor akun MT5 <b className="text-zinc-300">baru</b> setelah persetujuan. Server
          langsung mengecek ke API partner Exness: ditemukan di bawah IB Juragan FX = otomatis
          Terverifikasi, akun terhubung, tier/VIP diperbarui, notifikasi bot terkirim. Belum
          ditemukan = Menunggu sinkronisasi Exness dan dicek ulang otomatis tiap jam.
        </p>
        <div className="space-y-3">
          <div>
            <label className={labelCls}>Nomor akun MT5 baru</label>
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
              placeholder="Mis. Disetujui Exness tanggal …, akun MT5 baru dibuat setelah persetujuan."
              maxLength={1000}
            />
          </div>
          <div>
            <label className={labelCls}>Bukti email persetujuan Exness (opsional, JPG/PNG/WebP maks 3 MB)</label>
            <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-orange-500/40 bg-black px-3 py-3 text-sm text-zinc-300">
              {proofFile ? <FileImage className="h-4 w-4 text-orange-400" /> : <Upload className="h-4 w-4 text-orange-400" />}
              {proofFile ? proofFile.name : 'Pilih screenshot email persetujuan'}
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
            Ganti partner saya sudah disetujui Exness dan nomor di atas adalah akun MT5 baru saya
            setelah persetujuan. Saya paham verifikasi otomatis mengikuti data API Exness.
          </button>
          <button
            disabled={submitting || !accountNumber || !fullName.trim() || !agreed}
            onClick={() => void submit()}
            className="w-full rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 py-3.5 text-sm font-extrabold text-black shadow-[0_0_24px_rgba(249,115,22,0.35)] transition active:scale-[0.99] disabled:opacity-40"
          >
            {submitting ? 'Mengecek ke API Exness…' : 'Daftarkan & Verifikasi Otomatis'}
          </button>
        </div>
      </div>

      <div className={card}>
        <p className="mb-2 font-bold text-orange-300">Status akun saya</p>
        {loading ? (
          <p className="py-4 text-center text-sm text-zinc-500">Memuat…</p>
        ) : requests.length === 0 ? (
          <p className="flex items-center gap-2 text-sm text-zinc-400">
            <Clock className="h-4 w-4 text-orange-400/70" /> Belum ada akun baru yang didaftarkan.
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
                {r.lastAutoCheckAt
                  ? ` · cek API terakhir ${new Date(r.lastAutoCheckAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB`
                  : ''}
              </p>
              {r.autoCheckNote && <p className="mt-1 text-xs leading-relaxed text-zinc-300">{r.autoCheckNote}</p>}
              {r.adminNote && <p className="mt-1 text-xs text-orange-200">Catatan admin: {r.adminNote}</p>}
              {r.status !== 'disetujui' && (
                <button
                  disabled={recheckingId === r.id}
                  onClick={() => void recheck(r)}
                  className="mt-2 rounded-lg border border-orange-500/50 px-3 py-1.5 text-xs font-bold text-orange-300 disabled:opacity-50"
                >
                  {recheckingId === r.id ? 'Mengecek API Exness…' : 'Cek Ulang Sekarang'}
                </button>
              )}
            </div>
          ))
        )}
      </div>
    </div>
  );
}
