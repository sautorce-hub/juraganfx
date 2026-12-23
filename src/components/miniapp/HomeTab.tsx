import React, { useEffect, useState } from 'react';
import {
  ArrowDownToLine,
  Award,
  Bell,
  BookOpen,
  Bot,
  Calculator,
  Calendar,
  CandlestickChart,
  CheckCircle2,
  ChevronRight,
  Circle,
  Coins,
  CreditCard,
  Crown,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  Flame,
  Gem,
  Gift,
  History,
  LifeBuoy,
  Lock,
  MessageSquare,
  Radar,
  ShieldAlert,
  Sparkles,
  TrendingDown,
  TrendingUp,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import type { FeatureGateKey } from '../../lib/featureGates.ts';
import { DICTIONARY, DisplayCurrency, formatMoney, Lang } from '../../lib/i18n.ts';
import { getVipTierRebateRule } from '../../lib/rebateCatalog.ts';
import { apiRequest } from '../../lib/api.ts';
import { hapticTap } from '../../lib/telegram.ts';
import { BrokerLogo } from '../BrandAssets.tsx';
import { getIbStatusBadge } from './IbOnboardingView.tsx';
import { FeatureLockBadge } from './MembershipGateUi.tsx';
import { DashboardPayload, FeatureGateStatusDto, MiniAppView } from './types.ts';
import { getVipBadgeStyle, getVipCardClass } from './VipClubView.tsx';
import { AnimatedMoney } from '../AnimatedNumber.tsx';
import { TickerTape } from '../TickerTape.tsx';
import { MarketBriefingCard } from './MarketBriefingCard.tsx';
import { TierProgressRing } from './TierProgressRing.tsx';

export const VIEW_GATE_MAP: Partial<Record<MiniAppView, FeatureGateKey>> = {
  vip: 'vip_club',
  signals: 'signals_vip',
  scanner: 'market_scanner',
  ai_outlook: 'ai_outlook',
  journal: 'trading_journal',
  risk_guardian: 'risk_guardian',
  community: 'vip_community',
  vip_chat: 'vip_chat',
  rewards: 'rewards_loyalty',
  badges: 'rewards_loyalty',
  referral: 'referral',
  cashback: 'cashback',
  wallet: 'withdrawals',
  market: 'news_analyzer',
  calendar: 'news_analyzer',
  leaderboard: 'cashback',
  calculators: 'signals_basic',
  academy: 'vip_community',
  exclusive_indicators: 'exclusive_indicators',
  concierge: 'priority_concierge',
  // Menu IB: dashboard/klien/komisi terkunci untuk non-VIP (gerbang yang ada).
  ib_dashboard: 'vip_club',
  ib_clients: 'referral',
  ib_commission: 'cashback',
  robot: 'robot_trading', // gerbang Gold dari irisan backend Robot Trading
};

export function HomeTab({
  data,
  lang,
  currency,
  usdToIdrRate,
  hideBalances,
  onToggleHide,
  onNavigate,
  onOpenUpgradeModal,
}: {
  data: DashboardPayload;
  lang: Lang;
  currency: DisplayCurrency;
  usdToIdrRate: number | null;
  hideBalances: boolean;
  onToggleHide: () => void;
  onNavigate: (view: MiniAppView) => void;
  onOpenUpgradeModal?: (gate: FeatureGateStatusDto) => void;
}) {
  const t = DICTIONARY[lang];
  const { user, wallet, stats, vip, rewardPoints, featureAccess } = data;
  const ibVerified = featureAccess ? featureAccess.ibVerified : user.ibVerified !== false;
  const isVipSuperAdmin = Boolean(featureAccess?.isVipSuperAdmin || user.isVipSuperAdmin);
  const signalGateAllowed = Boolean(isVipSuperAdmin || featureAccess?.gates?.signals_vip?.allowed);
  const hasMembershipAccess = Boolean(
    featureAccess?.hasActiveMembership || (featureAccess?.currentRank ?? 0) > 0 || isVipSuperAdmin
  );
  const hasBrokerAccess = ibVerified || isVipSuperAdmin;
  const brokerConnected = Boolean(featureAccess?.brokerConnected ?? ibVerified);
  const membershipStatus = featureAccess?.membershipStatus || (hasMembershipAccess ? 'active' : 'inactive');
  const ibStatus = featureAccess?.ibStatus || user.ibStatus || (ibVerified ? 'verified' : 'unverified');
  const ibBadge = getIbStatusBadge(ibStatus, lang);
  const currentTier = hasMembershipAccess ? vip?.currentTier : null;
  const claimableCount = hasMembershipAccess ? rewardPoints?.claimableCount || 0 : 0;
  const activeRebatePct = currentTier
    ? getVipTierRebateRule(data.rebateConfig, currentTier.tier).baseRebatePct
    : 0;

  const [tickerQuotes, setTickerQuotes] = useState<
    Array<{ symbol: string; name: string; price: string | null; changePct24h: string | null }>
  >([]);
  useEffect(() => {
    let cancelled = false;
    const loadTicker = async () => {
      try {
        const res = await apiRequest<{
          quotes: Array<{ symbol: string; name: string; price: string | null; changePct24h: string | null }>;
        }>('/api/public/ticker', { authMode: 'none' });
        if (!cancelled) setTickerQuotes(res.quotes || []);
      } catch {
        // Ticker is decorative; the proof strip hides itself when quotes are unavailable.
      }
    };
    void loadTicker();
    const tickerTimer = window.setInterval(() => void loadTicker(), 60_000);
    return () => {
      cancelled = true;
      window.clearInterval(tickerTimer);
    };
  }, []);

  const lifetimeNum = Number(wallet.lifetimeCashback || 0);
  const availableNum = Number(wallet.availableBalance || 0);
  const showPotentialTeaser = !hasMembershipAccess && lifetimeNum === 0 && availableNum === 0;
  const bronzeRate = getVipTierRebateRule(data.rebateConfig, 'bronze').baseRebatePct;
  const [lotsPerWeek, setLotsPerWeek] = useState(10);
  const potentialMonthlyUsd = lotsPerWeek * 4.33 * 8 * (bronzeRate / 100);

  const teaser = data.signalTeaser || null;
  const teaserBadge =
    teaser == null
      ? null
      : teaser.status === 'sl_reached'
        ? { label: 'SL', cls: 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#FCA5A5]' }
        : teaser.status === 'tp3_reached'
          ? { label: 'TP3 HIT', cls: 'bg-[#10B981]/20 border-[#10B981]/40 text-[#10B981]' }
          : teaser.status === 'tp2_reached'
            ? { label: 'TP2 HIT', cls: 'bg-[#10B981]/20 border-[#10B981]/40 text-[#34D399]' }
            : teaser.status === 'tp1_reached'
              ? { label: 'TP1 HIT', cls: 'bg-[#10B981]/20 border-[#10B981]/40 text-[#6EE7B7]' }
              : teaser.status === 'break_even'
                ? { label: 'BE', cls: 'bg-orange-500/20 border-orange-400/40 text-orange-300' }
                : { label: 'CLOSED', cls: 'bg-[#8A7B6B]/20 border-[#B8A99A]/40 text-[#EDE4D8]' };
  const teaserPips =
    teaser?.realizedPips == null
      ? null
      : `${teaser.realizedPips > 0 ? '+' : ''}${teaser.realizedPips.toFixed(0)} pips`;
  const orderedQuotes = ['XAU/USD', 'BTC/USD', 'EUR/USD']
    .map((sym) => tickerQuotes.find((q) => q.symbol === sym))
    .filter((q): q is NonNullable<typeof q> => Boolean(q));

  const journeySteps = [
    {
      title: lang === 'id' ? 'Daftar via link IB' : 'Register via the IB link',
      desc:
        lang === 'id'
          ? 'Buat akun Exness lewat link IB resmi Juragan FX.'
          : 'Open an Exness account through the official Juragan FX IB link.',
      done: stats.totalTradingAccounts > 0,
    },
    {
      title: lang === 'id' ? 'Verifikasi akun broker' : 'Verify your broker account',
      desc:
        lang === 'id'
          ? 'Kirim nomor akun MT4/MT5 untuk cek afiliasi IB.'
          : 'Submit your MT4/MT5 account number for an IB affiliation check.',
      done: ibVerified || stats.verifiedTradingAccounts > 0,
    },
    {
      title: lang === 'id' ? 'Membership VIP aktif' : 'VIP membership active',
      desc:
        membershipStatus === 'expired'
          ? lang === 'id'
            ? 'Membership kedaluwarsa — verifikasi ulang akunmu.'
            : 'Membership expired — re-verify your account.'
          : lang === 'id'
            ? 'Otomatis aktif setelah akun terverifikasi di bawah IB.'
            : 'Activates automatically once your account is verified under the IB.',
      done: hasMembershipAccess,
    },
  ];
  const journeyDoneCount = journeySteps.filter((s) => s.done).length;
  const journeyNextIndex = journeySteps.findIndex((s) => !s.done);
  const journeyCtaTarget: MiniAppView =
    membershipStatus === 'expired' || journeyNextIndex <= 1 ? 'onboarding' : 'vip';

  const quickItems: Array<{ id: MiniAppView; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'vip', label: t.vipClub, icon: <Crown className="w-5 h-5 text-[#FFB25E]" /> },
    { id: 'signals', label: t.tradingSignals, icon: <TrendingUp className="w-5 h-5 text-[#F97316]" /> },
    { id: 'scanner', label: t.scanner, icon: <Radar className="w-5 h-5 text-[#FB923C]" /> },
    { id: 'ai_outlook', label: t.aiOutlook, icon: <Bot className="w-5 h-5 text-[#FB923C]" /> },
    { id: 'journal', label: t.journal, icon: <FileSpreadsheet className="w-5 h-5 text-[#10B981]" /> },
    { id: 'risk_guardian', label: t.riskGuardian, icon: <ShieldAlert className="w-5 h-5 text-[#FFB25E]" /> },
    { id: 'community', label: t.community, icon: <Users className="w-5 h-5 text-[#FB923C]" /> },
    { id: 'vip_chat', label: t.vipChat, icon: <MessageSquare className="w-5 h-5 text-[#FFB25E]" /> },
    { id: 'exclusive_indicators', label: t.exclusiveIndicators, icon: <Gem className="w-5 h-5 text-orange-300" /> },
    { id: 'concierge', label: t.priorityConcierge, icon: <Sparkles className="w-5 h-5 text-orange-300" /> },
    { id: 'rewards', label: t.rewardsCenter, icon: <Gift className="w-5 h-5 text-[#F97316]" />, badge: claimableCount },
    { id: 'badges', label: t.badges, icon: <Award className="w-5 h-5 text-[#F97316]" /> },
    { id: 'accounts', label: t.tradingAccounts, icon: <CreditCard className="w-5 h-5 text-[#F97316]" /> },
    { id: 'referral', label: t.navReferral, icon: <Users className="w-5 h-5 text-[#F97316]" /> },
    { id: 'cashback', label: t.cashbackCenter, icon: <Award className="w-5 h-5 text-[#F97316]" /> },
    { id: 'market', label: t.marketOverview, icon: <CandlestickChart className="w-5 h-5 text-[#F97316]" /> },
    { id: 'calendar', label: t.economicCalendar, icon: <Calendar className="w-5 h-5 text-[#F97316]" /> },
    { id: 'calculators', label: t.calculators, icon: <Calculator className="w-5 h-5 text-[#F97316]" /> },
    { id: 'academy', label: t.academy, icon: <BookOpen className="w-5 h-5 text-[#F97316]" /> },
    { id: 'leaderboard', label: t.leaderboard, icon: <Trophy className="w-5 h-5 text-[#F97316]" /> },
    { id: 'support', label: t.support, icon: <LifeBuoy className="w-5 h-5 text-[#F97316]" /> },
    { id: 'terms', label: t.terms, icon: <FileText className="w-5 h-5 text-[#F97316]" /> },
  ];

  const handleQuickItemClick = (id: MiniAppView) => {
    hapticTap();
    const gateKey = VIEW_GATE_MAP[id];
    if (gateKey && featureAccess?.gates?.[gateKey]) {
      const gate = featureAccess.gates[gateKey];
      const allowWalletEarned = id === 'wallet' && featureAccess.hasEarnedBalance;
      if (!gate.allowed && !allowWalletEarned) {
        if (onOpenUpgradeModal) {
          onOpenUpgradeModal(gate);
        } else {
          onNavigate(gate.reason === 'ib_unverified' ? 'onboarding' : 'vip');
        }
        return;
      }
    }
    onNavigate(id);
  };

  return (
    <div className="space-y-5">
      {/* Beta notice: the platform is still in trial phase */}
      <div className="rounded-xl bg-[#F97316]/10 border border-[#F97316]/40 px-3.5 py-2.5 text-xs leading-relaxed text-[#FFB25E]">
        <span className="font-extrabold tracking-widest">BETA</span>
        <span className="text-[#E7E5E4]"> — </span>
        {lang === 'id'
          ? 'Aplikasi ini masih tahap uji coba. Fitur bisa berubah dan mungkin ada bug; laporkan kendala apa pun ke support.'
          : 'This app is still in beta testing. Features may change and bugs may occur; please report any issue to support.'}
      </div>
      {/* Greeting Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {user.photoUrl ? (
            <img
              src={user.photoUrl}
              alt={user.firstName}
              referrerPolicy="no-referrer"
              className="w-11 h-11 rounded-full object-cover border border-[#F97316]/60 shrink-0 shadow-md"
            />
          ) : (
            <div className="w-11 h-11 rounded-full bg-[#171310] border border-[#F97316]/60 flex items-center justify-center text-sm font-bold text-[#F97316] shrink-0">
              {user.firstName.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs text-[#B8A99A]">{t.welcome}</div>
            <div className="text-base font-bold text-[#FFF8F0] truncate flex items-center gap-1.5 flex-wrap">
              <span className="truncate">
                {user.firstName} {user.lastName || ''}
              </span>
              {hasMembershipAccess ? (
                <button
                  onClick={() => onNavigate('vip')}
                  className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${getVipBadgeStyle(
                    currentTier?.tier || (isVipSuperAdmin ? 'diamond' : undefined)
                  )}`}
                >
                  {isVipSuperAdmin ? 'SUPER ADMIN · DIAMOND' : `${user.membershipTier} · Aktif`}
                </button>
              ) : (
                <button
                  onClick={() => onNavigate('vip')}
                  className="px-2 py-0.5 rounded-full text-[10px] font-bold border bg-[#14110E] border-[#F97316]/30 text-[#EDE4D8] shrink-0"
                >
                  {membershipStatus === 'expired'
                    ? lang === 'id'
                      ? 'Membership Kedaluwarsa'
                      : 'Membership Expired'
                    : lang === 'id'
                    ? 'Membership: Belum Aktif'
                    : 'Membership: Inactive'}
                </button>
              )}
            </div>
          </div>
        </div>

        <div className="flex items-center gap-2 shrink-0">
          <button
            onClick={() => {
              hapticTap();
              onToggleHide();
            }}
            aria-label="Toggle balance visibility"
            className="w-10 h-10 rounded-xl jfx-glass flex items-center justify-center text-[#B8A99A] hover:text-[#FFF8F0]"
          >
            {hideBalances ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
          <button
            onClick={() => {
              hapticTap();
              onNavigate('notifications');
            }}
            aria-label="Notifications"
            className="relative w-10 h-10 rounded-xl jfx-glass flex items-center justify-center text-[#B8A99A] hover:text-[#FFF8F0]"
          >
            <Bell className="w-4 h-4" />
            {data.unreadNotifications > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#F97316] text-[#0A0908] text-[10px] font-bold flex items-center justify-center tabular-nums">
                {data.unreadNotifications}
              </span>
            )}
          </button>
        </div>
      </div>

      <TickerTape quotes={tickerQuotes} />

      {/* Live proof strip: market prices, last settled signal, platform totals */}
      {(orderedQuotes.length > 0 || teaser || data.platformTotals) && (
        <div className="rounded-2xl jfx-glass p-4 space-y-3">
          {orderedQuotes.length > 0 && (
            <div className="grid grid-cols-3 gap-2">
              {orderedQuotes.map((q) => {
                const change = q.changePct24h == null ? null : Number(q.changePct24h);
                const up = change != null && change >= 0;
                return (
                  <div key={q.symbol} className="rounded-xl bg-[#0A0908]/70 border border-[#241C15] px-2.5 py-2">
                    <div className="text-[10px] font-bold text-[#B8A99A]">{q.symbol}</div>
                    <div className="text-xs font-bold font-mono-num text-[#FFF8F0] mt-0.5 truncate tabular-nums">
                      {q.price == null ? '—' : Number(q.price).toLocaleString('en-US', { maximumFractionDigits: 2 })}
                    </div>
                    <div
                      className={`text-[10px] font-semibold font-mono-num flex items-center gap-0.5 tabular-nums ${
                        change == null ? 'text-[#B8A99A]' : up ? 'text-[#10B981]' : 'text-[#EF4444]'
                      }`}
                    >
                      {change == null ? (
                        '—'
                      ) : (
                        <>
                          {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                          {up ? '+' : ''}
                          {change.toFixed(2)}%
                        </>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
          {teaser && teaserBadge && (
            <div className="flex items-center gap-2 text-xs flex-wrap">
              <CheckCircle2 className="w-4 h-4 text-[#10B981] shrink-0" />
              <span className="text-[#B8A99A]">{lang === 'id' ? 'Sinyal terakhir:' : 'Latest signal:'}</span>
              <span className="font-bold text-[#FFF8F0]">
                {teaser.instrument} ·{' '}
                <span className={teaser.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>{teaser.direction}</span>{' '}
                · {teaser.timeframe}
              </span>
              <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${teaserBadge.cls}`}>{teaserBadge.label}</span>
              {teaserPips && <span className="font-mono-num font-semibold text-[#FFB25E] tabular-nums">{teaserPips}</span>}
            </div>
          )}
          {data.platformTotals && data.platformTotals.totalLifetimeCashbackUsd > 0 && (
            <div className="text-[11px] text-[#B8A99A] pt-3 border-t border-white/10">
              {lang === 'id' ? 'Total cashback tercatat semua member: ' : 'Total cashback recorded across members: '}
              <strong className="font-mono-num text-[#FFB25E] tabular-nums">
                {formatMoney(String(data.platformTotals.totalLifetimeCashbackUsd), currency, usdToIdrRate, false)}
              </strong>
              {lang === 'id'
                ? ` · ${data.platformTotals.totalMembers} member`
                : ` · ${data.platformTotals.totalMembers} members`}
            </div>
          )}
        </div>
      )}

      <MarketBriefingCard lang={lang} onNavigate={onNavigate} />

      {/* Activation journey: 3 steps to VIP via IB */}
      {!hasMembershipAccess && (
        <div className="rounded-2xl jfx-glass-gold border border-[#F97316]/40 p-4 space-y-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="px-2 py-0.5 rounded-md border border-[#F97316]/35 bg-[#0A0908]/70 text-[10px] font-semibold text-[#FFB25E]">
              Membership:{' '}
              {membershipStatus === 'expired'
                ? lang === 'id'
                  ? 'Kedaluwarsa'
                  : 'Expired'
                : lang === 'id'
                ? 'Belum Aktif'
                : 'Inactive'}
            </span>
            <span
              className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
                brokerConnected
                  ? 'bg-orange-500/15 border-orange-400/40 text-orange-300'
                  : 'bg-[#0A0908]/70 border-[#3A2E22] text-[#B8A99A]'
              }`}
            >
              Broker:{' '}
              {brokerConnected
                ? lang === 'id'
                  ? 'Terhubung'
                  : 'Connected'
                : lang === 'id'
                ? 'Belum Terhubung'
                : 'Not Connected'}
            </span>
            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-semibold ${ibBadge.cls}`}>{ibBadge.label}</span>
          </div>
          <div>
            <h2 className="font-display text-base font-bold text-[#FFF8F0]">
              {membershipStatus === 'expired'
                ? lang === 'id'
                  ? 'Perpanjang Membership VIP Juragan FX'
                  : 'Renew Juragan FX VIP Membership'
                : lang === 'id'
                ? 'Aktifkan Membership VIP Juragan FX'
                : 'Activate Juragan FX VIP Membership'}
            </h2>
            <p className="text-xs text-[#EDE4D8] leading-relaxed mt-1">
              {lang === 'id'
                ? 'Tiga langkah menuju VIP — tanpa pembelian. Selesaikan langkah berikutnya di bawah ini.'
                : 'Three steps to VIP — no purchase needed. Complete the next step below.'}
            </p>
          </div>

          <div className="space-y-2.5">
            {journeySteps.map((step, idx) => {
              const isCurrent = idx === journeyNextIndex;
              return (
                <div key={step.title} className="flex items-start gap-2.5">
                  {step.done ? (
                    <CheckCircle2 className="w-5 h-5 text-[#10B981] shrink-0 mt-0.5" />
                  ) : isCurrent ? (
                    <Circle className="w-5 h-5 text-[#F97316] shrink-0 mt-0.5" />
                  ) : (
                    <Circle className="w-5 h-5 text-[#57493A] shrink-0 mt-0.5" />
                  )}
                  <div className="min-w-0 flex-1">
                    <div className={`text-xs font-bold ${step.done || isCurrent ? 'text-[#FFF8F0]' : 'text-[#B8A99A]'}`}>
                      {idx + 1}. {step.title}
                    </div>
                    <div className="text-[11px] text-[#B8A99A] leading-relaxed">{step.desc}</div>
                  </div>
                  {step.done && (
                    <span className="px-2 py-0.5 rounded-full bg-[#10B981]/15 border border-[#10B981]/40 text-[#10B981] text-[10px] font-bold shrink-0">
                      {lang === 'id' ? 'Selesai' : 'Done'}
                    </span>
                  )}
                </div>
              );
            })}
          </div>

          <div>
            <div className="h-2 rounded-full bg-[#0A0908]/80 overflow-hidden border border-white/5">
              <div
                className="h-full rounded-full bg-gradient-to-r from-[#EA580C] via-[#F97316] to-[#FB923C] transition-all duration-500"
                style={{ width: `${(journeyDoneCount / 3) * 100}%` }}
              />
            </div>
            <div className="text-[11px] text-[#B8A99A] mt-1 tabular-nums">
              {journeyDoneCount}/3 {lang === 'id' ? 'langkah selesai' : 'steps done'}
            </div>
          </div>

          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => {
                hapticTap('medium');
                onNavigate(journeyCtaTarget);
              }}
              className="flex-1 min-w-[160px] h-10 px-4 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] text-xs font-extrabold flex items-center justify-center gap-1.5"
            >
              <Crown className="w-4 h-4" />
              <span>
                {membershipStatus === 'expired'
                  ? lang === 'id'
                    ? 'Verifikasi Ulang Akun'
                    : 'Re-verify Account'
                  : journeyNextIndex === 2
                    ? lang === 'id'
                      ? 'Lihat Syarat VIP'
                      : 'View VIP Requirements'
                    : lang === 'id'
                      ? 'Lanjutkan Pendaftaran'
                      : 'Continue Registration'}
              </span>
            </button>
            <button
              onClick={() => {
                hapticTap();
                onNavigate('vip');
              }}
              className="h-10 px-3.5 rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] text-xs font-semibold text-[#FFF8F0]"
            >
              {lang === 'id' ? 'Lihat Benefit VIP' : 'View VIP Benefits'}
            </button>
          </div>
        </div>
      )}

      {/* Metallic Dark-Gold Primary Balance Card / Cashback Potential Teaser */}
      {showPotentialTeaser ? (
        <div className="rounded-2xl jfx-glass-gold p-5 space-y-4">
          <div>
            <div className="text-xs font-medium text-[#B8A99A]">
              {lang === 'id' ? 'Potensi cashback bulananmu' : 'Your potential monthly cashback'}
            </div>
            <div className="text-3xl font-extrabold font-mono-num text-[#FFF8F0] mt-1 tracking-tight tabular-nums">
              {formatMoney(potentialMonthlyUsd.toFixed(2), currency, usdToIdrRate, false)}
            </div>
            <p className="text-[11px] text-[#B8A99A] leading-relaxed mt-1">
              {lang === 'id'
                ? `Estimasi kasar: komisi mitra rata-rata $8/lot x rate Bronze ${bronzeRate}%. Rate naik hingga 50% di Diamond.`
                : `Rough estimate: average partner commission $8/lot x Bronze rate ${bronzeRate}%. Rates rise to 50% at Diamond.`}
            </p>
          </div>
          <div>
            <input
              type="range"
              min={1}
              max={50}
              value={lotsPerWeek}
              onChange={(e) => setLotsPerWeek(Number(e.target.value))}
              aria-label={lang === 'id' ? 'Lot per minggu' : 'Lots per week'}
              className="w-full accent-[#F97316]"
            />
            <div className="flex items-center justify-between text-[11px] text-[#B8A99A] tabular-nums">
              <span>1 lot/{lang === 'id' ? 'mgg' : 'wk'}</span>
              <span className="font-bold text-[#FFB25E]">
                {lotsPerWeek} lot/{lang === 'id' ? 'minggu' : 'week'}
              </span>
              <span>50 lot/{lang === 'id' ? 'mgg' : 'wk'}</span>
            </div>
          </div>
          <div className="grid grid-cols-2 gap-3">
            <button
              onClick={() => handleQuickItemClick('calculators')}
              className="h-11 rounded-xl bg-[#0A0908]/75 border border-[#3A2E22]/80 text-[#FFF8F0] text-xs font-semibold flex items-center justify-center gap-2 hover:border-[#F97316]/50 transition-colors"
            >
              <Calculator className="w-4 h-4 text-[#F97316]" />
              <span>{lang === 'id' ? 'Hitung Lengkap' : 'Full Calculator'}</span>
            </button>
            <button
              onClick={() => {
                hapticTap('medium');
                onNavigate('onboarding');
              }}
              className="h-11 rounded-xl bg-gradient-to-r from-[#F59E0B] via-[#FFB25E] to-[#F97316] text-[#0A0908] text-xs font-extrabold flex items-center justify-center gap-2 shadow-lg shadow-[#F97316]/20"
            >
              <Crown className="w-4 h-4" />
              <span>{lang === 'id' ? 'Daftar via Link IB' : 'Register via IB Link'}</span>
            </button>
          </div>
        </div>
      ) : (
      <div className="rounded-2xl jfx-glass-gold p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-xs font-medium text-[#B8A99A]">{t.availableCashback}</div>
            <div className="text-3xl font-extrabold font-mono-num text-[#FFF8F0] mt-1 tracking-tight tabular-nums">
              <AnimatedMoney value={wallet.availableBalance} currency={currency} usdToIdrRate={usdToIdrRate} hideBalances={hideBalances} />
            </div>
          </div>
          <div className="text-right">
            <div className="text-[11px] text-[#B8A99A]">{t.pendingCashback}</div>
            <div className="text-sm font-semibold font-mono-num text-[#FFB25E] mt-0.5 tabular-nums">
              {formatMoney(wallet.pendingBalance, currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3 pt-3 border-t border-white/10 text-xs tabular-nums">
          <div>
            <div className="text-[#B8A99A]">{t.lifetimeCashback}</div>
            <div className="font-mono-num font-semibold text-[#FFF8F0] mt-0.5">
              <AnimatedMoney value={wallet.lifetimeCashback} currency={currency} usdToIdrRate={usdToIdrRate} hideBalances={hideBalances} />
            </div>
          </div>
          <div>
            <div className="text-[#B8A99A]">{t.verifiedVolume}</div>
            <div className="font-mono-num font-semibold text-[#FFF8F0] mt-0.5">
              {Number(stats.verifiedVolumeLots).toFixed(2)} Lots
            </div>
          </div>
          <div>
            <div className="text-[#B8A99A]">{t.linkedAccounts} / Ref</div>
            <div className="font-mono-num font-semibold text-[#FFF8F0] mt-0.5">
              {stats.verifiedTradingAccounts}/{stats.totalTradingAccounts} · {stats.totalReferrals}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-1">
          <button
            onClick={() => handleQuickItemClick('wallet')}
            className="h-11 rounded-xl bg-gradient-to-r from-[#F59E0B] via-[#FFB25E] to-[#F97316] text-[#0A0908] text-xs font-extrabold flex items-center justify-center gap-2 shadow-lg shadow-[#F97316]/20 jfx-shimmer"
          >
            {hasBrokerAccess || featureAccess?.hasEarnedBalance ? (
              <ArrowDownToLine className="w-4 h-4" />
            ) : (
              <Lock className="w-4 h-4" />
            )}
            <span>{t.withdraw}</span>
          </button>
          <button
            onClick={() => handleQuickItemClick('cashback')}
            className="h-11 rounded-xl bg-[#0A0908]/75 border border-[#3A2E22]/80 text-[#FFF8F0] text-xs font-semibold flex items-center justify-center gap-2 hover:border-[#F97316]/50 transition-colors"
          >
            {hasBrokerAccess ? (
              <History className="w-4 h-4 text-[#F97316]" />
            ) : (
              <Lock className="w-4 h-4 text-[#B8A99A]" />
            )}
            <span>{t.history}</span>
          </button>
        </div>
      </div>

      )}

      {hasMembershipAccess && (
        <TierProgressRing
          vip={vip}
          verifiedVolumeLots={stats.verifiedVolumeLots}
          lifetimeCashback={wallet.lifetimeCashback}
          lang={lang}
          onNavigate={onNavigate}
        />
      )}

      {/* Trust strip: not a broker, funds stay with the broker */}
      {!hasMembershipAccess && (
        <div className="rounded-2xl jfx-glass px-4 py-3 flex items-center gap-3">
          <div className="flex items-center gap-2 shrink-0">
            {data.brokers.slice(0, 2).map((b) => (
              <BrokerLogo key={b.id} code={b.code} />
            ))}
          </div>
          <p className="text-[11px] leading-relaxed text-[#B8A99A]">
            {lang === 'id'
              ? 'Juragan FX bukan broker eksekusi dan tidak menerima deposit. Dana trading tetap di akun broker kamu.'
              : 'Juragan FX is not an execution broker and never accepts trading deposits. Your funds stay in your broker account.'}
          </p>
        </div>
      )}

      {/* Interactive Metallic / Crystal VIP Membership Card (Visible when Membership Active or Super Admin) */}
      {vip && hasMembershipAccess && currentTier && (
        <div
          onClick={() => {
            hapticTap();
            onNavigate('vip');
          }}
          className={`cursor-pointer rounded-2xl p-4 space-y-3 jfx-shimmer transition-transform active:scale-[0.99] ${getVipCardClass(
            currentTier.tier
          )}`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#0A0908]/70 border border-[#F97316]/40 flex items-center justify-center shrink-0">
                {currentTier.tier === 'diamond' ? (
                  <Gem className="w-5 h-5 text-orange-300" />
                ) : (
                  <Crown
                    className={`w-5 h-5 ${
                      currentTier.tier === 'platinum' ? 'text-[#FFF2C6]' : 'text-[#FFB25E]'
                    }`}
                  />
                )}
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-[#FFF8F0]">
                    {currentTier.name} Membership
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border tabular-nums ${getVipBadgeStyle(
                      currentTier.tier
                    )}`}
                  >
                    {activeRebatePct}% Rebate
                  </span>
                </div>
                <div className="text-[11px] text-[#B8A99A] mt-0.5 tabular-nums">
                  {vip.nextTier
                    ? lang === 'id'
                      ? `Butuh ${vip.lotsRemainingToNext} lot lagi menuju ${vip.nextTier.name}`
                      : `${vip.lotsRemainingToNext} lots remaining to ${vip.nextTier.name}`
                    : lang === 'id'
                    ? 'Tier puncak Diamond aktif · Seluruh fitur terbuka'
                    : 'Pinnacle Diamond tier active · All perks unlocked'}
                </div>
              </div>
            </div>

            <button
              onClick={(e) => {
                e.stopPropagation();
                hapticTap();
                onNavigate('vip');
              }}
              className="px-3 py-1.5 rounded-xl bg-[#0A0908]/75 border border-[#F97316]/45 text-[11px] font-bold text-[#FFB25E] flex items-center gap-1 shrink-0 hover:bg-[#F97316]/15"
            >
              <span>{lang === 'id' ? 'Detail Benefit' : 'Benefits'}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {vip.nextTier && (
            <div className="space-y-1.5">
              <div className="h-2 rounded-full bg-[#0A0908]/80 overflow-hidden border border-white/5">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#EA580C] via-[#F97316] to-[#FB923C] transition-all duration-500"
                  style={{ width: `${vip.overallProgressPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] text-[#B8A99A] tabular-nums">
                <span>
                  {vip.verifiedLots} / {Number(vip.nextTier.minVolumeLots).toFixed(0)} Lots
                </span>
                <span className="font-mono-num text-[#FFB25E] font-semibold">
                  {vip.overallProgressPct}% → {vip.nextTier.name}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Reward & Daily Check-In Quick Strip (Unlocked by Active Membership or Super Admin) */}
      {rewardPoints && (
        <div
          onClick={() => handleQuickItemClick('rewards')}
          className={`cursor-pointer rounded-2xl jfx-glass p-4 flex items-center justify-between gap-3 transition-colors ${
            hasMembershipAccess ? 'hover:border-[#F97316]/50' : 'opacity-80 hover:border-amber-500/40'
          }`}
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="relative w-10 h-10 rounded-xl bg-[#F97316]/12 border border-[#F97316]/30 flex items-center justify-center shrink-0">
              {!hasMembershipAccess ? (
                <Lock className="w-4 h-4 text-[#C2703D]" />
              ) : rewardPoints.todayCheckinClaimed ? (
                <Coins className="w-5 h-5 text-[#F97316]" />
              ) : (
                <Flame className="w-5 h-5 text-[#FFB25E]" />
              )}
              {hasMembershipAccess && claimableCount > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#F97316] text-[#0A0908] text-[10px] font-extrabold flex items-center justify-center jfx-badge-pulse tabular-nums">
                  {claimableCount}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-[#FFF8F0]">
                  {lang === 'id' ? 'Pusat Reward & Misi' : 'Reward Center & Missions'}
                </span>
                {hasMembershipAccess && rewardPoints.activeBoosters.length > 0 && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#10B981]/20 text-[#10B981] text-[10px] font-bold">
                    <Zap className="w-2.5 h-2.5" /> Booster
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[#B8A99A] truncate tabular-nums">
                {hasMembershipAccess ? (
                  <>
                    <strong className="font-mono-num text-[#FFB25E]">
                      {rewardPoints.balance.toLocaleString()} Pts
                    </strong>{' '}
                    · Streak H{rewardPoints.streakDay || 0}
                    {!rewardPoints.todayCheckinClaimed && (
                      <span className="text-[#10B981] font-semibold">
                        {' '}
                        · {lang === 'id' ? 'Check-in siap diklaim!' : 'Check-in ready!'}
                      </span>
                    )}
                  </>
                ) : (
                  <span>
                    {lang === 'id'
                      ? 'Khusus Member · Daftar via link IB untuk mulai kumpulkan JFX Points'
                      : 'Members Only · Register via the IB link to earn JFX Points'}
                  </span>
                )}
              </div>
            </div>
          </div>
          <span className="px-3 py-1.5 rounded-xl bg-[#F97316]/12 border border-[#F97316]/30 text-[#EDE4D8] text-[11px] font-semibold shrink-0 flex items-center gap-1">
            {hasMembershipAccess ? <Sparkles className="w-3 h-3 text-[#FFB25E]" /> : <Lock className="w-3 h-3 text-[#C2703D]" />}
            <span>
              {!hasMembershipAccess
                ? lang === 'id'
                  ? 'Jadi VIP'
                  : 'Become VIP'
                : claimableCount > 0
                ? lang === 'id'
                  ? 'Klaim'
                  : 'Claim'
                : lang === 'id'
                ? 'Buka'
                : 'Open'}
            </span>
          </span>
        </div>
      )}

      {/* Quick Access Menu */}
      <div className="space-y-2.5">
        <h2 className="text-sm font-semibold text-[#FFF8F0]">{t.quickAccess}</h2>
        <div className="grid grid-cols-3 sm:grid-cols-6 gap-2.5">
          {quickItems.map((item) => {
            const gateKey = VIEW_GATE_MAP[item.id];
            const gate = gateKey ? featureAccess?.gates?.[gateKey] : undefined;
            const allowEarnedWallet = item.id === 'wallet' && Boolean(featureAccess?.hasEarnedBalance);
            const isLocked = Boolean(gate && !gate.allowed && !allowEarnedWallet);
            return (
              <button
                key={item.id}
                onClick={() => handleQuickItemClick(item.id)}
                className={`relative rounded-xl jfx-glass p-3 flex flex-col items-center justify-center gap-1.5 text-center transition-colors min-h-[82px] ${
                  isLocked
                    ? 'opacity-80 border-[#241C15]/80 hover:border-amber-500/40'
                    : 'hover:border-[#F97316]/50'
                }`}
              >
                {item.badge && item.badge > 0 ? (
                  <span className="absolute top-1.5 right-1.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#F97316] text-[#0A0908] text-[9px] font-extrabold flex items-center justify-center jfx-badge-pulse tabular-nums">
                    {item.badge}
                  </span>
                ) : null}
                <div className={isLocked ? 'opacity-70' : ''}>{item.icon}</div>
                <span className="text-[11px] font-medium text-[#FFF8F0] leading-tight line-clamp-2">
                  {item.label}
                </span>
                {isLocked && gate && <FeatureLockBadge gate={gate} lang={lang} />}
              </button>
            );
          })}
        </div>
      </div>

      {/* Cashback Analytics Chart */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#FFF8F0]">{t.cashbackChart}</h2>
          <span className="text-xs text-[#B8A99A]">USD Ledger</span>
        </div>
        {!hasBrokerAccess || data.cashbackSeries.length === 0 ? (
          <div className="py-8 text-center space-y-2">
            <p className="text-xs text-[#B8A99A]">
              {!hasBrokerAccess
                ? lang === 'id'
                  ? 'Analitik cashback terbuka setelah Anda menghubungkan akun broker & akun IB terverifikasi.'
                  : 'Cashback analytics unlock once your broker/IB account is verified.'
                : lang === 'id'
                ? 'Grafik akan terisi otomatis setelah akun trading terverifikasi menghasilkan komisi mitra.'
                : 'Chart populates automatically once verified trading accounts earn confirmed partner commissions.'}
            </p>
            <button
              onClick={() => onNavigate(hasBrokerAccess ? 'accounts' : 'onboarding')}
              className="px-4 py-2 rounded-lg bg-[#0A0908] border border-[#3A2E22] text-xs font-semibold text-[#F97316]"
            >
              {hasBrokerAccess ? t.linkAccount : lang === 'id' ? 'Hubungkan Broker' : 'Connect Broker'}
            </button>
          </div>
        ) : (
          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.cashbackSeries}>
                <defs>
                  <linearGradient id="jfxGoldGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#F97316" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#F97316" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" tick={{ fill: '#B8A99A', fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: '#B8A99A', fontSize: 10 }} axisLine={false} tickLine={false} width={38} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#0A0908',
                    borderColor: '#3A2E22',
                    borderRadius: '10px',
                    fontSize: '12px',
                  }}
                />
                <Area type="monotone" dataKey="amount" stroke="#F97316" strokeWidth={2} fill="url(#jfxGoldGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Partner Brokers (Always accessible) */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#FFF8F0]">{t.partnerBrokers}</h2>
          <button onClick={() => onNavigate('brokers')} className="text-xs font-medium text-[#F97316]">
            {lang === 'id' ? 'Lihat Semua' : 'View All'}
          </button>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {data.brokers.map((b) => (
            <div
              key={b.id}
              onClick={() => {
                hapticTap();
                onNavigate('brokers');
              }}
              className="cursor-pointer rounded-2xl jfx-glass p-4 flex items-center justify-between gap-3 hover:border-[#F97316]/50 transition-colors"
            >
              <div className="space-y-1">
                <BrokerLogo code={b.code} />
                <p className="text-xs text-[#B8A99A] tabular-nums">
                  {b.accountTypes.length} {lang === 'id' ? 'tipe akun tersedia' : 'account types'}
                </p>
              </div>
              <span className="text-xs font-semibold text-[#F97316] whitespace-nowrap">
                {t.openAccount} →
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Signals & Economic Events Preview */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl jfx-glass p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#FFF8F0]">{t.tradingSignals}</h2>
            <button onClick={() => handleQuickItemClick('signals')} className="text-xs text-[#F97316]">
              {lang === 'id' ? 'Semua' : 'All'}
            </button>
          </div>
          {!signalGateAllowed ? (
            teaser && teaserBadge ? (
              <div className="py-1 space-y-2.5">
                <div className="flex items-center gap-2 text-xs flex-wrap">
                  <span className="font-bold text-[#FFF8F0]">
                    {teaser.instrument} ·{' '}
                    <span className={teaser.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>{teaser.direction}</span>{' '}
                    · {teaser.timeframe}
                  </span>
                  <span className={`px-1.5 py-0.5 rounded border text-[9px] font-bold ${teaserBadge.cls}`}>{teaserBadge.label}</span>
                  {teaserPips && <span className="font-mono-num font-semibold text-[#FFB25E] tabular-nums">{teaserPips}</span>}
                  {teaser.closedAt && (
                    <span className="text-[#B8A99A]">
                      {new Date(teaser.closedAt).toLocaleDateString(lang === 'id' ? 'id-ID' : 'en-US', {
                        day: 'numeric',
                        month: 'short',
                        year: 'numeric',
                      })}
                    </span>
                  )}
                </div>
                <p className="text-xs text-[#B8A99A] leading-relaxed">
                  {lang === 'id'
                    ? 'Hasil sinyal terbaru. Sinyal XAU khusus VIP Gold ke atas — naik tier via IB untuk membuka entry, SL, dan TP.'
                    : 'Latest signal result. XAU signals are for Gold VIP and above — climb tiers via IB to unlock entry, SL, and TP.'}
                </p>
                <button
                  onClick={() => {
                    hapticTap('medium');
                    onNavigate('onboarding');
                  }}
                  className="h-9 px-4 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] text-xs font-extrabold inline-flex items-center gap-1.5"
                >
                  <Lock className="w-3.5 h-3.5" />
                  <span>{lang === 'id' ? 'Jadi VIP via IB' : 'Become VIP via IB'}</span>
                </button>
              </div>
            ) : (
              <div className="py-3 text-xs text-[#B8A99A] flex items-center gap-2">
                <Lock className="w-3.5 h-3.5 text-[#C2703D] shrink-0" />
                <span>
                  {lang === 'id'
                    ? 'Sinyal XAU khusus VIP Gold ke atas · Naik tier via IB untuk membuka akses.'
                    : 'XAU signals are for Gold VIP and above · Climb tiers via IB to unlock access.'}
                </span>
              </div>
            )
          ) : data.latestSignals.length === 0 ? (
            <p className="text-xs text-[#B8A99A] py-3">
              {lang === 'id' ? 'Belum ada analisis trading diterbitkan.' : 'No trading analysis published yet.'}
            </p>
          ) : (
            <div className="divide-y divide-[#241C15]/80">
              {data.latestSignals.map((sig) => {
                const statusText = (sig.displayStatus || (sig.closedAt ? 'CLOSED' : sig.status)).toUpperCase();
                return (
                <div key={sig.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                  <div>
                    <div className="font-semibold text-[#FFF8F0] flex items-center gap-1.5 flex-wrap">
                      <span>{sig.instrument}</span>
                      <span>·</span>
                      <span className={sig.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                        {sig.direction}
                      </span>
                      <span className="font-mono-num text-[11px] text-orange-300">{sig.timeframe}</span>
                      {sig.tp3Hit && (
                        <span className="px-1.5 py-0.5 rounded bg-[#10B981]/20 border border-[#10B981]/40 text-[#10B981] text-[9px] font-bold">
                          TP3 HIT
                        </span>
                      )}
                      {!sig.tp3Hit && sig.tp2Hit && (
                        <span className="px-1.5 py-0.5 rounded bg-[#10B981]/20 border border-[#10B981]/40 text-[#34D399] text-[9px] font-bold">
                          TP2 HIT
                        </span>
                      )}
                      {!sig.tp2Hit && sig.tp1Hit && (
                        <span className="px-1.5 py-0.5 rounded bg-[#10B981]/20 border border-[#10B981]/40 text-[#6EE7B7] text-[9px] font-bold">
                          TP1 HIT
                        </span>
                      )}
                      {sig.beActive && !sig.closedAt && (
                        <span className="px-1.5 py-0.5 rounded bg-orange-500/20 border border-orange-400/40 text-orange-300 text-[9px] font-bold">
                          BE ACTIVE
                        </span>
                      )}
                      {sig.vipOnly && (
                        <span className="px-1.5 py-0.5 rounded bg-[#F97316]/20 text-[#FFB25E] text-[9px] font-bold">
                          VIP AI
                        </span>
                      )}
                    </div>
                    <div className="text-[#B8A99A] mt-0.5 font-mono-num tabular-nums">
                      {sig.locked ? (
                        <span className="inline-flex items-center gap-1 text-[#F59E0B]">
                          <Lock className="w-3 h-3 text-[#C2703D]" />
                          <span>{lang === 'id' ? 'Eksklusif Gold+' : 'Exclusive Gold+'}</span>
                        </span>
                      ) : (
                        `Entry ${sig.entryRange} · SL ${sig.stopLoss} · TP1 ${sig.tp1}`
                      )}
                    </div>
                  </div>
                  <span className="font-mono-num text-[#F97316] uppercase shrink-0">{statusText}</span>
                </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="rounded-2xl jfx-glass p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#FFF8F0]">{t.economicCalendar}</h2>
            <button onClick={() => handleQuickItemClick('calendar')} className="text-xs text-[#F97316]">
              {lang === 'id' ? 'Jadwal' : 'Schedule'}
            </button>
          </div>
          {!hasMembershipAccess ? (
            <div className="py-3 text-xs text-[#B8A99A] flex items-center gap-2">
              <Lock className="w-3.5 h-3.5 text-[#C2703D] shrink-0" />
              <span>
                {lang === 'id'
                  ? 'Khusus Member · Tersedia untuk Silver+.'
                  : 'Members Only · Available for Silver+.'}
              </span>
            </div>
          ) : data.upcomingEvents.length === 0 ? (
            <div className="py-3 flex items-center justify-between gap-2 text-xs text-[#B8A99A]">
              <span>
                {lang === 'id'
                  ? 'Lihat jadwal rilis global di Economic Calendar.'
                  : 'View global releases in Economic Calendar.'}
              </span>
              <button
                type="button"
                onClick={() => handleQuickItemClick('calendar')}
                className="text-xs font-semibold text-[#F97316] whitespace-nowrap shrink-0"
              >
                {lang === 'id' ? 'Buka Kalender' : 'Open Calendar'}
              </button>
            </div>
          ) : (
            <div className="divide-y divide-[#241C15]/80">
              {data.upcomingEvents.map((ev) => (
                <div key={ev.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold text-[#FFF8F0]">
                      {ev.currency} · {ev.title}
                    </div>
                    <div className="text-[#B8A99A] mt-0.5">
                      {new Date(ev.eventTime).toLocaleString()} · Impact: {ev.impact}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>

      {data.announcements.length > 0 && (
        <div className="rounded-2xl jfx-glass p-4 space-y-2">
          <h2 className="text-sm font-semibold text-[#FFF8F0]">
            {lang === 'id' ? 'Pengumuman Terbaru' : 'Latest Announcements'}
          </h2>
          {data.announcements.map((a) => (
            <div key={a.id} className="pt-2 border-t border-[#241C15]/80 text-xs">
              <div className="font-semibold text-[#FFF8F0]">{a.title}</div>
              <div className="text-[#B8A99A] mt-0.5">{a.body}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
