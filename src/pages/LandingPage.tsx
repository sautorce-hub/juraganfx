import React, { useEffect, useRef, useState } from 'react';
import {
  Activity,
  ArrowRight,
  BarChart3,
  ChevronDown,
  Crown,
  Lock,
  ShieldCheck,
  Wallet,
} from 'lucide-react';
import { JfxLogo } from '../components/BrandAssets.tsx';
import { HeroLedgerPreview, PublicTickerQuote } from '../components/landing/HeroLedgerPreview.tsx';
import {
  BrokerBentoSection,
  LandingBroker,
  RebateSimulatorSection,
} from '../components/landing/RebateSimulatorAndBrokers.tsx';
import { XauRealtimeChartSection } from '../components/landing/XauRealtimeChartSection.tsx';
import { PublicAiChatbot } from '../components/landing/PublicAiChatbot.tsx';
import { apiRequest } from '../lib/api.ts';

interface LandingData {
  brokers: LandingBroker[];
  memberships?: Array<{
    id: number;
    tier: string;
    name: string;
    rank: number;
    minMonthlyLots: string;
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
  exchangeRate?: {
    rate: string | null;
    source: string;
    fetchedAt: string | null;
    available: boolean;
  };
  stats?: {
    totalCashbackUsd: number;
    totalCashbackTransactions: number;
    activePaymentChannels: number;
  };
}

const FAQS = [
  {
    q: 'Apa itu Juragan FX?',
    a: 'Juragan FX adalah platform mitra multi-broker untuk Exness dan HFM. Kami membantu trader melacak rebate cashback terverifikasi, menghitung risiko posisi, memantau jadwal ekonomi, mengakses sinyal kuantitatif, dan menarik cashback secara transparan.',
  },
  {
    q: 'Apakah Juragan FX menerima deposit dana trading?',
    a: 'Tidak. Juragan FX bukan broker eksekusi dan tidak menerima deposit maupun mengeksekusi transaksi trading. Seluruh dana trading dan eksekusi order berada langsung di akun broker Exness atau HFM milik Anda.',
  },
  {
    q: 'Bagaimana cashback dihitung dan dicairkan?',
    a: 'Setelah akun trading MT4/MT5 Anda terverifikasi berada di jaringan mitra Juragan FX, setiap pembagian komisi mitra yang terkonfirmasi dari broker dihitung sesuai aturan cashback dan dicatat dalam ledger dompet yang dapat ditarik ke bank lokal Indonesia, e-wallet, PayPal, atau USDT.',
  },
  {
    q: 'Apakah spread atau komisi trading saya bertambah?',
    a: 'Tidak ada markup tersembunyi dari Juragan FX. Rebate berasal dari pembagian komisi kemitraan standar yang dibayarkan broker kepada mitra resmi.',
  },
];

const VIP_TIER_PREVIEW = [
  { key: 'bronze', label: 'Bronze', dot: '#CD7F32', note: 'Dasar & Edukasi' },
  { key: 'silver', label: 'Silver', dot: '#CBD5E1', note: 'Sinyal Terpilih' },
  { key: 'gold', label: 'Gold', dot: '#E5B95C', note: 'Scanner & VIP Group' },
  { key: 'platinum', label: 'Platinum', dot: '#F8FAFC', note: 'AI & Smart Journal' },
  { key: 'diamond', label: 'Diamond', dot: '#38BDF8', note: 'Akses Penuh & Prioritas' },
];

function CountUpNumber({
  target,
  prefix = '',
  suffix = '',
  decimals = 0,
}: {
  target: number;
  prefix?: string;
  suffix?: string;
  decimals?: number;
}) {
  const [val, setVal] = useState(target);
  const hasAnimated = useRef(false);
  const ref = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    const el = ref.current;
    if (!el || hasAnimated.current) return;
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      setVal(target);
      hasAnimated.current = true;
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        if (!entries[0]?.isIntersecting || hasAnimated.current) return;
        hasAnimated.current = true;
        const duration = 850;
        const start = performance.now();
        const step = (now: number) => {
          const progress = Math.min(1, (now - start) / duration);
          const eased = 1 - Math.pow(1 - progress, 3);
          setVal(target * eased);
          if (progress < 1) {
            requestAnimationFrame(step);
          } else {
            setVal(target);
          }
        };
        requestAnimationFrame(step);
        observer.disconnect();
      },
      { threshold: 0.25 }
    );

    observer.observe(el);
    return () => observer.disconnect();
  }, [target]);

  const formatted =
    decimals > 0
      ? val.toLocaleString('en-US', { minimumFractionDigits: decimals, maximumFractionDigits: decimals })
      : Math.round(val).toLocaleString('id-ID');

  return (
    <span ref={ref} className="font-mono-num tabular-nums">
      {prefix}
      {formatted}
      {suffix}
    </span>
  );
}

