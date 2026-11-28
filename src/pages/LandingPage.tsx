import React, { useEffect, useState } from 'react';
import { ArrowRight, BookOpen, ChevronDown, ShieldCheck, Wallet } from 'lucide-react';
import { BrokerLogo, JfxLogo } from '../components/BrandAssets.tsx';
import { apiRequest } from '../lib/api.ts';

interface LandingData {
  brokers: Array<{
    id: number;
    code: string;
    name: string;
    descriptionId: string;
    descriptionEn: string;
    officialUrl: string;
    ibLink: string;
    accountTypes: Array<{
      id: number;
      name: string;
      rebateRate: string;
      rebateModel: string;
      minDeposit: string;
      spreadInfo: string;
    }>;
  }>;
  articles: Array<{
    id: number;
    slug: string;
    titleId: string;
    summaryId: string;
    coverImageUrl: string | null;
    readMinutes: number;
  }>;
  telegramMiniAppUrl: string | null;
}

const FAQS = [
  {
    q: 'Apa itu Juragan FX?',
    a: 'Juragan FX adalah platform Introducing Broker (IB) multi-broker untuk Exness dan HFM. Kami membantu trader melacak rebate cashback terverifikasi, menghitung risiko posisi, memantau jadwal ekonomi, dan menarik cashback secara transparan.',
  },
  {
    q: 'Apakah Juragan FX menerima deposit dana trading?',
    a: 'Tidak. Juragan FX bukan broker eksekusi dan tidak menerima deposit maupun mengeksekusi transaksi trading. Seluruh dana trading dan eksekusi order berada langsung di akun broker Exness atau HFM milik Anda.',
  },
  {
    q: 'Bagaimana cashback dihitung dan dicairkan?',
    a: 'Setelah akun trading MT4/MT5 Anda terverifikasi berada di jaringan mitra Juragan FX, setiap komisi IB yang terkonfirmasi dari broker dihitung sesuai aturan cashback dan dicatat dalam ledger dompet yang dapat ditarik ke bank lokal Indonesia, e-wallet, PayPal, atau USDT.',
  },
  {
    q: 'Apakah spread atau komisi trading saya bertambah?',
    a: 'Tidak ada markup tersembunyi dari Juragan FX. Rebate berasal dari pembagian komisi kemitraan standar yang dibayarkan broker kepada Introducing Broker.',
  },
];

