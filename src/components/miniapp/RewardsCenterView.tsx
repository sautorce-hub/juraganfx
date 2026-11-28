import React, { useEffect, useState } from 'react';
import {
  Award,
  CheckCircle2,
  Coins,
  Crown,
  Flame,
  Gift,
  History,
  Share2,
  Sparkles,
  Store,
  Target,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { hapticResult, hapticTap, shareOnTelegram } from '../../lib/telegram.ts';
import { MiniAppView, RewardRedemptionRecord } from './types.ts';

interface RewardsOverviewPayload {
  pointsBalance: number;
  pointsLifetime: number;
  claimableCount: number;
  checkin: {
    todayDate: string;
    todayClaimed: boolean;
    currentStreakDay: number;
    nextClaimDay: number;
    schedule: Array<{
      day: number;
      points: number;
      isMegaBonus: boolean;
      status: 'claimed' | 'available' | 'locked';
    }>;
  };
  missions: Array<{
    id: number;
    code: string;
    titleId: string;
    titleEn: string;
    descriptionId: string;
    descriptionEn: string;
    missionType: string;
    periodType: string;
    rewardPoints: number;
    currentValue: number;
    targetValue: number;
    progressPct: number;
    claimed: boolean;
    canClaim: boolean;
  }>;
  storeItems: Array<{
    id: number;
    code: string;
    titleId: string;
    titleEn: string;
    descriptionId: string;
    descriptionEn: string;
    rewardType: string;
    pointsCost: number;
    valueNumeric: string;
    durationDays: number;
  }>;
  activeBoosters: RewardRedemptionRecord[];
  pointHistory: Array<{
    id: number;
    direction: 'credit' | 'debit';
    points: number;
    balanceAfter: number;
    category: string;
    description: string;
    createdAt: string;
  }>;
}

export function RewardsCenterView({
  lang,
  referralCode,
  onNavigate,
  onUpdated,
}: {
  lang: Lang;
  referralCode: string;
  onNavigate: (view: MiniAppView) => void;
  onUpdated: () => void;
}) {
  const [data, setData] = useState<RewardsOverviewPayload | null>(null);
  const [tab, setTab] = useState<'missions' | 'store' | 'history'>('missions');
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const load = async () => {
    const res = await apiRequest<RewardsOverviewPayload>('/api/rewards');
    setData(res);
  };

  useEffect(() => {
    load().catch(() => {});
  }, []);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 3500);
  };

  const handleCheckin = async () => {
    if (!data || data.checkin.todayClaimed || busyKey) return;
    setBusyKey('checkin');
    hapticTap('medium');
    try {
      const res = await apiRequest<{ checkin: { pointsAwarded: number; streakDay: number }; overview: RewardsOverviewPayload }>(
        '/api/rewards/checkin',
        { method: 'POST' }
      );
      hapticResult('success');
      setData(res.overview);
      onUpdated();
      showToast(
        'ok',
        lang === 'id'
          ? `Check-in Hari #${res.checkin.streakDay} berhasil! +${res.checkin.pointsAwarded} Poin.`
          : `Day #${res.checkin.streakDay} check-in claimed! +${res.checkin.pointsAwarded} Pts.`
      );
    } catch (err) {
      hapticResult('error');
      showToast('err', err instanceof Error ? err.message : 'Check-in failed');
    } finally {
      setBusyKey(null);
    }
  };

  const handleShareMission = async (code: string) => {
    hapticTap('medium');
    const shareUrl = `${window.location.origin}/?ref=${encodeURIComponent(referralCode)}`;
    shareOnTelegram(
      shareUrl,
      'Gabung Juragan FX sekarang untuk cashback rebate Exness & HFM transparan!'
    );
    setBusyKey(`share:${code}`);
    try {
      const res = await apiRequest<{ overview: RewardsOverviewPayload }>(
        `/api/rewards/missions/${encodeURIComponent(code)}/track-share`,
        { method: 'POST' }
      );
      setData(res.overview);
      hapticResult('success');
      showToast(
        'ok',
        lang === 'id'
          ? 'Bagikan link tercatat! Silakan tekan "Klaim Poin".'
          : 'Share recorded! Tap "Claim Points" now.'
      );
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Failed to track share');
    } finally {
      setBusyKey(null);
    }
  };

  const handleClaimMission = async (code: string) => {
    if (busyKey) return;
    setBusyKey(`claim:${code}`);
    hapticTap('medium');
    try {
      const res = await apiRequest<{ claimedPoints: number; overview: RewardsOverviewPayload }>(
        `/api/rewards/missions/${encodeURIComponent(code)}/claim`,
        { method: 'POST' }
      );
      hapticResult('success');
      setData(res.overview);
      onUpdated();
      showToast(
        'ok',
        lang === 'id'
          ? `Misi selesai! +${res.claimedPoints} Poin ditambahkan.`
          : `Mission claimed! +${res.claimedPoints} Points credited.`
      );
    } catch (err) {
      hapticResult('error');
      showToast('err', err instanceof Error ? err.message : 'Claim failed');
    } finally {
      setBusyKey(null);
    }
  };

  const handleRedeem = async (itemId: number, title: string) => {
    if (busyKey) return;
    setBusyKey(`redeem:${itemId}`);
    hapticTap('heavy');
    try {
      const res = await apiRequest<{ overview: RewardsOverviewPayload }>('/api/rewards/store/redeem', {
        method: 'POST',
        body: JSON.stringify({ itemId }),
      });
      hapticResult('success');
      setData(res.overview);
      onUpdated();
      showToast(
        'ok',
        lang === 'id' ? `Berhasil menukar: ${title}` : `Successfully redeemed: ${title}`
      );
    } catch (err) {
      hapticResult('error');
      showToast('err', err instanceof Error ? err.message : 'Redemption failed');
    } finally {
      setBusyKey(null);
    }
  };

  if (!data) {
    return (
      <div className="space-y-4">
        <div className="h-32 rounded-2xl jfx-skeleton" />
        <div className="h-44 rounded-2xl jfx-skeleton" />
        <div className="h-48 rounded-2xl jfx-skeleton" />
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {toast && (
        <div
          className={`rounded-xl px-4 py-3 text-xs font-semibold border ${
            toast.type === 'ok'
              ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#10B981]'
              : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
          }`}
        >
          {toast.text}
        </div>
      )}

      {/* Points Balance Glass Card */}
      <div className="rounded-2xl jfx-glass-gold p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs text-[#94A3B8]">
              <Coins className="w-4 h-4 text-[#D4AF37]" />
              <span>{lang === 'id' ? 'Saldo Poin Reward' : 'Reward Points Balance'}</span>
            </div>
            <div className="text-3xl font-extrabold font-mono-num text-[#F8FAFC] mt-1 tabular-nums">
              {data.pointsBalance.toLocaleString()} <span className="text-sm text-[#D4AF37]">Pts</span>
            </div>
            <div className="text-[11px] text-[#94A3B8] mt-0.5 tabular-nums">
              {lang === 'id' ? 'Total perolehan seumur hidup:' : 'Lifetime earned:'}{' '}
              <span className="font-mono-num text-[#F8FAFC]">{data.pointsLifetime.toLocaleString()} Pts</span>
            </div>
          </div>

          <button
            onClick={() => {
              hapticTap();
              setTab('store');
            }}
            className="px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold flex items-center gap-1.5 shrink-0 jfx-shimmer"
          >
            <Store className="w-3.5 h-3.5" />
            <span>{lang === 'id' ? 'Tukar Poin' : 'Redeem'}</span>
          </button>
        </div>

        {/* Active Boosters / Vouchers */}
        {data.activeBoosters.length > 0 && (
          <div className="pt-3 border-t border-white/10 flex flex-wrap gap-2">
            {data.activeBoosters.map((b) => (
              <div
                key={b.id}
                className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#10B981]/15 border border-[#10B981]/40 text-[11px] text-[#10B981] font-semibold tabular-nums"
              >
                <Zap className="w-3.5 h-3.5" />
                <span>
                  {b.rewardType === 'cashback_booster'
                    ? `Cashback Booster +${Number(b.valueNumeric).toFixed(0)}%`
                    : 'VIP AI Signal Pass'}
                </span>
                {b.expiresAt && (
                  <span className="text-[10px] text-[#94A3B8]">
                    · s/d {new Date(b.expiresAt).toLocaleDateString()}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 7-Day Daily Check-In Streak */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[#D4AF37]/15 border border-[#D4AF37]/40 flex items-center justify-center text-[#D4AF37]">
              <Flame className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#F8FAFC]">
                {lang === 'id' ? 'Daily Check-In Streak 7 Hari' : '7-Day Daily Check-In Streak'}
              </h3>
              <p className="text-[11px] text-[#94A3B8] tabular-nums">
                {lang === 'id'
                  ? `Streak saat ini: Hari ke-${data.checkin.currentStreakDay || 0} · Bonus besar Hari ke-7!`
                  : `Current streak: Day ${data.checkin.currentStreakDay || 0} · Mega bonus on Day 7!`}
              </p>
            </div>
          </div>

          {!data.checkin.todayClaimed ? (
            <button
              onClick={handleCheckin}
              disabled={busyKey === 'checkin'}
              className="relative px-3.5 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold shrink-0 jfx-badge-pulse disabled:opacity-50"
            >
              {busyKey === 'checkin'
                ? '...'
                : lang === 'id'
                ? 'Klaim Hari Ini'
                : 'Claim Today'}
            </button>
          ) : (
            <span className="px-3 py-1.5 rounded-xl bg-[#10B981]/15 border border-[#10B981]/30 text-[#10B981] text-[11px] font-semibold inline-flex items-center gap-1 shrink-0">
              <CheckCircle2 className="w-3.5 h-3.5" />
              <span>{lang === 'id' ? 'Sudah Diklaim' : 'Claimed'}</span>
            </span>
          )}
        </div>

        <div className="grid grid-cols-7 gap-1.5">
          {data.checkin.schedule.map((slot) => {
            const isClaimed = slot.status === 'claimed';
            const isAvail = slot.status === 'available';
            return (
              <div
                key={slot.day}
                onClick={() => isAvail && handleCheckin()}
                className={`rounded-xl p-2 text-center border transition-all flex flex-col items-center justify-between min-h-[72px] ${
                  isAvail
                    ? 'cursor-pointer bg-[#D4AF37]/20 border-[#D4AF37] shadow-[0_0_16px_-4px_rgba(212,175,55,0.45)]'
                    : isClaimed
                    ? 'bg-[#10B981]/12 border-[#10B981]/40'
                    : slot.isMegaBonus
                    ? 'bg-[#2B2210]/70 border-[#D4AF37]/40'
                    : 'bg-[#080D15]/70 border-slate-800'
                }`}
              >
                <span className="text-[10px] font-semibold text-[#94A3B8]">H{slot.day}</span>
                {isClaimed ? (
                  <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
                ) : slot.isMegaBonus ? (
                  <Sparkles className="w-4 h-4 text-[#F3D97E]" />
                ) : (
                  <Gift className={`w-4 h-4 ${isAvail ? 'text-[#F3D97E]' : 'text-[#94A3B8]'}`} />
                )}
                <span
                  className={`text-[11px] font-mono-num font-bold tabular-nums ${
                    isClaimed ? 'text-[#10B981]' : isAvail || slot.isMegaBonus ? 'text-[#F3D97E]' : 'text-[#F8FAFC]'
                  }`}
                >
                  +{slot.points}
                </span>
              </div>
            );
          })}
        </div>
      </div>

      {/* Sub-navigation Tabs */}
      <div className="grid grid-cols-3 gap-1.5 p-1 rounded-xl bg-[#0B111C] border border-slate-800/80">
        {(
          [
            ['missions', lang === 'id' ? 'Misi Harian' : 'Missions', <Target className="w-3.5 h-3.5" />],
            ['store', lang === 'id' ? 'Reward Store' : 'Reward Store', <Store className="w-3.5 h-3.5" />],
            ['history', lang === 'id' ? 'Riwayat Poin' : 'Points Log', <History className="w-3.5 h-3.5" />],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            onClick={() => {
              hapticTap();
              setTab(id);
            }}
            className={`py-2 px-2 rounded-lg text-xs font-semibold flex items-center justify-center gap-1.5 transition-colors ${
              tab === id ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
            }`}
          >
            {icon}
            <span>{label}</span>
          </button>
        ))}
      </div>

      {/* Interactive Missions List */}
      {tab === 'missions' && (
        <div className="space-y-3 jfx-tab-enter">
          {data.missions.map((m) => (
            <div
              key={m.id}
              className={`rounded-2xl p-4 space-y-3 ${
                m.canClaim ? 'jfx-glass-gold' : 'jfx-glass'
              }`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-sm font-bold text-[#F8FAFC]">
                      {lang === 'id' ? m.titleId : m.titleEn}
                    </h4>
                    <span className="px-2 py-0.5 rounded-md bg-[#080D15]/80 border border-slate-700 text-[10px] uppercase text-[#94A3B8]">
                      {m.periodType === 'weekly'
                        ? lang === 'id'
                          ? 'Mingguan'
                          : 'Weekly'
                        : m.periodType === 'monthly'
                        ? lang === 'id'
                          ? 'Bulanan'
                          : 'Monthly'
                        : lang === 'id'
                        ? 'Sekali'
                        : 'One-Time'}
                    </span>
                  </div>
                  <p className="text-xs text-[#94A3B8]">
                    {lang === 'id' ? m.descriptionId : m.descriptionEn}
                  </p>
                </div>

                <div className="px-2.5 py-1 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-xs font-mono-num font-bold text-[#F3D97E] shrink-0 tabular-nums">
                  +{m.rewardPoints} Pts
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[#94A3B8] tabular-nums">
                  <span>{lang === 'id' ? 'Progres' : 'Progress'}</span>
                  <span className="font-mono-num font-semibold text-[#F8FAFC]">
                    {Number(m.currentValue).toFixed(m.missionType === 'trading_volume' ? 2 : 0)} /{' '}
                    {Number(m.targetValue).toFixed(m.missionType === 'trading_volume' ? 2 : 0)} ({m.progressPct}%)
                  </span>
                </div>
                <div className="h-2 rounded-full bg-slate-800 overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      m.claimed
                        ? 'bg-[#10B981]'
                        : 'bg-gradient-to-r from-[#B8891F] via-[#D4AF37] to-[#F3D97E]'
                    }`}
                    style={{ width: `${m.progressPct}%` }}
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-2 pt-1">
                {m.claimed ? (
                  <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#10B981]">
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{lang === 'id' ? 'Poin Diklaim' : 'Claimed'}</span>
                  </span>
                ) : m.canClaim ? (
                  <button
                    onClick={() => handleClaimMission(m.code)}
                    disabled={busyKey === `claim:${m.code}`}
                    className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold flex items-center gap-1.5 jfx-badge-pulse disabled:opacity-50"
                  >
                    <Award className="w-3.5 h-3.5" />
                    <span>{lang === 'id' ? 'Klaim Poin' : 'Claim Points'}</span>
                  </button>
                ) : m.missionType === 'share_app' ? (
                  <button
                    onClick={() => handleShareMission(m.code)}
                    disabled={busyKey === `share:${m.code}`}
                    className="px-3.5 py-2 rounded-xl bg-[#080D15]/80 border border-[#D4AF37]/50 text-[#D4AF37] text-xs font-bold flex items-center gap-1.5"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>{lang === 'id' ? 'Bagikan ke Telegram' : 'Share to Telegram'}</span>
                  </button>
                ) : m.missionType === 'link_first_account' ? (
                  <button
                    onClick={() => {
                      hapticTap();
                      onNavigate('accounts');
                    }}
                    className="px-3.5 py-2 rounded-xl bg-[#080D15]/80 border border-slate-700 text-[#F8FAFC] text-xs font-semibold"
                  >
                    {lang === 'id' ? 'Tautkan Akun →' : 'Link Account →'}
                  </button>
                ) : m.missionType === 'invite_referral' ? (
                  <button
                    onClick={() => {
                      hapticTap();
                      onNavigate('referral');
                    }}
                    className="px-3.5 py-2 rounded-xl bg-[#080D15]/80 border border-slate-700 text-[#F8FAFC] text-xs font-semibold"
                  >
                    {lang === 'id' ? 'Undang Teman →' : 'Invite Friends →'}
                  </button>
                ) : (
                  <span className="text-[11px] text-[#94A3B8]">
                    {lang === 'id' ? 'Trading aktif otomatis terhitung' : 'Active verified lots auto-track'}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Reward Store */}
      {tab === 'store' && (
        <div className="space-y-3 jfx-tab-enter">
          {data.storeItems.map((item) => {
            const affordable = data.pointsBalance >= item.pointsCost;
            const title = lang === 'id' ? item.titleId : item.titleEn;
            return (
              <div key={item.id} className="rounded-2xl jfx-glass p-4 flex items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    {item.rewardType === 'cashback_booster' ? (
                      <Zap className="w-4 h-4 text-[#D4AF37] shrink-0" />
                    ) : item.rewardType === 'vip_signal_voucher' ? (
                      <Crown className="w-4 h-4 text-[#F3D97E] shrink-0" />
                    ) : (
                      <Coins className="w-4 h-4 text-[#10B981] shrink-0" />
                    )}
                    <h4 className="text-sm font-bold text-[#F8FAFC] truncate">{title}</h4>
                  </div>
                  <p className="text-xs text-[#94A3B8]">
                    {lang === 'id' ? item.descriptionId : item.descriptionEn}
                  </p>
                  <div className="text-[11px] font-mono-num text-[#D4AF37] font-semibold tabular-nums">
                    {item.pointsCost.toLocaleString()} Pts
                    {item.durationDays > 0 && ` · ${item.durationDays} ${lang === 'id' ? 'Hari' : 'Days'}`}
                  </div>
                </div>

                <button
                  onClick={() => handleRedeem(item.id, title)}
                  disabled={!affordable || busyKey === `redeem:${item.id}`}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 transition-colors ${
                    affordable
                      ? 'bg-[#D4AF37] text-[#080D15] hover:bg-[#E5C76B]'
                      : 'bg-slate-800 text-[#94A3B8] opacity-60 cursor-not-allowed'
                  }`}
                >
                  {busyKey === `redeem:${item.id}`
                    ? '...'
                    : affordable
                    ? lang === 'id'
                      ? 'Tukar'
                      : 'Redeem'
                    : lang === 'id'
                    ? 'Poin Kurang'
                    : 'Need Pts'}
                </button>
              </div>
            );
          })}
        </div>
      )}

      {/* Points History */}
      {tab === 'history' && (
        <div className="rounded-2xl jfx-glass divide-y divide-slate-800/80 jfx-tab-enter">
          {data.pointHistory.length === 0 ? (
            <p className="p-6 text-center text-xs text-[#94A3B8]">
              {lang === 'id'
                ? 'Belum ada riwayat poin. Mulai dengan Daily Check-In di atas!'
                : 'No points history yet. Start with your Daily Check-In above!'}
            </p>
          ) : (
            data.pointHistory.map((tx) => (
              <div key={tx.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="font-semibold text-[#F8FAFC] truncate">{tx.description}</div>
                  <div className="text-[11px] text-[#94A3B8] mt-0.5">
                    {tx.category} · {new Date(tx.createdAt).toLocaleString()}
                  </div>
                </div>
                <div className="text-right font-mono-num shrink-0 tabular-nums">
                  <div
                    className={`font-bold ${
                      tx.direction === 'credit' ? 'text-[#10B981]' : 'text-[#EF4444]'
                    }`}
                  >
                    {tx.direction === 'credit' ? '+' : '-'}
                    {tx.points} Pts
                  </div>
                  <div className="text-[10px] text-[#94A3B8]">Bal {tx.balanceAfter}</div>
                </div>
              </div>
            ))
          )}
        </div>
      )}
    </div>
  );
}
