import React, { useEffect, useRef, useState } from 'react';
import { ArrowUpRight, CheckCircle2, ShieldCheck } from 'lucide-react';
import { JfxLogo } from '../BrandAssets.tsx';
import { Lang } from '../../lib/i18n.ts';
import {
  DEFAULT_VIP_TIER_REBATE_RULES,
  VipTierKey,
  VipTierRebateRule,
} from '../../lib/rebateCatalog.ts';

export interface PublicTickerQuote {
  symbol: string;
  name: string;
  price: string | null;
  changePct24h: string | null;
  status: 'delayed' | 'live' | 'unavailable';
  source: string;
}

interface SimulatedLedgerItem {
  id: string;
  symbol: string;
  broker: string;
  lots: string;
  cashbackUsd: number;
  channelId: string;
  channelEn: string;
}

const SIMULATED_LEDGER_FLOW: SimulatedLedgerItem[] = [
  {
    id: 'sim-1',
    symbol: 'XAU/USD',
    broker: 'Exness Raw Spread',
    lots: '1.00 Lot',
    cashbackUsd: 1.2,
    channelId: 'Platinum 80% · IDR Instan',
    channelEn: 'Platinum 80% · Instant IDR',
  },
  {
    id: 'sim-2',
    symbol: 'XAU/USD',
    broker: 'HFM Premium',
    lots: '0.50 Lot',
    cashbackUsd: 1.75,
    channelId: 'Gold 70% · USDT TRC20',
    channelEn: 'Gold 70% · USDT TRC20',
  },
  {
    id: 'sim-3',
    symbol: 'EUR/USD',
    broker: 'HFM Pro (EURUSDR)',
    lots: '2.00 Lot',
    cashbackUsd: 0.6,
    channelId: 'Silver 60% · Bank BCA',
    channelEn: 'Silver 60% · BCA Transfer',
  },
];

const TIER_CARD_STYLES: Record<
  VipTierKey,
  { cardClass: string; activeBtn: string; label: string }
> = {
  bronze: {
    cardClass: 'jfx-vip-bronze',
    activeBtn: 'bg-amber-700/30 text-amber-200 border border-amber-500/45',
    label: 'Bronze',
  },
  silver: {
    cardClass: 'jfx-vip-silver',
    activeBtn: 'bg-slate-400/20 text-slate-100 border border-slate-300/45',
    label: 'Silver',
  },
  gold: {
    cardClass: 'jfx-vip-gold',
    activeBtn: 'bg-[#E5B95C]/25 text-[#F9ECC4] border border-[#E5B95C]/50',
    label: 'Gold',
  },
  platinum: {
    cardClass: 'jfx-vip-platinum',
    activeBtn: 'bg-[#F9ECC4]/20 text-[#F9ECC4] border border-[#E5B95C]/65',
    label: 'Platinum',
  },
  diamond: {
    cardClass: 'jfx-vip-diamond',
    activeBtn: 'bg-sky-400/20 text-sky-200 border border-sky-400/60',
    label: 'Diamond',
  },
};