export function LandingPage({
  onLaunchWebApp,
  onOpenAdmin,
}: {
  onLaunchWebApp: () => void;
  onOpenAdmin: () => void;
}) {
  const [data, setData] = useState<LandingData | null>(null);
  const [tickerQuotes, setTickerQuotes] = useState<PublicTickerQuote[]>([]);
  const [engineOnline, setEngineOnline] = useState<boolean | null>(null);
  const [openFaq, setOpenFaq] = useState<number | null>(0);
  const [legalModal, setLegalModal] = useState<'risk' | 'privacy' | 'terms' | null>(null);

  useEffect(() => {
    apiRequest<LandingData>('/api/public/landing', { authMode: 'none' })
      .then(setData)
      .catch(() => {});

    apiRequest<{ status: string }>('/api/health', { authMode: 'none' })
      .then((res) => setEngineOnline(res.status === 'ok'))
      .catch(() => setEngineOnline(false));

    const fetchTicker = () => {
      apiRequest<{ quotes: PublicTickerQuote[] }>('/api/public/ticker', { authMode: 'none' })
        .then((res) => setTickerQuotes(res.quotes || []))
        .catch(() => {});
    };

    fetchTicker();
    const tickerInterval = window.setInterval(fetchTicker, 15_000);
    return () => window.clearInterval(tickerInterval);
  }, []);

  // Scroll-reveal observer with zero-trap fallback
  useEffect(() => {
    const nodes = Array.from(document.querySelectorAll('.jfx-reveal'));
    if (nodes.length === 0) return;

    if (
      typeof IntersectionObserver === 'undefined' ||
      window.matchMedia('(prefers-reduced-motion: reduce)').matches
    ) {
      nodes.forEach((n) => n.classList.add('is-visible'));
      return;
    }

    const observer = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (entry.isIntersecting) {
            entry.target.classList.add('is-visible');
            observer.unobserve(entry.target);
          }
        });
      },
      { threshold: 0.08, rootMargin: '0px 0px -24px 0px' }
    );

    nodes.forEach((n) => observer.observe(n));

    // Safety timer so sections below fold never stay hidden on fast scroll
    const safetyTimer = window.setTimeout(() => {
      nodes.forEach((n) => n.classList.add('is-visible'));
    }, 1500);

    return () => {
      observer.disconnect();
      window.clearTimeout(safetyTimer);
    };
  }, [data]);

  const usdIdrRate = Number(data?.exchangeRate?.rate) > 0 ? Number(data?.exchangeRate?.rate) : 16200;
  const totalLedgerCashback = data?.stats?.totalCashbackUsd || 0;
  const paymentChannels = data?.stats?.activePaymentChannels || 14;

  const scrollToSimulator = () => {
    const el = document.getElementById('simulator');
    if (el) {
      el.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
  };

  return (
    <div className="min-h-screen bg-[#07080B] text-[#F8FAFC] selection:bg-[#E5B95C]/30 selection:text-[#F8FAFC]">
      {/* Floating Glass Navbar */}
      <header className="sticky top-0 z-40 border-b border-white/[0.07] bg-[#07080B]/75 backdrop-blur-xl">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4 sm:gap-8">
          {/* Zone 1: Metallic Brand Lockup */}
          <a href="/" className="flex items-center gap-2.5 whitespace-nowrap shrink-0">
            <JfxLogo size={32} />
            <span className="text-base font-bold tracking-tight text-[#F8FAFC]">
              Juragan <span className="text-[#E5B95C]">FX</span>
            </span>
          </a>

          {/* Zone 2: Clean Single-Line Nav Links */}
          <nav className="hidden md:flex items-center gap-7 text-xs font-medium text-slate-300">
            <a href="#simulator" className="hover:text-[#F9ECC4] transition-colors whitespace-nowrap shrink-0">
              Simulasi
            </a>
            <a href="#xau-chart" className="hover:text-[#F9ECC4] transition-colors whitespace-nowrap shrink-0">
              Chart XAU
            </a>
            <a href="#brokers" className="hover:text-[#F9ECC4] transition-colors whitespace-nowrap shrink-0">
              Broker
            </a>
            <a href="#cashback" className="hover:text-[#F9ECC4] transition-colors whitespace-nowrap shrink-0">
              Arsitektur
            </a>
            <a href="#faq" className="hover:text-[#F9ECC4] transition-colors whitespace-nowrap shrink-0">
              FAQ
            </a>
          </nav>

          {/* Zone 3: Live Engine Telemetry + Primary Gold CTA */}
          <div className="flex items-center gap-3 shrink-0">
            <div
              className="hidden lg:inline-flex items-center gap-2 px-3 py-1.5 rounded-lg bg-[#0D1017] border border-white/[0.07] text-[11px] font-medium text-slate-300 whitespace-nowrap shrink-0"
              title="Status koneksi live ke server ledger Juragan FX"
            >
              <span
                aria-hidden="true"
                className={`w-2 h-2 rounded-full ${
                  engineOnline === false
                    ? 'bg-amber-400'
                    : 'bg-emerald-400 animate-pulse jfx-live-dot'
                }`}
              />
              <span>
                {engineOnline === false ? 'Rebate Engine Standby' : 'Rebate Engine Active'}
              </span>
            </div>

            <button
              type="button"
              onClick={onLaunchWebApp}
              className="min-h-[40px] px-4 py-2 rounded-lg bg-[#E5B95C] text-[#07080B] text-xs font-bold hover:bg-[#F3D283] transition-colors whitespace-nowrap shrink-0 shadow-[0_0_20px_-6px_rgba(229,185,92,0.55)]"
            >
              Buka Mini App
            </button>
          </div>
        </div>
      </header>

      {/* Hero Section: Obsidian Black, Gold Ambient Spotlight & Micro-Grid */}
      <section className="relative overflow-hidden bg-[#07080B] pt-10 pb-14 sm:pt-16 sm:pb-20">
        {/* Micro-grid overlay */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-0 jfx-obsidian-grid opacity-80"
          style={{
            maskImage: 'radial-gradient(ellipse 85% 70% at 50% 20%, black 35%, transparent 100%)',
            WebkitMaskImage:
              'radial-gradient(ellipse 85% 70% at 50% 20%, black 35%, transparent 100%)',
          }}
        />

        {/* Ambient Radial Gold Spotlight behind headline */}
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-24 left-[-10%] w-[720px] h-[520px] rounded-full blur-3xl opacity-75"
          style={{
            background:
              'radial-gradient(ellipse at center, rgba(229, 185, 92, 0.14) 0%, rgba(229, 185, 92, 0.03) 48%, transparent 72%)',
          }}
        />

        <div className="relative max-w-6xl mx-auto px-4 sm:px-6">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-10 lg:gap-12 items-center">
            {/* Editorial Copy & CTAs */}
            <div className="lg:col-span-6 space-y-6">
              <div className="space-y-4">
                <p className="text-xs font-medium tracking-wide text-[#E5B95C]">
                  Exness · HFM Official Partner Desk
                </p>

                <h1
                  className="font-bold tracking-tight text-[#F8FAFC]"
                  style={{
                    fontSize: 'clamp(2.25rem, 4.3vw, 3.65rem)',
                    lineHeight: 1.07,
                    textWrap: 'balance',
                  }}
                >
                  Standar Baru{' '}
                  <span className="jfx-text-champagne">Cashback Forex</span> &{' '}
                  Ekosistem VIP.
                </h1>

                <p className="text-sm sm:text-[15px] leading-relaxed text-slate-300 max-w-xl">
                  Hubungkan akun trading Exness atau HFM Anda ke jaringan mitra Juragan FX. Nikmati pencatatan rebate berbasis ledger audit, sinyal kuantitatif tervalidasi, serta pencairan cepat ke bank lokal Indonesia, e-wallet, dan USDT.
                </p>
              </div>

              {/* 2 Parallel CTAs */}
              <div className="flex flex-col sm:flex-row sm:items-center gap-3 pt-1">
                <button
                  type="button"
                  onClick={onLaunchWebApp}
                  className="jfx-shimmer min-h-[48px] inline-flex items-center justify-center gap-2.5 px-6 py-3 rounded-xl bg-[#E5B95C] text-[#07080B] text-sm font-bold hover:bg-[#F3D283] transition-colors whitespace-nowrap shadow-[0_12px_30px_-10px_rgba(229,185,92,0.5)]"
                >
                  <span>Masuk ke Juragan FX</span>
                  <ArrowRight className="w-4 h-4" />
                </button>

                <button
                  type="button"
                  onClick={scrollToSimulator}
                  className="min-h-[48px] inline-flex items-center justify-center gap-2 px-5 py-3 rounded-xl bg-transparent border border-white/[0.16] text-sm font-semibold text-[#F8FAFC] hover:border-[#E5B95C]/60 hover:bg-white/[0.03] transition-colors whitespace-nowrap"
                >
                  <span>Hitung Estimasi Rebate</span>
                </button>
              </div>

              {data?.telegramMiniAppUrl && (
                <div className="pt-0.5">
                  <a
                    href={data.telegramMiniAppUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-400 hover:text-[#E5B95C] transition-colors"
                  >
                    <span>Atau luncurkan langsung melalui Telegram Mini App</span>
                    <ArrowRight className="w-3.5 h-3.5" />
                  </a>
                </div>
              )}

              {/* Count-Up Proof Metrics Strip */}
              <div className="pt-6 border-t border-white/[0.07] grid grid-cols-3 gap-4 sm:gap-6">
                <div>
                  <div className="text-[11px] text-slate-400">Maksimal Rebate</div>
                  <div className="text-lg sm:text-xl font-bold text-[#F9ECC4] mt-1">
                    <CountUpNumber target={50} suffix="%" />
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Hingga 50% · ~$2.50/lot</div>
                </div>

                <div>
                  <div className="text-[11px] text-slate-400">Kecepatan Review</div>
                  <div className="text-lg sm:text-xl font-bold text-[#F8FAFC] mt-1">
                    <CountUpNumber target={15} prefix="< " suffix=" Min" />
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">Payout Prioritas</div>
                </div>

                <div>
                  <div className="text-[11px] text-slate-400">
                    {totalLedgerCashback > 0 ? 'Cashback Ledger' : 'Kanal Pencairan'}
                  </div>
                  <div className="text-lg sm:text-xl font-bold text-emerald-400 mt-1">
                    {totalLedgerCashback > 0 ? (
                      <CountUpNumber target={totalLedgerCashback} prefix="$" decimals={2} />
                    ) : (
                      <CountUpNumber target={paymentChannels} suffix="+" />
                    )}
                  </div>
                  <div className="text-[11px] text-slate-500 mt-0.5">
                    {totalLedgerCashback > 0 ? 'Terkonfirmasi' : 'Bank IDR · USDT'}
                  </div>
                </div>
              </div>
            </div>

            {/* Interactive 3D-Tilt Layered Live Ledger & Diamond VIP Card Preview */}
            <div className="lg:col-span-6">
              <HeroLedgerPreview
                usdIdrRate={usdIdrRate}
                tickerQuotes={tickerQuotes}
                onLaunchWebApp={onLaunchWebApp}
              />
            </div>
          </div>
        </div>
      </section>

      {/* Section 2: Interactive Instant Cashback Simulator */}
      <RebateSimulatorSection
        brokers={data?.brokers || []}
        usdIdrRate={usdIdrRate}
        onLaunchWebApp={onLaunchWebApp}
      />

      {/* Section 2.5: Live Real-Time XAU/USD Candlestick Chart */}
      <XauRealtimeChartSection onLaunchWebApp={onLaunchWebApp} />

      {/* Section 3: Broker Partner Bento Grid */}
      <BrokerBentoSection
        brokers={data?.brokers || []}
        onLaunchWebApp={onLaunchWebApp}
      />

      {/* Section 4: Asymmetric Bento Architecture & 5-Tier VIP Showcase */}
      <section
        id="cashback"
        className="border-t border-white/[0.07] bg-[#0D1017] py-14 sm:py-20"
      >
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
          <div className="max-w-2xl space-y-2">
            <span className="text-xs font-medium text-[#E5B95C]">
              Keamanan & Keunggulan Institusi
            </span>
            <h2
              className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]"
              style={{ textWrap: 'balance' }}
            >
              Arsitektur Ledger, Risk Tools & Keanggotaan VIP
            </h2>
            <p className="text-xs sm:text-sm text-slate-400">
              Dirancang dengan kontrol integritas keuangan double-entry agar saldo rebate dan riwayat verifikasi selalu transparan.
            </p>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-12 gap-5">
            {/* Bento 1: Double-Entry Ledger */}
            <div className="jfx-reveal md:col-span-7 rounded-2xl bg-[#131722] border border-white/[0.07] p-6 space-y-4">
              <div className="flex items-center justify-between gap-4">
                <Wallet className="w-5 h-5 text-[#E5B95C]" />
                <span className="font-mono-num text-[11px] text-slate-400">
                  Idempotency · Audit Trail
                </span>
              </div>
              <h3 className="text-base sm:text-lg font-semibold text-[#F8FAFC]">
                01. Double-Entry Ledger & Pencairan Multi-Kanal
              </h3>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                Cashback hanya dikreditkan dari laporan komisi broker yang terkonfirmasi, dengan proteksi idempotensi anti-duplikasi dan penarikan fleksibel ke rekening lokal maupun aset kripto.
              </p>
              <div className="pt-2 border-t border-white/[0.07] flex flex-wrap items-center gap-x-3 gap-y-1 text-[11px] text-slate-300 font-mono-num">
                <span>BCA</span>
                <span className="text-slate-600">·</span>
                <span>BRI</span>
                <span className="text-slate-600">·</span>
                <span>Mandiri</span>
                <span className="text-slate-600">·</span>
                <span>DANA / OVO / GoPay</span>
                <span className="text-slate-600">·</span>
                <span>PayPal</span>
                <span className="text-slate-600">·</span>
                <span className="text-[#E5B95C]">USDT TRC20/BEP20</span>
              </div>
            </div>

            {/* Bento 2: Zero-Password Verification */}
            <div
              className="jfx-reveal md:col-span-5 rounded-2xl bg-[#131722] border border-white/[0.07] p-6 space-y-4"
              style={{ transitionDelay: '80ms' }}
            >
              <div className="flex items-center justify-between gap-4">
                <Lock className="w-5 h-5 text-[#E5B95C]" />
                <span className="text-[11px] text-slate-400">Non-Custodial</span>
              </div>
              <h3 className="text-base sm:text-lg font-semibold text-[#F8FAFC]">
                02. Verifikasi Akun Tanpa Kata Sandi
              </h3>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                Kami hanya memverifikasi nomor akun MT4/MT5 melalui jaringan partner resmi Exness dan HFM—tidak pernah meminta kata sandi trading maupun investor, dan tidak pernah menyimpan dana deposit trading Anda.
              </p>
            </div>

            {/* Bento 3: Quantitative Intelligence & Smart Journal */}
            <div
              className="jfx-reveal md:col-span-5 rounded-2xl bg-[#131722] border border-white/[0.07] p-6 space-y-4"
              style={{ transitionDelay: '140ms' }}
            >
              <div className="flex items-center justify-between gap-4">
                <BarChart3 className="w-5 h-5 text-[#E5B95C]" />
                <span className="text-[11px] text-slate-400">Gold – Diamond VIP</span>
              </div>
              <h3 className="text-base sm:text-lg font-semibold text-[#F8FAFC]">
                03. Sinyal Kuantitatif & Smart Journal
              </h3>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                Akses market scanner multi-timeframe, pemantauan siklus sinyal MFE/MAE, kalkulator ukuran lot presisi, serta jurnal trading otomatis dari laporan MT4/MT5.
              </p>
            </div>

            {/* Bento 4: 5-Tier VIP Membership */}
            <div
              className="jfx-reveal md:col-span-7 rounded-2xl bg-[#131722] border border-white/[0.07] p-6 space-y-4"
              style={{ transitionDelay: '200ms' }}
            >
              <div className="flex items-center justify-between gap-4">
                <Crown className="w-5 h-5 text-[#E5B95C]" />
                <span className="text-[11px] text-slate-400">Gratis untuk Member Eligible</span>
              </div>
              <h3 className="text-base sm:text-lg font-semibold text-[#F8FAFC]">
                04. 5 Tingkat Keanggotaan VIP & JFX Points
              </h3>
              <p className="text-xs sm:text-sm text-slate-400 leading-relaxed">
                Kenaikan tier otomatis berdasarkan verifikasi broker tanpa biaya langganan wajib, dilengkapi streak check-in harian dan penukaran voucher utilitas.
              </p>
              <div className="pt-2 border-t border-white/[0.07] grid grid-cols-2 sm:grid-cols-5 gap-2.5">
                {VIP_TIER_PREVIEW.map((tier) => (
                  <div
                    key={tier.key}
                    className="rounded-xl bg-[#07080B] border border-white/[0.07] p-2.5 space-y-1"
                  >
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[#F8FAFC]">
                      <span
                        aria-hidden="true"
                        className="w-2 h-2 rounded-full shrink-0"
                        style={{ backgroundColor: tier.dot }}
                      />
                      <span className="truncate">{tier.label}</span>
                    </div>
                    <div className="text-[10px] text-slate-400 truncate">{tier.note}</div>
                  </div>
                ))}
              </div>
            </div>
          </div>
        </div>
      </section>

      {/* Section 5: Academy Preview */}
      {data && data.articles.length > 0 && (
        <section id="academy" className="bg-[#07080B] border-t border-white/[0.07] py-14 sm:py-20">
          <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-8">
            <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
              <div className="space-y-1.5">
                <span className="text-xs font-medium text-[#E5B95C]">
                  Edukasi & Manajemen Risiko
                </span>
                <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]">
                  Juragan FX Trading Academy
                </h2>
                <p className="text-xs sm:text-sm text-slate-400">
                  Materi edukasi terstruktur untuk disiplin ukuran lot, psikologi eksekusi, dan pemahaman instrumen.
                </p>
              </div>
              <button
                type="button"
                onClick={onLaunchWebApp}
                className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E5B95C] hover:text-[#F9ECC4] transition-colors whitespace-nowrap shrink-0"
              >
                <span>Baca Semua Materi</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-5">
              {data.articles.map((art, i) => (
                <article
                  key={art.id}
                  onClick={onLaunchWebApp}
                  style={{ transitionDelay: `${i * 70}ms` }}
                  className="jfx-reveal cursor-pointer rounded-2xl bg-[#0D1017] border border-white/[0.07] overflow-hidden hover:border-[#E5B95C]/40 transition-colors flex flex-col"
                >
                  <div className="aspect-[16/10] bg-[#131722] overflow-hidden border-b border-white/[0.06]">
                    {art.coverImageUrl ? (
                      <img
                        src={art.coverImageUrl}
                        alt={art.titleId}
                        referrerPolicy="no-referrer"
                        className="w-full h-full object-cover"
                      />
                    ) : (
                      <div className="w-full h-full flex flex-col items-center justify-center gap-2 bg-gradient-to-br from-[#131722] to-[#07080B] text-xs text-slate-400">
                        <Activity className="w-5 h-5 text-[#E5B95C]/70" />
                        <span>Juragan FX Academy</span>
                      </div>
                    )}
                  </div>
                  <div className="p-5 space-y-2 flex-1 flex flex-col justify-between">
                    <div className="space-y-2">
                      <div className="text-[11px] font-mono-num text-slate-400">
                        Academy · {art.readMinutes} menit baca
                      </div>
                      <h3 className="text-sm sm:text-base font-semibold text-[#F8FAFC] leading-snug">
                        {art.titleId}
                      </h3>
                      <p className="text-xs text-slate-400 line-clamp-2 leading-relaxed">
                        {art.summaryId}
                      </p>
                    </div>
                  </div>
                </article>
              ))}
            </div>
          </div>
        </section>
      )}

      {/* Section 6: FAQ */}
      <section
        id="faq"
        className="border-t border-white/[0.07] bg-[#0D1017] py-14 sm:py-20"
      >
        <div className="max-w-4xl mx-auto px-4 sm:px-6 space-y-6">
          <div className="space-y-1.5">
            <span className="text-xs font-medium text-[#E5B95C]">Kejelasan Operasional</span>
            <h2 className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]">
              Pertanyaan Umum
            </h2>
          </div>

          <div className="divide-y divide-white/[0.07] border border-white/[0.07] rounded-2xl bg-[#131722]">
            {FAQS.map((item, idx) => (
              <div key={item.q} className="p-5">
                <button
                  type="button"
                  onClick={() => setOpenFaq(openFaq === idx ? null : idx)}
                  className="w-full flex items-center justify-between text-left gap-4 min-h-[32px]"
                >
                  <span className="text-sm font-semibold text-[#F8FAFC]">{item.q}</span>
                  <ChevronDown
                    className={`w-4 h-4 text-slate-400 shrink-0 transition-transform duration-200 ${
                      openFaq === idx ? 'rotate-180 text-[#E5B95C]' : ''
                    }`}
                  />
                </button>
                {openFaq === idx && (
                  <p className="mt-3 text-xs sm:text-sm leading-relaxed text-slate-400">
                    {item.a}
                  </p>
                )}
              </div>
            ))}
          </div>
        </div>
      </section>

      {/* Quiet Legal Footer */}
      <footer className="border-t border-white/[0.07] bg-[#07080B] py-10">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
          <div className="rounded-xl bg-[#0D1017] border border-white/[0.07] p-4 sm:p-5 text-xs text-slate-400 leading-relaxed flex items-start gap-3">
            <ShieldCheck className="w-4 h-4 text-[#E5B95C] shrink-0 mt-0.5" />
            <div>
              <strong className="text-[#F8FAFC]">Pengungkapan Risiko & Kepatuhan:</strong>{' '}
              Perdagangan Forex dan CFD dengan margin memiliki tingkat risiko tinggi dan mungkin tidak sesuai untuk semua investor. Juragan FX bertindak semata-mata sebagai platform mitra resmi independen, bukan broker eksekusi, tidak menerima deposit dana trading, dan tidak menjanjikan keuntungan atau akurasi sinyal. Pastikan layanan broker tersedia secara legal di yurisdiksi Anda sebelum mendaftar.
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4 text-xs text-slate-400">
            <div className="flex items-center gap-2.5">
              <JfxLogo size={24} />
              <span>© {new Date().getFullYear()} Juragan FX — Trade Smart. Earn More.</span>
            </div>
            <div className="flex flex-wrap items-center gap-5">
              <button
                type="button"
                onClick={() => setLegalModal('risk')}
                className="hover:text-[#F8FAFC] transition-colors"
              >
                Risk Disclosure
              </button>
              <button
                type="button"
                onClick={() => setLegalModal('privacy')}
                className="hover:text-[#F8FAFC] transition-colors"
              >
                Privacy Policy
              </button>
              <button
                type="button"
                onClick={() => setLegalModal('terms')}
                className="hover:text-[#F8FAFC] transition-colors"
              >
                Terms & Conditions
              </button>
              <button
                type="button"
                onClick={onOpenAdmin}
                className="text-[#E5B95C] hover:underline font-medium"
              >
                Admin Portal
              </button>
            </div>
          </div>
        </div>
      </footer>

      {legalModal && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <div className="w-full max-w-lg rounded-2xl bg-[#131722] border border-white/[0.12] p-6 space-y-4">
            <h3 className="text-lg font-bold text-[#F8FAFC]">
              {legalModal === 'risk'
                ? 'Risk Disclosure'
                : legalModal === 'privacy'
                ? 'Privacy Policy'
                : 'Terms & Conditions'}
            </h3>
            <p className="text-xs sm:text-sm leading-relaxed text-slate-300">
              {legalModal === 'risk' &&
                'Leveraged trading in Foreign Exchange and CFDs carries a high level of risk and may result in the loss of your entire trading capital. Juragan FX does not provide investment advice, execute orders, or hold trading deposits. Past analysis or hypothetical calculator scenarios do not guarantee future performance.'}
              {legalModal === 'privacy' &&
                'Juragan FX stores your Telegram ID, profile metadata, linked trading account numbers, and payout details strictly for partner rebate verification, financial ledger accounting, and withdrawal compliance. We never request or store MT4/MT5 trading passwords.'}
              {legalModal === 'terms' &&
                'Cashback rebates are calculated exclusively from verified partner commissions received from partner brokers on eligible verified accounts. Self-referral, multi-account abuse, or wash trading will void eligibility. Withdrawals are subject to AML/compliance review.'}
            </p>
            <button
              type="button"
              onClick={() => setLegalModal(null)}
              className="w-full min-h-[44px] py-2.5 rounded-xl bg-[#E5B95C] text-[#07080B] text-xs font-bold hover:bg-[#F3D283] transition-colors"
            >
              Tutup
            </button>
          </div>
        </div>
      )}
      <PublicAiChatbot />
    </div>
  );
}