export function LandingPage({
  onLaunchWebApp,
  onOpenAdmin,
}: {
  onLaunchWebApp: () => void;
  onOpenAdmin: () => void;
}) {
  const [data, setData] = useState<LandingData | null>(null);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [legalModal, setLegalModal] = useState<'risk' | 'privacy' | 'terms' | null>(null);

  useEffect(() => {
    apiRequest<LandingData>('/api/public/landing', { authMode: 'none' })
      .then(setData)
      .catch(() => {});
  }, []);

  return (
    <div className="min-h-screen bg-[#080D15] text-[#F8FAFC]">
      {/* Strict 3-Zone Top Bar */}
      <header className="sticky top-0 z-30 border-b border-slate-800/80 bg-[#080D15]/90 backdrop-blur-md">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <a href="/" className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <JfxLogo size={32} />
            <span className="text-base font-bold tracking-tight text-[#F8FAFC]">Juragan FX</span>
          </a>

          <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-[#94A3B8]">
            <a href="#brokers" className="hover:text-[#F8FAFC] transition-colors whitespace-nowrap shrink-0">
              Brokers
            </a>
            <a href="#cashback" className="hover:text-[#F8FAFC] transition-colors whitespace-nowrap shrink-0">
              Cashback
            </a>
            <a href="#academy" className="hover:text-[#F8FAFC] transition-colors whitespace-nowrap shrink-0">
              Academy
            </a>
            <a href="#faq" className="hover:text-[#F8FAFC] transition-colors whitespace-nowrap shrink-0">
              FAQ
            </a>
          </nav>

          <div className="flex items-center gap-3 shrink-0">
            <button
              onClick={onLaunchWebApp}
              className="px-4 py-2 rounded-lg bg-[#D4AF37] text-[#080D15] text-xs font-bold hover:bg-[#E5C76B] transition-colors whitespace-nowrap shrink-0"
            >
              Buka Mini App
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section */}
      <section className="max-w-6xl mx-auto px-4 sm:px-6 pt-10 pb-14">
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
          <div className="lg:col-span-6 flex flex-col justify-center space-y-5">
            <p className="text-xs font-medium text-[#D4AF37]">
              Multi-Broker Forex Introducing Broker Platform
            </p>
            <h1
              className="font-bold tracking-tight text-[#F8FAFC]"
              style={{ fontSize: 'clamp(2.25rem, 4vw, 3.35rem)', lineHeight: 1.1, textWrap: 'balance' }}
            >
              Trade Smart. Earn Verified Cashback.
            </h1>
            <p className="text-[15px] leading-relaxed text-[#94A3B8] max-w-xl">
              Juragan FX menghubungkan akun trading Exness dan HFM Anda dengan pencatatan rebate cashback berbasis ledger yang transparan, kalkulator risiko presisi, analisis pasar, dan penarikan dana ke bank Indonesia, e-wallet, maupun USDT.
            </p>

            <div className="flex flex-wrap items-center gap-3 pt-2">
              <button
                onClick={onLaunchWebApp}
                className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#D4AF37] text-[#080D15] text-sm font-bold hover:bg-[#E5C76B] transition-colors"
              >
                <span>Masuk ke Juragan FX</span>
                <ArrowRight className="w-4 h-4" />
              </button>
              {data?.telegramMiniAppUrl && (
                <a
                  href={data.telegramMiniAppUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-2 px-5 py-3 rounded-xl bg-[#17212F] border border-slate-700 text-sm font-semibold text-[#F8FAFC] hover:border-[#D4AF37]/60 transition-colors"
                >
                  Launch in Telegram
                </a>
              )}
            </div>

            <div className="pt-4 border-t border-slate-800/80 grid grid-cols-3 gap-4 text-xs">
              <div>
                <div className="text-[#94A3B8]">Broker Mitra</div>
                <div className="text-sm font-semibold text-[#F8FAFC] mt-0.5">Exness · HFM</div>
              </div>
              <div>
                <div className="text-[#94A3B8]">Pencatatan</div>
                <div className="text-sm font-semibold text-[#F8FAFC] mt-0.5">Ledger Audit</div>
              </div>
              <div>
                <div className="text-[#94A3B8]">Pencairan</div>
                <div className="text-sm font-semibold text-[#F8FAFC] mt-0.5">IDR · PayPal · USDT</div>
              </div>
            </div>
          </div>

          <div className="lg:col-span-6">
            <div className="relative h-full min-h-[280px] rounded-2xl overflow-hidden border border-slate-800 bg-[#111827]">
              <img
                src="/src/assets/images/hero_juragan_trading_1795888681813.jpg"
                alt="Juragan FX Executive Trading Workspace"
                referrerPolicy="no-referrer"
                className="w-full h-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#080D15]/85 via-[#080D15]/25 to-transparent" />
              <div className="absolute bottom-4 left-4 right-4 flex items-center justify-between text-xs text-[#F8FAFC]">
                <span>Exness & HFM Partner Rebate Desk</span>
                <span className="font-mono-num text-[#D4AF37]">MT4 · MT5</span>
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Partner Brokers */}
      <section id="brokers" className="border-t border-slate-800/80 bg-[#111827]/40 py-14">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="max-w-2xl">
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]">
              Broker Partner Terintegrasi
            </h2>
            <p className="text-sm text-[#94A3B8] mt-2">
              Daftarkan akun trading baru atau tautkan akun yang memenuhi syarat di bawah jaringan partner Juragan FX. Ketersediaan produk mengikuti regulasi yurisdiksi Anda.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
            {(data?.brokers || []).map((broker) => (
              <div
                key={broker.id}
                className="rounded-2xl bg-[#17212F] border border-slate-800 p-6 flex flex-col justify-between space-y-5"
              >
                <div className="space-y-3">
                  <BrokerLogo code={broker.code} />
                  <p className="text-sm text-[#94A3B8] leading-relaxed">{broker.descriptionId}</p>
                  <div className="pt-2 space-y-2 border-t border-slate-800">
                    {broker.accountTypes.map((t) => (
                      <div key={t.id} className="flex items-center justify-between text-xs py-1">
                        <span className="text-[#F8FAFC] font-medium">
                          {t.name} <span className="text-[#94A3B8]">· Min {t.minDeposit}</span>
                        </span>
                        <span className="font-mono-num text-[#D4AF37] font-semibold">
                          {t.rebateModel === 'commission_percentage'
                            ? `${Number(t.rebateRate).toFixed(0)}% Komisi IB`
                            : `$${Number(t.rebateRate).toFixed(2)} / lot`}
                        </span>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="flex items-center gap-3 pt-2">
                  <button
                    onClick={onLaunchWebApp}
                    className="flex-1 py-2.5 px-4 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold hover:bg-[#E5C76B] transition-colors"
                  >
                    Tautkan Akun {broker.name}
                  </button>
                  <a
                    href={broker.ibLink || broker.officialUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="py-2.5 px-4 rounded-xl bg-[#080D15] border border-slate-700 text-xs font-medium text-[#F8FAFC] hover:border-slate-500 transition-colors"
                  >
                    {broker.ibLink ? 'Daftar Partner' : 'Portal Resmi'}
                  </a>
                </div>
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Cashback Mechanics */}
      <section id="cashback" className="py-14 max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
        <div className="max-w-2xl">
          <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]">
            Arsitektur Rebate & Keamanan Dana
          </h2>
          <p className="text-sm text-[#94A3B8] mt-2">
            Setiap perubahan saldo rebate tercatat dalam ledger transaksi yang tidak dapat diubah tanpa audit trail administratif.
          </p>
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
          <div className="rounded-2xl bg-[#17212F] border border-slate-800 p-6 space-y-2.5">
            <ShieldCheck className="w-5 h-5 text-[#D4AF37]" />
            <h3 className="text-base font-semibold text-[#F8FAFC]">01. Verifikasi Jaringan Partner</h3>
            <p className="text-sm text-[#94A3B8] leading-relaxed">
              Setiap nomor akun MT4/MT5 diverifikasi kepemilikannya di bawah kode IB Juragan FX tanpa pernah meminta kata sandi trading atau investor Anda.
            </p>
          </div>
          <div className="rounded-2xl bg-[#17212F] border border-slate-800 p-6 space-y-2.5">
            <Wallet className="w-5 h-5 text-[#D4AF37]" />
            <h3 className="text-base font-semibold text-[#F8FAFC]">02. Perhitungan Berbasis Komisi</h3>
            <p className="text-sm text-[#94A3B8] leading-relaxed">
              Cashback hanya dihitung dari laporan komisi broker terkonfirmasi, dengan proteksi idempotensi agar tidak terjadi pengkreditan ganda atau saldo negatif.
            </p>
          </div>
          <div className="rounded-2xl bg-[#17212F] border border-slate-800 p-6 space-y-2.5">
            <BookOpen className="w-5 h-5 text-[#D4AF37]" />
            <h3 className="text-base font-semibold text-[#F8FAFC]">03. Edukasi & Kalkulator Risiko</h3>
            <p className="text-sm text-[#94A3B8] leading-relaxed">
              Dilengkapi kalkulator position size, nilai pip per instrumen (XAU/USD, FX, Crypto), kalender ekonomi, dan materi manajemen risiko.
            </p>
          </div>
        </div>
      </section>

      {/* Academy Preview */}
      {data && data.articles.length > 0 && (
        <section id="academy" className="border-t border-slate-800/80 bg-[#111827]/40 py-14">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
            <div className="flex items-end justify-between gap-4">
              <div>
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]">
                  Juragan FX Trading Academy
                </h2>
                <p className="text-sm text-[#94A3B8] mt-1">
                  Materi edukasi terstruktur untuk disiplin manajemen risiko dan pemahaman instrumen.
                </p>
              </div>
              <button
                onClick={onLaunchWebApp}
                className="text-xs font-semibold text-[#D4AF37] hover:underline whitespace-nowrap shrink-0"
              >
                Baca Semua Materi
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
              {data.articles.map((art) => (
                <article
                  key={art.id}
                  onClick={onLaunchWebApp}
                  className="cursor-pointer rounded-2xl bg-[#17212F] border border-slate-800 overflow-hidden hover:border-[#D4AF37]/50 transition-colors"
                >
                  <div className="aspect-[4/3] bg-[#080D15] overflow-hidden">
                    {art.coverImageUrl ? (
                      <img
                        src={art.coverImageUrl}
                        alt={art.titleId}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex items-center justify-center text-xs text-[#94A3B8]">
                        Juragan FX Academy
                      </div>
                    )}
                  </div>
                  <div className="p-5 space-y-2">
                    <div className="text-xs text-[#94A3B8]">{art.readMinutes} menit baca</div>
                    <h3 className="text-base font-semibold text-[#F8FAFC] leading-snug">{art.titleId}</h3>
                    <p className="text-xs text-[#94A3B8] line-clamp-2">{art.summaryId}</p>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* FAQ */}
      <section id="faq" className="py-14 max-w-4xl mx-auto px-4 sm:px-6 space-y-6">
        <h2 className="text-2xl font-bold tracking-tight text-[#F8FAFC]">Pertanyaan Umum</h2>
        <div className="divide-y divide-slate-800 border border-slate-800 rounded-2xl bg-[#17212F]">
          {FAQS.map((item, idx) => (
            <div key={item.q} className="p-5">
              <button
                onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                className="w-full flex items-center justify-between text-left gap-4"
              >
                <span className="text-sm font-semibold text-[#F8FAFC]">{item.q}</span>
                <ChevronDown
                  className={`w-4 h-4 text-[#94A3B8] shrink-0 transition-transform ${
                    openFaq === idx ? 'rotate-180 text-[#D4AF37]' : ''
                  }`}
                />
              </button>
              {openFaq === idx && <p className="mt-3 text-xs leading-relaxed text-[#94A3B8]">{item.a}</p>}
            </div>
          ))}
        </div>
      </section>

      {/* Footer & Legal Disclosures */}
      <footer className="border-t border-slate-800 bg-[#080D15] py-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
          <div className="rounded-xl bg-[#111827] border border-slate-800 p-4 text-xs text-[#94A3B8] leading-relaxed">
            <strong className="text-[#F8FAFC]">Pengungkapan Risiko & Kepatuhan:</strong> Perdagangan Forex dan CFD dengan margin memiliki tingkat risiko tinggi dan mungkin tidak sesuai untuk semua investor. Juragan FX bertindak semata-mata sebagai platform Introducing Broker (IB) independen, bukan broker eksekusi, tidak menerima deposit dana trading, dan tidak menjanjikan keuntungan atau akurasi sinyal. Pastikan layanan broker tersedia secara legal di yurisdiksi Anda sebelum mendaftar.
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 text-xs text-[#94A3B8]">
            <div className="flex items-center gap-2">
              <JfxLogo size={24} />
              <span>© {new Date().getFullYear()} Juragan FX — Trade Smart. Earn More.</span>
            </div>
            <div className="flex flex-wrap items-center gap-5">
              <button onClick={() => setLegalModal('risk')} className="hover:text-[#F8FAFC]">
                Risk Disclosure
              </button>
              <button onClick={() => setLegalModal('privacy')} className="hover:text-[#F8FAFC]">
                Privacy Policy
              </button>
              <button onClick={() => setLegalModal('terms')} className="hover:text-[#F8FAFC]">
                Terms & Conditions
              </button>
              <button onClick={onOpenAdmin} className="text-[#D4AF37] hover:underline">
                Admin Portal
              </button>
            </div>
          </div>
        </div>
      </footer>

      {legalModal && (
        <div className="fixed inset-0 z-50 bg-black/75 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[#17212F] border border-slate-700 p-6 space-y-4">
            <h3 className="text-lg font-bold text-[#F8FAFC]">
              {legalModal === 'risk'
                ? 'Risk Disclosure'
                : legalModal === 'privacy'
                ? 'Privacy Policy'
                : 'Terms & Conditions'}
            </h3>
            <p className="text-xs leading-relaxed text-[#94A3B8]">
              {legalModal === 'risk' &&
                'Leveraged trading in Foreign Exchange and CFDs carries a high level of risk and may result in the loss of your entire trading capital. Juragan FX does not provide investment advice, execute orders, or hold trading deposits. Past analysis or hypothetical calculator scenarios do not guarantee future performance.'}
              {legalModal === 'privacy' &&
                'Juragan FX stores your Telegram ID, profile metadata, linked trading account numbers, and payout details strictly for partner rebate verification, financial ledger accounting, and withdrawal compliance. We never request or store MT4/MT5 trading passwords.'}
              {legalModal === 'terms' &&
                'Cashback rebates are calculated exclusively from verified Introducing Broker commissions received from partner brokers on eligible verified accounts. Self-referral, multi-account abuse, or wash trading will void eligibility. Withdrawals are subject to AML/compliance review.'}
            </p>
            <button
              onClick={() => setLegalModal(null)}
              className="w-full py-2.5 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold"
            >
              Tutup
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