export function HeroLedgerPreview({
  usdIdrRate,
  tickerQuotes,
  vipTiers,
  onLaunchWebApp,
  lang = 'id',
}: {
  usdIdrRate: number;
  tickerQuotes: PublicTickerQuote[];
  vipTiers?: VipTierRebateRule[];
  onLaunchWebApp: () => void;
  lang?: Lang;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const [tilt, setTilt] = useState({ rx: 0, ry: 0 });
  const [activeLedgerIdx, setActiveLedgerIdx] = useState(0);
  const [previewTier, setPreviewTier] = useState<VipTierKey>('platinum');

  const resolvedTiers =
    vipTiers && vipTiers.length > 0 ? vipTiers : DEFAULT_VIP_TIER_REBATE_RULES;
  const currentRule =
    resolvedTiers.find((t) => t.tier === previewTier) ||
    DEFAULT_VIP_TIER_REBATE_RULES[3];
  const cardMeta = TIER_CARD_STYLES[previewTier];

  useEffect(() => {
    const id = window.setInterval(() => {
      setActiveLedgerIdx((prev) => (prev + 1) % SIMULATED_LEDGER_FLOW.length);
    }, 3200);
    return () => window.clearInterval(id);
  }, []);

  const handleMouseMove = (e: React.MouseEvent<HTMLDivElement>) => {
    if (window.matchMedia('(prefers-reduced-motion: reduce)').matches) return;
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const px = (e.clientX - rect.left) / rect.width - 0.5;
    const py = (e.clientY - rect.top) / rect.height - 0.5;
    setTilt({
      rx: Number((-py * 6).toFixed(2)),
      ry: Number((px * 7).toFixed(2)),
    });
  };

  const resetTilt = () => setTilt({ rx: 0, ry: 0 });

  const formatIdr = (usd: number) =>
    `Rp ${Math.round(usd * usdIdrRate).toLocaleString('id-ID')}`;

  return (
    <div
      ref={containerRef}
      onMouseMove={handleMouseMove}
      onMouseLeave={resetTilt}
      className="relative w-full select-none"
      style={{ perspective: '1200px' }}
    >
      {/* Subtle warm radial glow behind layered console */}
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -inset-4 rounded-3xl opacity-70 blur-2xl"
        style={{
          background:
            'radial-gradient(circle at 65% 22%, rgba(229, 185, 92, 0.18), transparent 52%), radial-gradient(circle at 30% 80%, rgba(229, 185, 92, 0.08), transparent 55%)',
        }}
      />

      <div
        className="relative space-y-3.5 transition-transform duration-200 ease-out will-change-transform"
        style={{
          transform: `rotateX(${tilt.rx}deg) rotateY(${tilt.ry}deg)`,
          transformStyle: 'preserve-3d',
        }}
      >
        {/* Foreground Layer: Metallic VIP Member Card Preview */}
        <div
          className={`relative rounded-2xl p-5 sm:p-6 overflow-hidden transition-all duration-300 ${cardMeta.cardClass}`}
          style={{ transform: 'translateZ(20px)' }}
        >
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div className="flex items-center gap-3 min-w-0">
              <JfxLogo size={36} />
              <div className="min-w-0">
                <div className="text-[11px] font-medium tracking-wider uppercase text-slate-300">
                  Juragan FX Private Club
                </div>
                <div className="text-base sm:text-lg font-bold tracking-tight text-white truncate">
                  {currentRule.name} VIP Member
                </div>
              </div>
            </div>

            {/* Interactive 4-Tier Switcher */}
            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-black/40 border border-white/10 shrink-0">
              {(['bronze', 'silver', 'gold', 'platinum'] as VipTierKey[]).map((tKey) => (
                <button
                  key={tKey}
                  type="button"
                  onClick={() => setPreviewTier(tKey)}
                  className={`px-2 py-1 rounded-md text-[11px] font-semibold transition-colors whitespace-nowrap ${
                    previewTier === tKey
                      ? TIER_CARD_STYLES[tKey].activeBtn
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {TIER_CARD_STYLES[tKey].label}
                </button>
              ))}
            </div>
          </div>

          <div className="mt-5 pt-4 border-t border-white/10 grid grid-cols-3 gap-3 text-xs">
            <div>
              <div className="text-slate-400">
                {lang === 'en' ? 'Base Rebate' : 'Rebate Dasar'}
              </div>
              <div className="font-mono-num text-sm sm:text-base font-bold text-[#F9ECC4] mt-0.5">
                {currentRule.baseRebatePct}%
              </div>
            </div>
            <div>
              <div className="text-slate-400">
                {lang === 'en' ? 'Max w/ Booster' : 'Maks. + Booster'}
              </div>
              <div className="font-mono-num text-sm sm:text-base font-bold text-emerald-300 mt-0.5">
                {currentRule.maxWithBoosterPct}%
              </div>
            </div>
            <div>
              <div className="text-slate-400">
                {lang === 'en' ? 'Brokers · Payout' : 'Broker · Payout'}
              </div>
              <div className="text-sm sm:text-base font-semibold text-white mt-0.5 truncate">
                Exness · HFM
              </div>
            </div>
          </div>

          <div className="mt-4 flex items-center justify-between text-[11px] text-slate-300">
            <span className="inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-[#E5B95C]" />
              <span>
                {lang === 'en'
                  ? '4-Tier Safe Cap · Free, No Subscription'
                  : '4-Tier Batas Aman · Gratis Tanpa Langganan'}
              </span>
            </span>
            <span className="font-mono-num text-slate-400">JFX-VIP-{previewTier.slice(0, 3).toUpperCase()}</span>
          </div>
        </div>

        {/* Underlying Layer: Verified Ledger Stream Simulation + Reference Quotes */}
        <div className="rounded-2xl bg-[#0D1017]/95 backdrop-blur-xl border border-white/[0.08] p-4 sm:p-5 space-y-3.5 shadow-[0_24px_48px_-16px_rgba(0,0,0,0.85)]">
          <div className="flex items-center justify-between gap-3">
            <div>
              <h3 className="text-xs font-semibold text-[#F8FAFC]">
                {lang === 'en' ? 'Cashback Ledger Stream Preview' : 'Simulasi Stream Ledger Cashback'}
              </h3>
              <p className="text-[11px] text-slate-400 mt-0.5">
                {lang === 'en'
                  ? 'Sample lot rebate flow credited into your audited wallet'
                  : 'Contoh alur komisi lot masuk ke saldo dompet teraudit'}
              </p>
            </div>
            <button
              type="button"
              onClick={onLaunchWebApp}
              className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#E5B95C] hover:text-[#F9ECC4] transition-colors whitespace-nowrap shrink-0"
            >
              <span>{lang === 'en' ? 'Open Ledger' : 'Buka Ledger'}</span>
              <ArrowUpRight className="w-3.5 h-3.5" />
            </button>
          </div>

          <div className="divide-y divide-white/[0.06] rounded-xl bg-[#131722] border border-white/[0.07]">
            {SIMULATED_LEDGER_FLOW.map((row, idx) => {
              const isHighlighted = idx === activeLedgerIdx;
              return (
                <div
                  key={row.id}
                  className={`px-3.5 py-2.5 flex items-center justify-between gap-3 transition-colors duration-300 ${
                    isHighlighted ? 'bg-[#E5B95C]/[0.07]' : ''
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-2 text-xs font-semibold text-[#F8FAFC]">
                      <span className="font-mono-num">{row.symbol}</span>
                      <span className="text-slate-500">·</span>
                      <span className="font-mono-num text-[#E5B95C]">{row.lots}</span>
                    </div>
                    <div className="text-[11px] text-slate-400 truncate mt-0.5">
                      {row.broker} · {lang === 'en' ? row.channelEn : row.channelId}
                    </div>
                  </div>
                  <div className="text-right shrink-0">
                    <div className="font-mono-num text-xs font-bold text-emerald-400">
                      +${row.cashbackUsd.toFixed(2)}
                    </div>
                    <div className="font-mono-num text-[11px] text-slate-400 mt-0.5 inline-flex items-center gap-1 justify-end">
                      <CheckCircle2 className="w-3 h-3 text-emerald-400" />
                      <span>{formatIdr(row.cashbackUsd)}</span>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>

          {/* Mini Market & FX Reference Strip (Real API data only) */}
          <div className="pt-1 flex flex-wrap items-center justify-between gap-x-4 gap-y-2 text-[11px] border-t border-white/[0.06]">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
              <div className="flex items-center gap-1.5">
                <span className="text-slate-400">USD/IDR</span>
                <span className="font-mono-num font-semibold text-[#F8FAFC]">
                  Rp {Math.round(usdIdrRate).toLocaleString('id-ID')}
                </span>
              </div>
              {tickerQuotes
                .filter((q) => q.price !== null)
                .slice(0, 3)
                .map((q) => (
                  <div key={q.symbol} className="flex items-center gap-1.5">
                    <span className="text-slate-400">{q.symbol}</span>
                    <span className="font-mono-num font-semibold text-[#F8FAFC]">{q.price}</span>
                    {q.changePct24h && (
                      <span
                        className={`font-mono-num ${
                          Number(q.changePct24h) >= 0 ? 'text-emerald-400' : 'text-rose-400'
                        }`}
                      >
                        {Number(q.changePct24h) >= 0 ? '+' : ''}
                        {q.changePct24h}%
                      </span>
                    )}
                  </div>
                ))}
            </div>
            <span className="text-[10px] text-slate-500 whitespace-nowrap">
              {lang === 'en' ? 'Preview Simulation · Live Feed' : 'Simulasi Pratinjau · Referensi Live'}
            </span>
          </div>
        </div>
      </div>
    </div>
  );
}
