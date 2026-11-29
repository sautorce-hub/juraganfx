import React from 'react';
import {
  ArrowDownToLine,
  Award,
  Bell,
  BookOpen,
  Bot,
  Calculator,
  Calendar,
  CandlestickChart,
  ChevronRight,
  Coins,
  CreditCard,
  Crown,
  Eye,
  EyeOff,
  FileSpreadsheet,
  FileText,
  Flame,
  Gift,
  History,
  LifeBuoy,
  Lock,
  MessageSquare,
  Radar,
  ShieldAlert,
  Sparkles,
  TrendingUp,
  Trophy,
  Users,
  Zap,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { DICTIONARY, DisplayCurrency, formatMoney, Lang } from '../../lib/i18n.ts';
import { hapticTap } from '../../lib/telegram.ts';
import { BrokerLogo } from '../BrandAssets.tsx';
import { DashboardPayload, MiniAppView } from './types.ts';
import { getVipBadgeStyle, getVipCardClass } from './VipClubView.tsx';

export function HomeTab({
  data,
  lang,
  currency,
  usdToIdrRate,
  hideBalances,
  onToggleHide,
  onNavigate,
}: {
  data: DashboardPayload;
  lang: Lang;
  currency: DisplayCurrency;
  usdToIdrRate: number | null;
  hideBalances: boolean;
  onToggleHide: () => void;
  onNavigate: (view: MiniAppView) => void;
}) {
  const t = DICTIONARY[lang];
  const { user, wallet, stats, vip, rewardPoints } = data;
  const currentTier = vip?.currentTier;
  const claimableCount = rewardPoints?.claimableCount || 0;

  const quickItems: Array<{ id: MiniAppView; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'vip', label: t.vipClub, icon: <Crown className="w-5 h-5 text-[#F3D97E]" /> },
    { id: 'signals', label: t.tradingSignals, icon: <TrendingUp className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'scanner', label: t.scanner, icon: <Radar className="w-5 h-5 text-[#38BDF8]" /> },
    { id: 'ai_outlook', label: t.aiOutlook, icon: <Bot className="w-5 h-5 text-[#38BDF8]" /> },
    { id: 'journal', label: t.journal, icon: <FileSpreadsheet className="w-5 h-5 text-[#10B981]" /> },
    { id: 'risk_guardian', label: t.riskGuardian, icon: <ShieldAlert className="w-5 h-5 text-[#F3D97E]" /> },
    { id: 'community', label: t.community, icon: <Users className="w-5 h-5 text-[#38BDF8]" /> },
    { id: 'vip_chat', label: t.vipChat, icon: <MessageSquare className="w-5 h-5 text-[#F3D97E]" /> },
    { id: 'rewards', label: t.rewardsCenter, icon: <Gift className="w-5 h-5 text-[#D4AF37]" />, badge: claimableCount },
    { id: 'badges', label: t.badges, icon: <Award className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'accounts', label: t.tradingAccounts, icon: <CreditCard className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'referral', label: t.navReferral, icon: <Users className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'cashback', label: t.cashbackCenter, icon: <Award className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'market', label: t.marketOverview, icon: <CandlestickChart className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'calendar', label: t.economicCalendar, icon: <Calendar className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'calculators', label: t.calculators, icon: <Calculator className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'academy', label: t.academy, icon: <BookOpen className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'leaderboard', label: t.leaderboard, icon: <Trophy className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'support', label: t.support, icon: <LifeBuoy className="w-5 h-5 text-[#D4AF37]" /> },
    { id: 'terms', label: t.terms, icon: <FileText className="w-5 h-5 text-[#D4AF37]" /> },
  ];

  return (
    <div className="space-y-5">
      {/* Greeting Header */}
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-3 min-w-0">
          {user.photoUrl ? (
            <img
              src={user.photoUrl}
              alt={user.firstName}
              referrerPolicy="no-referrer"
              className="w-11 h-11 rounded-full object-cover border border-[#D4AF37]/60 shrink-0 shadow-md"
            />
          ) : (
            <div className="w-11 h-11 rounded-full bg-[#17212F] border border-[#D4AF37]/60 flex items-center justify-center text-sm font-bold text-[#D4AF37] shrink-0">
              {user.firstName.slice(0, 2).toUpperCase()}
            </div>
          )}
          <div className="min-w-0">
            <div className="text-xs text-[#94A3B8]">{t.welcome}</div>
            <div className="text-base font-bold text-[#F8FAFC] truncate flex items-center gap-1.5">
              <span className="truncate">
                {user.firstName} {user.lastName || ''}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full text-[10px] font-bold border shrink-0 ${getVipBadgeStyle(
                  currentTier?.tier
                )}`}
              >
                {user.membershipTier}
              </span>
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
            className="w-10 h-10 rounded-xl jfx-glass flex items-center justify-center text-[#94A3B8] hover:text-[#F8FAFC]"
          >
            {hideBalances ? <EyeOff className="w-4 h-4" /> : <Eye className="w-4 h-4" />}
          </button>
          <button
            onClick={() => {
              hapticTap();
              onNavigate('notifications');
            }}
            aria-label="Notifications"
            className="relative w-10 h-10 rounded-xl jfx-glass flex items-center justify-center text-[#94A3B8] hover:text-[#F8FAFC]"
          >
            <Bell className="w-4 h-4" />
            {data.unreadNotifications > 0 && (
              <span className="absolute -top-1 -right-1 min-w-[18px] h-[18px] px-1 rounded-full bg-[#D4AF37] text-[#080D15] text-[10px] font-bold flex items-center justify-center tabular-nums">
                {data.unreadNotifications}
              </span>
            )}
          </button>
        </div>
      </div>

      {/* Metallic Dark-Gold Primary Balance Card */}
      <div className="rounded-2xl jfx-glass-gold p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="text-xs font-medium text-[#94A3B8]">{t.availableCashback}</div>
            <div className="text-3xl font-extrabold font-mono-num text-[#F8FAFC] mt-1 tracking-tight tabular-nums">
              {formatMoney(wallet.availableBalance, currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
          <div className="text-right">
            <div className="text-[11px] text-[#94A3B8]">{t.pendingCashback}</div>
            <div className="text-sm font-semibold font-mono-num text-[#F3D97E] mt-0.5 tabular-nums">
              {formatMoney(wallet.pendingBalance, currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-3 gap-3 pt-3 border-t border-white/10 text-xs tabular-nums">
          <div>
            <div className="text-[#94A3B8]">{t.lifetimeCashback}</div>
            <div className="font-mono-num font-semibold text-[#F8FAFC] mt-0.5">
              {formatMoney(wallet.lifetimeCashback, currency, usdToIdrRate, hideBalances)}
            </div>
          </div>
          <div>
            <div className="text-[#94A3B8]">{t.verifiedVolume}</div>
            <div className="font-mono-num font-semibold text-[#F8FAFC] mt-0.5">
              {Number(stats.verifiedVolumeLots).toFixed(2)} Lots
            </div>
          </div>
          <div>
            <div className="text-[#94A3B8]">{t.linkedAccounts} / Ref</div>
            <div className="font-mono-num font-semibold text-[#F8FAFC] mt-0.5">
              {stats.verifiedTradingAccounts}/{stats.totalTradingAccounts} · {stats.totalReferrals}
            </div>
          </div>
        </div>

        <div className="grid grid-cols-2 gap-3 pt-1">
          <button
            onClick={() => {
              hapticTap('medium');
              onNavigate('wallet');
            }}
            className="h-11 rounded-xl bg-gradient-to-r from-[#C89F28] via-[#E5C76B] to-[#D4AF37] text-[#080D15] text-xs font-extrabold flex items-center justify-center gap-2 shadow-lg shadow-[#D4AF37]/20 jfx-shimmer"
          >
            <ArrowDownToLine className="w-4 h-4" />
            <span>{t.withdraw}</span>
          </button>
          <button
            onClick={() => {
              hapticTap();
              onNavigate('cashback');
            }}
            className="h-11 rounded-xl bg-[#080D15]/75 border border-slate-700/80 text-[#F8FAFC] text-xs font-semibold flex items-center justify-center gap-2 hover:border-[#D4AF37]/50 transition-colors"
          >
            <History className="w-4 h-4 text-[#D4AF37]" />
            <span>{t.history}</span>
          </button>
        </div>
      </div>

      {/* Interactive Metallic VIP Membership Card */}
      {vip && (
        <div
          onClick={() => {
            hapticTap();
            onNavigate('vip');
          }}
          className={`cursor-pointer rounded-2xl p-4 space-y-3 jfx-shimmer transition-transform active:scale-[0.99] ${getVipCardClass(
            currentTier?.tier
          )}`}
        >
          <div className="flex items-center justify-between gap-3">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-9 h-9 rounded-xl bg-[#080D15]/70 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
                <Crown className={`w-5 h-5 ${currentTier?.tier === 'platinum' ? 'text-[#FFF2C6]' : 'text-[#F3D97E]'}`} />
              </div>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <span className="text-sm font-extrabold text-[#F8FAFC]">
                    {currentTier?.name || 'Bronze'} Membership
                  </span>
                  <span
                    className={`px-2 py-0.5 rounded-full text-[10px] font-bold border tabular-nums ${getVipBadgeStyle(
                      currentTier?.tier
                    )}`}
                  >
                    {50 + Number(currentTier?.cashbackBonusPct || 0)}% Rebate
                  </span>
                </div>
                <div className="text-[11px] text-[#94A3B8] mt-0.5 tabular-nums">
                  {vip.nextTier
                    ? lang === 'id'
                      ? `Butuh ${vip.lotsRemainingToNext} lot lagi menuju ${vip.nextTier.name}`
                      : `${vip.lotsRemainingToNext} lots remaining to ${vip.nextTier.name}`
                    : lang === 'id'
                    ? 'Tier tertinggi aktif · Semua benefit VIP terbuka'
                    : 'Top VIP tier active · All perks unlocked'}
                </div>
              </div>
            </div>

            <button
              onClick={(e) => {
                e.stopPropagation();
                hapticTap();
                onNavigate('vip');
              }}
              className="px-3 py-1.5 rounded-xl bg-[#080D15]/75 border border-[#D4AF37]/45 text-[11px] font-bold text-[#F3D97E] flex items-center gap-1 shrink-0 hover:bg-[#D4AF37]/15"
            >
              <span>{lang === 'id' ? 'Detail Benefit' : 'Benefits'}</span>
              <ChevronRight className="w-3.5 h-3.5" />
            </button>
          </div>

          {vip.nextTier && (
            <div className="space-y-1.5">
              <div className="h-2 rounded-full bg-[#080D15]/80 overflow-hidden border border-white/5">
                <div
                  className="h-full rounded-full bg-gradient-to-r from-[#B8891F] via-[#D4AF37] to-[#F3D97E] transition-all duration-500"
                  style={{ width: `${vip.overallProgressPct}%` }}
                />
              </div>
              <div className="flex items-center justify-between text-[10px] text-[#94A3B8] tabular-nums">
                <span>
                  {vip.verifiedLots} / {Number(vip.nextTier.minVolumeLots).toFixed(0)} Lots
                </span>
                <span className="font-mono-num text-[#F3D97E] font-semibold">
                  {vip.overallProgressPct}% → {vip.nextTier.name}
                </span>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Reward & Daily Check-In Quick Strip */}
      {rewardPoints && (
        <div
          onClick={() => {
            hapticTap();
            onNavigate('rewards');
          }}
          className="cursor-pointer rounded-2xl jfx-glass p-4 flex items-center justify-between gap-3 hover:border-[#D4AF37]/50 transition-colors"
        >
          <div className="flex items-center gap-3 min-w-0">
            <div className="relative w-10 h-10 rounded-xl bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center shrink-0">
              {rewardPoints.todayCheckinClaimed ? (
                <Coins className="w-5 h-5 text-[#D4AF37]" />
              ) : (
                <Flame className="w-5 h-5 text-[#F3D97E]" />
              )}
              {claimableCount > 0 && (
                <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-[#D4AF37] text-[#080D15] text-[10px] font-extrabold flex items-center justify-center jfx-badge-pulse tabular-nums">
                  {claimableCount}
                </span>
              )}
            </div>
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <span className="text-xs font-bold text-[#F8FAFC]">
                  {lang === 'id' ? 'Pusat Reward & Misi' : 'Reward Center & Missions'}
                </span>
                {rewardPoints.activeBoosters.length > 0 && (
                  <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded bg-[#10B981]/20 text-[#10B981] text-[10px] font-bold">
                    <Zap className="w-2.5 h-2.5" /> Booster
                  </span>
                )}
              </div>
              <div className="text-[11px] text-[#94A3B8] truncate tabular-nums">
                <strong className="font-mono-num text-[#F3D97E]">
                  {rewardPoints.balance.toLocaleString()} Pts
                </strong>{' '}
                · Streak H{rewardPoints.streakDay || 0}
                {!rewardPoints.todayCheckinClaimed && (
                  <span className="text-[#10B981] font-semibold">
                    {' '}
                    · {lang === 'id' ? 'Check-in siap diklaim!' : 'Check-in ready!'}
                  </span>
                )}
              </div>
            </div>
          </div>
          <span className="px-3 py-1.5 rounded-xl bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[#F3D97E] text-[11px] font-bold shrink-0 flex items-center gap-1">
            <Sparkles className="w-3 h-3" />
            <span>{claimableCount > 0 ? (lang === 'id' ? 'Klaim' : 'Claim') : lang === 'id' ? 'Buka' : 'Open'}</span>
          </span>
        </div>
      )}

      {/* Quick Access Menu */}
      <div className="space-y-2.5">
        <h2 className="text-sm font-semibold text-[#F8FAFC]">{t.quickAccess}</h2>
        <div className="grid grid-cols-4 sm:grid-cols-6 gap-2.5">
          {quickItems.map((item) => (
            <button
              key={item.id}
              onClick={() => {
                hapticTap();
                onNavigate(item.id);
              }}
              className="relative rounded-xl jfx-glass p-3 flex flex-col items-center justify-center gap-2 text-center hover:border-[#D4AF37]/50 transition-colors min-h-[76px]"
            >
              {item.badge && item.badge > 0 ? (
                <span className="absolute top-1.5 right-1.5 min-w-[16px] h-[16px] px-1 rounded-full bg-[#D4AF37] text-[#080D15] text-[9px] font-extrabold flex items-center justify-center jfx-badge-pulse tabular-nums">
                  {item.badge}
                </span>
              ) : null}
              {item.icon}
              <span className="text-[11px] font-medium text-[#F8FAFC] leading-tight line-clamp-2">
                {item.label}
              </span>
            </button>
          ))}
        </div>
      </div>

      {/* Cashback Analytics Chart */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#F8FAFC]">{t.cashbackChart}</h2>
          <span className="text-xs text-[#94A3B8]">USD Ledger</span>
        </div>
        {data.cashbackSeries.length === 0 ? (
          <div className="py-8 text-center space-y-2">
            <p className="text-xs text-[#94A3B8]">
              {lang === 'id'
                ? 'Grafik akan terisi otomatis setelah akun trading Anda terverifikasi dan komisi mitra masuk.'
                : 'Chart populates automatically once verified trading accounts earn confirmed partner commissions.'}
            </p>
            <button
              onClick={() => onNavigate('accounts')}
              className="px-4 py-2 rounded-lg bg-[#080D15] border border-slate-700 text-xs font-semibold text-[#D4AF37]"
            >
              {t.linkAccount}
            </button>
          </div>
        ) : (
          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={data.cashbackSeries}>
                <defs>
                  <linearGradient id="jfxGoldGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#D4AF37" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#D4AF37" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" tick={{ fill: '#94A3B8', fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: '#94A3B8', fontSize: 10 }} axisLine={false} tickLine={false} width={38} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#080D15',
                    borderColor: '#334155',
                    borderRadius: '10px',
                    fontSize: '12px',
                  }}
                />
                <Area type="monotone" dataKey="amount" stroke="#D4AF37" strokeWidth={2} fill="url(#jfxGoldGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Partner Brokers */}
      <div className="space-y-2.5">
        <div className="flex items-center justify-between">
          <h2 className="text-sm font-semibold text-[#F8FAFC]">{t.partnerBrokers}</h2>
          <button onClick={() => onNavigate('brokers')} className="text-xs font-medium text-[#D4AF37]">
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
              className="cursor-pointer rounded-2xl jfx-glass p-4 flex items-center justify-between gap-3 hover:border-[#D4AF37]/50 transition-colors"
            >
              <div className="space-y-1">
                <BrokerLogo code={b.code} />
                <p className="text-xs text-[#94A3B8] tabular-nums">
                  {b.accountTypes.length} {lang === 'id' ? 'tipe akun tersedia' : 'account types'}
                </p>
              </div>
              <span className="text-xs font-semibold text-[#D4AF37] whitespace-nowrap">
                {t.openAccount} →
              </span>
            </div>
          ))}
        </div>
      </div>

      {/* Signals, Economic Events & Announcements */}
      <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
        <div className="rounded-2xl jfx-glass p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">{t.tradingSignals}</h2>
            <button onClick={() => onNavigate('signals')} className="text-xs text-[#D4AF37]">
              {lang === 'id' ? 'Semua' : 'All'}
            </button>
          </div>
          {data.latestSignals.length === 0 ? (
            <p className="text-xs text-[#94A3B8] py-3">
              {lang === 'id' ? 'Belum ada analisis trading diterbitkan.' : 'No trading analysis published yet.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {data.latestSignals.map((sig) => (
                <div key={sig.id} className="py-2.5 flex items-center justify-between text-xs gap-2">
                  <div>
                    <div className="font-semibold text-[#F8FAFC] flex items-center gap-1.5">
                      <span>{sig.instrument}</span>
                      <span>·</span>
                      <span className={sig.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                        {sig.direction}
                      </span>
                      {sig.vipOnly && (
                        <span className="px-1.5 py-0.5 rounded bg-[#D4AF37]/20 text-[#F3D97E] text-[9px] font-bold">
                          VIP AI
                        </span>
                      )}
                    </div>
                    <div className="text-[#94A3B8] mt-0.5 font-mono-num tabular-nums">
                      {sig.locked ? (
                        <span className="inline-flex items-center gap-1 text-[#D4AF37]">
                          <Lock className="w-3 h-3" />
                          <span>{lang === 'id' ? 'Eksklusif VIP Gold+' : 'VIP Gold+ Exclusive'}</span>
                        </span>
                      ) : (
                        `Entry ${sig.entryRange} · SL ${sig.stopLoss} · TP1 ${sig.tp1}`
                      )}
                    </div>
                  </div>
                  <span className="font-mono-num text-[#D4AF37] uppercase shrink-0">{sig.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="rounded-2xl jfx-glass p-4 space-y-3">
          <div className="flex items-center justify-between">
            <h2 className="text-sm font-semibold text-[#F8FAFC]">{t.economicCalendar}</h2>
            <button onClick={() => onNavigate('calendar')} className="text-xs text-[#D4AF37]">
              {lang === 'id' ? 'Jadwal' : 'Schedule'}
            </button>
          </div>
          {data.upcomingEvents.length === 0 ? (
            <p className="text-xs text-[#94A3B8] py-3">
              {lang === 'id' ? 'Tidak ada jadwal rilis ekonomi mendatang.' : 'No upcoming economic events scheduled.'}
            </p>
          ) : (
            <div className="divide-y divide-slate-800/80">
              {data.upcomingEvents.map((ev) => (
                <div key={ev.id} className="py-2.5 flex items-center justify-between text-xs">
                  <div>
                    <div className="font-semibold text-[#F8FAFC]">
                      {ev.currency} · {ev.title}
                    </div>
                    <div className="text-[#94A3B8] mt-0.5">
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
          <h2 className="text-sm font-semibold text-[#F8FAFC]">
            {lang === 'id' ? 'Pengumuman Terbaru' : 'Latest Announcements'}
          </h2>
          {data.announcements.map((a) => (
            <div key={a.id} className="pt-2 border-t border-slate-800/80 text-xs">
              <div className="font-semibold text-[#F8FAFC]">{a.title}</div>
              <div className="text-[#94A3B8] mt-0.5">{a.body}</div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
