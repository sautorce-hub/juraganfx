import React, { useEffect, useState } from 'react';
import {
  Award,
  BookOpen,
  Calendar,
  CheckCircle2,
  Coins,
  Crown,
  Flame,
  Gift,
  HelpCircle,
  History,
  Info,
  RotateCcw,
  Share2,
  Sparkles,
  Store,
  Target,
  X,
  Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { hapticResult, hapticTap, shareOnTelegram } from '../../lib/telegram.ts';
import { MiniAppView, RewardRedemptionRecord, VipUpgradeOptionsPayload } from './types.ts';

interface RewardsOverviewPayload {
  pointsBalance: number;
  pointsLifetime: number;
  cashConversionEnabled?: boolean;
  claimableCount: number;
  checkin: {
    todayDate: string;
    monthKey?: string;
    todayClaimed: boolean;
    currentStreakDay: number;
    nextClaimDay: number;
    schedule: Array<{
      day: number;
      points: number;
      isMegaBonus: boolean;
      status: 'claimed' | 'available' | 'locked';
    }>;
    monthlyCalendar?: Array<{
      day: number;
      date: string;
      claimed: boolean;
      isToday: boolean;
      pointsAwarded: number;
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
    category?: string;
    titleId: string;
    titleEn: string;
    descriptionId: string;
    descriptionEn: string;
    rewardType: string;
    pointsCost: number;
    valueNumeric: string;
    durationDays: number;
    stockRemaining?: number | null;
    minMembershipTier?: string;
  }>;
  activeBoosters: RewardRedemptionRecord[];
  recentRedemptions?: Array<
    RewardRedemptionRecord & {
      notes?: string | null;
      refundedPoints?: number;
      createdAt?: string;
    }
  >;
  pointHistory: Array<{
    id: number;
    direction: 'credit' | 'debit';
    points: number;
    balanceAfter: number;
    category: string;
    description: string;
    createdAt: string;
  }>;
  achievements?: Array<{
    id: number;
    code: string;
    titleId: string;
    titleEn: string;
    badgeColor: string;
    unlocked: boolean;
  }>;
  quizzes?: Array<{
    id: number;
    slug: string;
    titleId: string;
    titleEn: string;
    passingScorePct: number;
    rewardPoints: number;
    minMembershipTier: string;
    questionCount: number;
    passed: boolean;
    bestScore: number;
    questions: Array<{
      id: string;
      questionId: string;
      questionEn: string;
      optionsId: string[];
      optionsEn: string[];
    }>;
  }>;
}

export function RewardsCenterView({
  lang,
  referralCode,
  membershipTierName,
  membershipStatus,
  brokerConnected,
  onNavigate,
  onUpdated,
}: {
  lang: Lang;
  referralCode: string;
  membershipTierName?: string | null;
  membershipStatus?: 'active' | 'inactive' | 'expired';
  brokerConnected?: boolean;
  onNavigate: (view: MiniAppView) => void;
  onUpdated: () => void;
}) {
  const [data, setData] = useState<RewardsOverviewPayload | null>(null);
  const [tab, setTab] = useState<'missions' | 'quizzes' | 'store' | 'history'>('missions');
  const [storeCategory, setStoreCategory] = useState<string>('all');
  const [showCalendar, setShowCalendar] = useState(false);
  const [activeQuiz, setActiveQuiz] = useState<NonNullable<RewardsOverviewPayload['quizzes']>[number] | null>(null);
  const [quizAnswers, setQuizAnswers] = useState<Record<number, number>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [gateError, setGateError] = useState<string | null>(null);
  const [upgradeOptions, setUpgradeOptions] = useState<VipUpgradeOptionsPayload | null>(null);
  const [creatingTierOrder, setCreatingTierOrder] = useState<string | null>(null);

  const load = async () => {
    const res = await apiRequest<RewardsOverviewPayload>('/api/rewards');
    setGateError(null);
    setData(res);
  };

  useEffect(() => {
    load().catch(async (err) => {
      setGateError(
        err instanceof Error
          ? err.message
          : 'Daftar lewat link IB dan hubungkan akun broker terverifikasi untuk membuka Misi, Daily Check-In, dan Reward Store.'
      );
      try {
        const upg = await apiRequest<VipUpgradeOptionsPayload>('/api/vip/upgrade-options');
        setUpgradeOptions(upg);
      } catch {
        // Ignore if preview or unavailable
      }
    });
  }, []);

  const showToast = (type: 'ok' | 'err', text: string) => {
    setToast({ type, text });
    setTimeout(() => setToast(null), 4000);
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
    const shareUrl = `https://t.me/juraganfxvip_bot/app?startapp=ref_${encodeURIComponent(referralCode)}`;
    shareOnTelegram(
      shareUrl,
      'Gabung Juragan FX sekarang untuk cashback rebate Exness transparan!'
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

  const handleCancelRedemption = async (redemptionId: number) => {
    if (busyKey) return;
    setBusyKey(`cancel:${redemptionId}`);
    try {
      await apiRequest(`/api/rewards/redemptions/${redemptionId}/cancel`, { method: 'POST' });
      hapticResult('success');
      await load();
      onUpdated();
      showToast(
        'ok',
        lang === 'id' ? 'Penukaran dibatalkan & poin dikembalikan.' : 'Redemption cancelled & points refunded.'
      );
    } catch (err) {
      hapticResult('error');
      showToast('err', err instanceof Error ? err.message : 'Cancellation failed');
    } finally {
      setBusyKey(null);
    }
  };

  const handleSubmitQuiz = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeQuiz || busyKey) return;
    if (activeQuiz.questions.some((_, i) => quizAnswers[i] === undefined)) {
      showToast('err', lang === 'id' ? 'Jawab semua soal dulu sebelum mengirim.' : 'Answer every question first.');
      return;
    }
    const ordered = activeQuiz.questions.map((_, i) => quizAnswers[i]);
    setBusyKey(`quiz:${activeQuiz.id}`);
    try {
      const raw = await apiRequest<{ attempt: { passed: boolean; scorePct: number; pointsAwarded: number } }>(
        `/api/rewards/quizzes/${activeQuiz.id}/submit`,
        { method: 'POST', body: JSON.stringify({ answers: ordered }) }
      );
      const res = raw.attempt;
      hapticResult(res.passed ? 'success' : 'error');
      setActiveQuiz(null);
      setQuizAnswers({});
      await load();
      onUpdated();
      showToast(
        res.passed ? 'ok' : 'err',
        res.passed
          ? lang === 'id'
            ? `Lulus Kuis (${res.scorePct}%)! +${res.pointsAwarded} JFX Poin.`
            : `Quiz Passed (${res.scorePct}%)! +${res.pointsAwarded} JFX Pts.`
          : lang === 'id'
          ? `Skor ${res.scorePct}% (minimal ${activeQuiz.passingScorePct}%). Coba lagi!`
          : `Score ${res.scorePct}% (min ${activeQuiz.passingScorePct}%). Try again!`
      );
    } catch (err) {
      showToast('err', err instanceof Error ? err.message : 'Quiz submission failed');
    } finally {
      setBusyKey(null);
    }
  };

  if (gateError) {
    const isExpired = membershipStatus === 'expired' || upgradeOptions?.membershipStatus === 'expired';
    const brokerOk = Boolean(brokerConnected ?? upgradeOptions?.brokerConnected);
    const ibOk = Boolean(upgradeOptions?.ibVerified);
    return (
      <div className="space-y-4">
        {toast && (
          <div className="rounded-xl px-4 py-3 text-xs font-semibold border bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]">
            {toast.text}
          </div>
        )}

        <div className="rounded-2xl jfx-glass-gold border border-[#F97316]/40 p-5 space-y-3 text-xs">
          {gateError && <p className="text-[#FCA5A5]">{gateError}</p>}
          <div className="flex flex-wrap items-center gap-1.5 text-[10px] font-bold">
            <span className="px-2 py-0.5 rounded-md border border-[#F97316]/40 bg-[#F97316]/10 text-[#FFB25E]">
              Membership: {isExpired ? (lang === 'id' ? 'Kedaluwarsa' : 'Expired') : lang === 'id' ? 'Belum Aktif' : 'Inactive'}
            </span>
            <span className="px-2 py-0.5 rounded-md border border-[#3A2E22] bg-[#0A0908] text-[#B8A99A]">
              Broker: {brokerOk ? (lang === 'id' ? 'Terhubung' : 'Connected') : lang === 'id' ? 'Belum Terhubung' : 'Not Connected'}
            </span>
            <span className="px-2 py-0.5 rounded-md border border-[#3A2E22] bg-[#0A0908] text-[#B8A99A]">
              IB: {ibOk ? (lang === 'id' ? 'Terverifikasi' : 'Verified') : lang === 'id' ? 'Belum Terverifikasi' : 'Unverified'}
            </span>
          </div>

          <h3 className="text-base font-bold text-[#FFF8F0]">
            {isExpired
              ? lang === 'id'
                ? 'Aktifkan Membership VIP via IB untuk Membuka Misi, Check-In & Reward Store'
                : 'Activate VIP Membership via IB to Unlock Missions, Check-In & Reward Store'
              : lang === 'id'
              ? 'Aktifkan Membership VIP via Pendaftaran IB'
              : 'Activate VIP Membership via IB Registration'}
          </h3>
          <p className="text-[#EDE4D8] leading-relaxed">
            {lang === 'id'
              ? 'Setelah akun broker IB Anda terverifikasi, Daily Check-In, Misi Harian & Mingguan, Kuis Akademi, dan penukaran booster/voucher di Reward Store langsung aktif sesuai tier volume lot Anda.'
              : 'Once your IB broker account is verified, Daily Check-In, Daily/Weekly Missions, Academy Quizzes, and Reward Store boosters/vouchers unlock according to your lot-volume tier.'}
          </p>

          <div className="grid grid-cols-3 gap-2 pt-1 text-[11px]">
            <div className="rounded-xl bg-[#0A0908]/80 border border-[#241C15] p-2.5">
              <Calendar className="w-4 h-4 text-[#F97316] mb-1" />
              <div className="font-bold text-[#FFF8F0]">Daily Check-In</div>
              <div className="text-[10px] text-[#B8A99A]">+10 s/d +100 Pts/hari</div>
            </div>
            <div className="rounded-xl bg-[#0A0908]/80 border border-[#241C15] p-2.5">
              <Target className="w-4 h-4 text-[#10B981] mb-1" />
              <div className="font-bold text-[#FFF8F0]">{lang === 'id' ? 'Misi & Kuis' : 'Missions & Quiz'}</div>
              <div className="text-[10px] text-[#B8A99A]">+100 s/d +250 Pts</div>
            </div>
            <div className="rounded-xl bg-[#0A0908]/80 border border-[#241C15] p-2.5">
              <Store className="w-4 h-4 text-orange-400 mb-1" />
              <div className="font-bold text-[#FFF8F0]">Reward Store</div>
              <div className="text-[10px] text-[#B8A99A]">{lang === 'id' ? 'Booster & Voucher' : 'Boosters & Vouchers'}</div>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-1">
            <button
              onClick={() => onNavigate('onboarding')}
              className="px-4 py-2 rounded-xl bg-gradient-to-r from-[#F97316] to-[#EA580C] text-[#050505] font-bold"
            >
              {isExpired
                ? lang === 'id'
                  ? 'Daftar IB / Hubungkan Broker'
                  : 'Register IB / Connect Broker'
                : lang === 'id'
                ? 'Lihat Semua Tier VIP'
                : 'View All VIP Tiers'}
            </button>
            <button
              onClick={() => onNavigate('onboarding')}
              className="px-3.5 py-2 rounded-xl bg-[#0A0908] border border-[#3A2E22] text-[#EDE4D8] font-semibold"
            >
              {lang === 'id' ? 'Atau Hubungkan Broker (Opsional)' : 'Or Connect Broker (Optional)'}
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-4">
        <div className="h-32 rounded-2xl jfx-skeleton" />
        <div className="h-44 rounded-2xl jfx-skeleton" />
        <div className="h-48 rounded-2xl jfx-skeleton" />
      </div>
    );
  }

  const storeCategories = ['all', ...Array.from(new Set(data.storeItems.map((s) => s.category || 'booster')))];
  const filteredStore = data.storeItems.filter(
    (item) => storeCategory === 'all' || (item.category || 'booster') === storeCategory
  );
  const unlockedBadgesCount = (data.achievements || []).filter((a) => a.unlocked).length;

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

      {/* Active Membership & Broker Status Strip */}
      <div className="flex flex-wrap items-center gap-2 text-[11px]">
        <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-[#10B981]/15 border border-[#10B981]/40 text-[#6EE7B7] font-semibold">
          <CheckCircle2 className="w-3.5 h-3.5" />
          <span>
            {lang === 'id'
              ? `Membership: Aktif${membershipTierName && membershipTierName !== 'Unverified' ? ` (${membershipTierName})` : ''}`
              : `Membership: Active${membershipTierName && membershipTierName !== 'Unverified' ? ` (${membershipTierName})` : ''}`}
          </span>
        </span>
        {brokerConnected !== undefined && (
          <span
            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border font-medium ${
              brokerConnected
                ? 'bg-orange-500/15 border-orange-400/35 text-orange-200'
                : 'bg-[#0D0B09] border-[#3A2E22] text-[#B8A99A]'
            }`}
          >
            {brokerConnected
              ? lang === 'id'
                ? 'Broker: Terhubung'
                : 'Broker: Connected'
              : lang === 'id'
              ? 'Broker: Belum Terhubung (Opsional)'
              : 'Broker: Not Connected (Optional)'}
          </span>
        )}
      </div>

      {/* Points Balance Glass Card */}
      <div className="rounded-2xl jfx-glass-gold p-5 space-y-4">
        <div className="flex items-start justify-between gap-4">
          <div>
            <div className="inline-flex items-center gap-1.5 text-xs text-[#B8A99A]">
              <Coins className="w-4 h-4 text-[#F97316]" />
              <span>{lang === 'id' ? 'Saldo JFX Points' : 'JFX Points Balance'}</span>
            </div>
            <div className="text-3xl font-extrabold font-mono-num text-[#FFF8F0] mt-1 tabular-nums">
              {data.pointsBalance.toLocaleString()} <span className="text-sm text-[#F97316]">Pts</span>
            </div>
            <div className="text-[11px] text-[#B8A99A] mt-0.5 tabular-nums">
              {lang === 'id' ? 'Total perolehan:' : 'Lifetime:'}{' '}
              <span className="font-mono-num text-[#FFF8F0]">{data.pointsLifetime.toLocaleString()} Pts</span>
              {' · '}
              <button
                onClick={() => onNavigate('badges')}
                className="text-[#FFB25E] hover:underline font-semibold"
              >
                {unlockedBadgesCount}/{(data.achievements || []).length} {lang === 'id' ? 'Lencana' : 'Badges'}
              </button>
            </div>
          </div>

          <button
            onClick={() => {
              hapticTap();
              setTab('store');
            }}
            className="px-3.5 py-2 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold flex items-center gap-1.5 shrink-0 jfx-shimmer"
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
                    : b.rewardType === 'temporary_vip'
                    ? 'Temporary VIP Pass'
                    : b.rewardType === 'journal_upgrade'
                    ? 'Smart Journal Trial'
                    : b.rewardType === 'educational_resource' ? 'Modul Edukasi' : b.rewardType === 'template_pack' ? 'Template Trading' : 'Reward Aktif'}
                </span>
                {b.expiresAt && (
                  <span className="text-[10px] text-[#B8A99A]">
                    · s/d {new Date(b.expiresAt).toLocaleDateString()}
                  </span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      {/* 7-Day Streak + Monthly Attendance Calendar Toggle */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <div className="w-8 h-8 rounded-xl bg-[#F97316]/15 border border-[#F97316]/40 flex items-center justify-center text-[#F97316]">
              <Flame className="w-4 h-4" />
            </div>
            <div>
              <h3 className="text-sm font-bold text-[#FFF8F0]">
                {lang === 'id' ? 'Daily Check-In Streak 7 Hari' : '7-Day Daily Check-In Streak'}
              </h3>
              <p className="text-[11px] text-[#B8A99A] tabular-nums">
                {lang === 'id'
                  ? `Streak: Hari ke-${data.checkin.currentStreakDay || 0} · Bonus Hari ke-7`
                  : `Streak: Day ${data.checkin.currentStreakDay || 0} · Mega bonus Day 7`}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {data.checkin.monthlyCalendar && (
              <button
                onClick={() => setShowCalendar((s) => !s)}
                className="p-2 rounded-xl bg-[#0A0908] border border-[#3A2E22] text-[#B8A99A] hover:text-[#FFB25E]"
                title="Monthly Calendar"
              >
                <Calendar className="w-4 h-4" />
              </button>
            )}
            {!data.checkin.todayClaimed ? (
              <button
                onClick={handleCheckin}
                disabled={busyKey === 'checkin'}
                className="relative px-3.5 py-2 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold shrink-0 jfx-badge-pulse disabled:opacity-50"
              >
                {busyKey === 'checkin' ? '...' : lang === 'id' ? 'Klaim' : 'Claim'}
              </button>
            ) : (
              <span className="px-3 py-1.5 rounded-xl bg-[#10B981]/15 border border-[#10B981]/30 text-[#10B981] text-[11px] font-semibold inline-flex items-center gap-1 shrink-0">
                <CheckCircle2 className="w-3.5 h-3.5" />
                <span>{lang === 'id' ? 'Diklaim' : 'Claimed'}</span>
              </span>
            )}
          </div>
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
                    ? 'cursor-pointer bg-[#F97316]/20 border-[#F97316] shadow-[0_0_16px_-4px_rgba(212,175,55,0.45)]'
                    : isClaimed
                    ? 'bg-[#10B981]/12 border-[#10B981]/40'
                    : slot.isMegaBonus
                    ? 'bg-[#2B2210]/70 border-[#F97316]/40'
                    : 'bg-[#0A0908]/70 border-[#241C15]'
                }`}
              >
                <span className="text-[10px] font-semibold text-[#B8A99A]">H{slot.day}</span>
                {isClaimed ? (
                  <CheckCircle2 className="w-4 h-4 text-[#10B981]" />
                ) : slot.isMegaBonus ? (
                  <Sparkles className="w-4 h-4 text-[#FFB25E]" />
                ) : (
                  <Gift className={`w-4 h-4 ${isAvail ? 'text-[#FFB25E]' : 'text-[#B8A99A]'}`} />
                )}
                <span
                  className={`text-[11px] font-mono-num font-bold tabular-nums ${
                    isClaimed ? 'text-[#10B981]' : isAvail || slot.isMegaBonus ? 'text-[#FFB25E]' : 'text-[#FFF8F0]'
                  }`}
                >
                  +{slot.points}
                </span>
              </div>
            );
          })}
        </div>

        {showCalendar && data.checkin.monthlyCalendar && (
          <div className="pt-3 border-t border-[#241C15] space-y-2">
            <div className="flex items-center justify-between text-[11px] text-[#B8A99A]">
              <span>Kalender Kehadiran · {data.checkin.monthKey} (WIB)</span>
              <span>
                {data.checkin.monthlyCalendar.filter((d) => d.claimed).length} /{' '}
                {data.checkin.monthlyCalendar.length} hari
              </span>
            </div>
            <div className="grid grid-cols-7 gap-1">
              {data.checkin.monthlyCalendar.map((d) => (
                <div
                  key={d.date}
                  className={`rounded-lg py-1.5 text-center text-[10px] font-mono-num border ${
                    d.claimed
                      ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#10B981] font-bold'
                      : d.isToday
                      ? 'bg-[#F97316]/15 border-[#F97316] text-[#FFB25E]'
                      : 'bg-[#0A0908]/70 border-[#241C15]/80 text-[#B8A99A]'
                  }`}
                >
                  {d.day}
                </div>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Sub-navigation Tabs */}
      <div className="grid grid-cols-4 gap-1 p-1 rounded-xl bg-[#0D0B09] border border-[#241C15]/80">
        {(
          [
            ['missions', lang === 'id' ? 'Misi' : 'Missions', <Target className="w-3.5 h-3.5" />],
            ['quizzes', lang === 'id' ? 'Kuis' : 'Quizzes', <HelpCircle className="w-3.5 h-3.5" />],
            ['store', lang === 'id' ? 'Store' : 'Store', <Store className="w-3.5 h-3.5" />],
            ['history', lang === 'id' ? 'Riwayat' : 'Log', <History className="w-3.5 h-3.5" />],
          ] as const
        ).map(([id, label, icon]) => (
          <button
            key={id}
            onClick={() => {
              hapticTap();
              setTab(id);
            }}
            className={`py-2 px-1.5 rounded-lg text-[11px] font-semibold flex items-center justify-center gap-1 transition-colors ${
              tab === id ? 'bg-[#F97316] text-[#0A0908]' : 'text-[#B8A99A] hover:text-[#FFF8F0]'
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
          <div className="rounded-xl jfx-glass p-3 flex items-center justify-between gap-2 text-xs">
            <div className="flex items-center gap-2 text-[#B8A99A]">
              <BookOpen className="w-4 h-4 text-[#F97316] shrink-0" />
              <span>
                {lang === 'id'
                  ? 'Baca artikel Trading Academy sampai selesai untuk bonus JFX Points!'
                  : 'Complete Trading Academy articles to earn bonus JFX Points!'}
              </span>
            </div>
            <button
              onClick={() => onNavigate('academy')}
              className="px-2.5 py-1 rounded-lg bg-[#F97316]/15 border border-[#F97316]/40 text-[#FFB25E] font-bold shrink-0"
            >
              Academy →
            </button>
          </div>

          {data.missions.map((m) => (
            <div
              key={m.id}
              className={`rounded-2xl p-4 space-y-3 ${m.canClaim ? 'jfx-glass-gold' : 'jfx-glass'}`}
            >
              <div className="flex items-start justify-between gap-3">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2 flex-wrap">
                    <h4 className="text-sm font-bold text-[#FFF8F0]">
                      {lang === 'id' ? m.titleId : m.titleEn}
                    </h4>
                    <span className="px-2 py-0.5 rounded-md bg-[#0A0908]/80 border border-[#3A2E22] text-[10px] uppercase text-[#B8A99A]">
                      {m.periodType}
                    </span>
                  </div>
                  <p className="text-xs text-[#B8A99A]">{lang === 'id' ? m.descriptionId : m.descriptionEn}</p>
                </div>

                <div className="px-2.5 py-1 rounded-lg bg-[#F97316]/15 border border-[#F97316]/40 text-xs font-mono-num font-bold text-[#FFB25E] shrink-0 tabular-nums">
                  +{m.rewardPoints} Pts
                </div>
              </div>

              <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11px] text-[#B8A99A] tabular-nums">
                  <span>{lang === 'id' ? 'Progres' : 'Progress'}</span>
                  <span className="font-mono-num font-semibold text-[#FFF8F0]">
                    {Number(m.currentValue).toFixed(m.missionType === 'trading_volume' ? 2 : 0)} /{' '}
                    {Number(m.targetValue).toFixed(m.missionType === 'trading_volume' ? 2 : 0)} ({m.progressPct}%)
                  </span>
                </div>
                <div className="h-2 rounded-full bg-[#241C15] overflow-hidden">
                  <div
                    className={`h-full rounded-full transition-all duration-500 ${
                      m.claimed
                        ? 'bg-[#10B981]'
                        : 'bg-gradient-to-r from-[#EA580C] via-[#F97316] to-[#FFB25E]'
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
                    className="px-4 py-2 rounded-xl bg-[#F97316] text-[#0A0908] text-xs font-bold flex items-center gap-1.5 jfx-badge-pulse disabled:opacity-50"
                  >
                    <Award className="w-3.5 h-3.5" />
                    <span>{lang === 'id' ? 'Klaim Poin' : 'Claim Points'}</span>
                  </button>
                ) : m.missionType === 'share_app' ? (
                  <button
                    onClick={() => handleShareMission(m.code)}
                    disabled={busyKey === `share:${m.code}`}
                    className="px-3.5 py-2 rounded-xl bg-[#0A0908]/80 border border-[#F97316]/50 text-[#F97316] text-xs font-bold flex items-center gap-1.5"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>{lang === 'id' ? 'Bagikan ke Telegram' : 'Share to Telegram'}</span>
                  </button>
                ) : m.missionType === 'link_first_account' ? (
                  <button
                    onClick={() => onNavigate('accounts')}
                    className="px-3.5 py-2 rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] text-[#FFF8F0] text-xs font-semibold"
                  >
                    {lang === 'id' ? 'Tautkan Akun →' : 'Link Account →'}
                  </button>
                ) : m.missionType === 'invite_referral' ? (
                  <button
                    onClick={() => onNavigate('referral')}
                    className="px-3.5 py-2 rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] text-[#FFF8F0] text-xs font-semibold"
                  >
                    {lang === 'id' ? 'Undang Teman →' : 'Invite Friends →'}
                  </button>
                ) : m.missionType === 'complete_profile' ? (
                  <button onClick={() => onNavigate('profile')} className="px-3.5 py-2 rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] text-[#FFF8F0] text-xs font-semibold">
                    {lang === 'id' ? 'Lengkapi Profil →' : 'Complete Profile →'}
                  </button>
                ) : m.missionType === 'complete_quiz' ? (
                  <button onClick={() => setTab('quizzes')} className="px-3.5 py-2 rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] text-[#FFF8F0] text-xs font-semibold">
                    {lang === 'id' ? 'Kerjakan Kuis →' : 'Take Quiz →'}
                  </button>
                ) : m.missionType === 'journal_entries' ? (
                  <button onClick={() => onNavigate('journal')} className="px-3.5 py-2 rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] text-[#FFF8F0] text-xs font-semibold">
                    {lang === 'id' ? 'Buka Jurnal →' : 'Open Journal →'}
                  </button>
                ) : (
                  <span className="text-[11px] text-[#B8A99A]">
                    {lang === 'id' ? 'Trading aktif otomatis terhitung' : 'Active verified lots auto-track'}
                  </span>
                )}
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Educational Quizzes */}
      {tab === 'quizzes' && (
        <div className="space-y-3 jfx-tab-enter">
          {!data.quizzes || data.quizzes.length === 0 ? (
            <div className="rounded-2xl jfx-glass p-6 text-center text-xs text-[#B8A99A]">
              {lang === 'id' ? 'Belum ada kuis edukasi tersedia.' : 'No educational quizzes available yet.'}
            </div>
          ) : (
            data.quizzes.map((q) => (
              <div key={q.id} className="rounded-2xl jfx-glass p-4 flex items-center justify-between gap-3">
                <div className="space-y-1">
                  <div className="text-sm font-bold text-[#FFF8F0]">{lang === 'id' ? q.titleId : q.titleEn}</div>
                  <div className="text-[11px] text-[#B8A99A]">
                    {q.questionCount} soal · Lulus {q.passingScorePct}% · +{q.rewardPoints} JFX Pts
                  </div>
                  {q.bestScore > 0 && (
                    <div className="text-[11px] font-mono-num text-[#10B981]">
                      Best Score: {q.bestScore}% {q.passed ? '· PASSED' : ''}
                    </div>
                  )}
                </div>
                <button
                  onClick={() => {
                    setActiveQuiz(q);
                    setQuizAnswers({});
                  }}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 ${
                    q.passed
                      ? 'bg-[#10B981]/15 border border-[#10B981]/40 text-[#10B981]'
                      : 'bg-[#F97316] text-[#0A0908]'
                  }`}
                >
                  {q.passed ? (lang === 'id' ? 'Ulangi' : 'Retake') : lang === 'id' ? 'Mulai Kuis' : 'Start Quiz'}
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {/* Reward Store */}
      {tab === 'store' && (
        <div className="space-y-3 jfx-tab-enter">
          {!data.cashConversionEnabled && (
            <div className="rounded-xl jfx-glass p-3 flex items-start gap-2 text-[11px] text-[#B8A99A]">
              <Info className="w-4 h-4 text-[#F97316] shrink-0 mt-0.5" />
              <span>
                {lang === 'id'
                  ? 'JFX Points bersifat poin loyalitas non-tunai untuk voucher akses VIP, booster, edukasi, template jurnal & fitur platform.'
                  : 'JFX Points are strictly non-cash loyalty points redeemable for VIP access, boosters, education, templates, and platform perks.'}
              </span>
            </div>
          )}

          <div className="flex items-center gap-1.5 overflow-x-auto pb-1">
            {storeCategories.map((cat) => (
              <button
                key={cat}
                onClick={() => setStoreCategory(cat)}
                className={`px-2.5 py-1 rounded-lg text-[11px] font-medium capitalize whitespace-nowrap ${
                  storeCategory === cat ? 'bg-[#F97316] text-[#0A0908] font-bold' : 'bg-[#0A0908] text-[#B8A99A]'
                }`}
              >
                {cat.replace('_', ' ')}
              </button>
            ))}
          </div>

          {filteredStore.map((item) => {
            const affordable = data.pointsBalance >= item.pointsCost;
            const outOfStock = item.stockRemaining !== null && item.stockRemaining !== undefined && item.stockRemaining <= 0;
            const title = lang === 'id' ? item.titleId : item.titleEn;
            const needsBrokerForCashItem =
              (item.rewardType === 'wallet_usd' || item.rewardType === 'cashback_booster') &&
              brokerConnected === false;
            return (
              <div key={item.id} className="rounded-2xl jfx-glass p-4 flex items-center justify-between gap-4">
                <div className="space-y-1 min-w-0">
                  <div className="flex items-center gap-2">
                    {item.rewardType === 'cashback_booster' ? (
                      <Zap className="w-4 h-4 text-[#F97316] shrink-0" />
                    ) : item.rewardType.includes('vip') ? (
                      <Crown className="w-4 h-4 text-[#FFB25E] shrink-0" />
                    ) : (
                      <Coins className="w-4 h-4 text-[#10B981] shrink-0" />
                    )}
                    <h4 className="text-sm font-bold text-[#FFF8F0] truncate">{title}</h4>
                  </div>
                  <p className="text-xs text-[#B8A99A]">{lang === 'id' ? item.descriptionId : item.descriptionEn}</p>
                  <div className="text-[11px] font-mono-num text-[#F97316] font-semibold tabular-nums">
                    {item.pointsCost.toLocaleString()} Pts
                    {item.durationDays > 0 && ` · ${item.durationDays} ${lang === 'id' ? 'Hari' : 'Days'}`}
                    {item.minMembershipTier && item.minMembershipTier !== 'bronze' && ` · Min ${item.minMembershipTier.toUpperCase()}`}
                    {item.stockRemaining !== null && item.stockRemaining !== undefined && ` · Stok ${item.stockRemaining}`}
                  </div>
                  {needsBrokerForCashItem && (
                    <div className="text-[10px] text-amber-300/90">
                      {lang === 'id'
                        ? 'Penarikan dana/rebate broker memerlukan akun broker terhubung.'
                        : 'Broker rebate & cash withdrawal requires a connected broker account.'}
                    </div>
                  )}
                </div>

                <button
                  onClick={() => handleRedeem(item.id, title)}
                  disabled={!affordable || outOfStock || busyKey === `redeem:${item.id}`}
                  className={`px-3.5 py-2 rounded-xl text-xs font-bold shrink-0 transition-colors ${
                    affordable && !outOfStock
                      ? 'bg-[#F97316] text-[#0A0908] hover:bg-[#FFB25E]'
                      : 'bg-[#241C15] text-[#B8A99A] opacity-60 cursor-not-allowed'
                  }`}
                >
                  {busyKey === `redeem:${item.id}`
                    ? '...'
                    : outOfStock
                    ? lang === 'id'
                      ? 'Habis'
                      : 'Sold Out'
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

          {data.recentRedemptions?.some((r) => r.status === 'active' && (r.rewardType === 'educational_resource' || r.rewardType === 'template_pack')) && (
            <div className="rounded-2xl jfx-glass p-4 space-y-2 text-xs text-[#EDE4D8]">
              <h4 className="text-xs font-bold text-[#FFF8F0]">Materi & Template Terbuka</h4>
              {data.recentRedemptions.some((r) => r.status === 'active' && r.rewardType === 'educational_resource') && (
                <div className="space-y-1">
                  <p className="font-bold text-[#FFF8F0]">Modul Riset Price Action & Likuiditas</p>
                  <p>1. Struktur pasar M15: tandai swing high/low terakhir, bias hanya searah struktur. 2. Likuiditas: area stop di atas high/di bawah low sering disapu sebelum arah asli. 3. Entry hanya setelah konfirmasi candle M5 searah bias, bukan mengejar harga. 4. Risiko per trade maks 1% modal, SL di luar struktur, TP minimal 1:1. 5. Catat semua trade di Jurnal dan evaluasi mingguan.</p>
                </div>
              )}
              {data.recentRedemptions.some((r) => r.status === 'active' && r.rewardType === 'template_pack') && (
                <div className="space-y-1">
                  <p className="font-bold text-[#FFF8F0]">Template Rencana Trading Multi-Sesi</p>
                  <p>Checklist pre-trade: bias M15 jelas · level kunci ditandai · risiko dihitung · tidak ada berita berdampak tinggi 30 menit ke depan · emosi tenang. Evaluasi mingguan: total pips, kepatuhan rencana, kesalahan terbesar, 1 perbaikan minggu depan. Aturan drawdown: berhenti hari itu setelah -3R.</p>
                </div>
              )}
            </div>
          )}

          {data.recentRedemptions && data.recentRedemptions.length > 0 && (
            <div className="rounded-2xl jfx-glass p-4 space-y-2">
              <h4 className="text-xs font-bold text-[#FFF8F0]">
                {lang === 'id' ? 'Riwayat Penukaran Reward' : 'Recent Store Redemptions'}
              </h4>
              <div className="divide-y divide-[#241C15] text-xs">
                {data.recentRedemptions.map((r) => (
                  <div key={r.id} className="py-2 flex items-center justify-between gap-2">
                    <div>
                      <div className="font-semibold text-[#FFF8F0]">{r.rewardType}</div>
                      <div className="text-[11px] text-[#B8A99A] font-mono-num">
                        -{r.pointsSpent} Pts · <span className="uppercase text-[#F97316]">{r.status}</span>
                      </div>
                    </div>
                    {(r.status === 'active' || r.status === 'pending') && (
                      <button
                        onClick={() => handleCancelRedemption(r.id)}
                        disabled={busyKey === `cancel:${r.id}`}
                        className="px-2.5 py-1 rounded-lg bg-[#0A0908] border border-[#3A2E22] text-[11px] text-[#B8A99A] hover:text-[#EF4444] inline-flex items-center gap-1"
                      >
                        <RotateCcw className="w-3 h-3" />
                        <span>{lang === 'id' ? 'Batalkan' : 'Refund'}</span>
                      </button>
                    )}
                  </div>
                ))}
              </div>
            </div>
          )}
        </div>
      )}

      {/* Points History */}
      {tab === 'history' && (
        <div className="rounded-2xl jfx-glass divide-y divide-[#241C15]/80 jfx-tab-enter">
          {data.pointHistory.length === 0 ? (
            <p className="p-6 text-center text-xs text-[#B8A99A]">
              {lang === 'id'
                ? 'Belum ada riwayat poin. Mulai dengan Daily Check-In di atas!'
                : 'No points history yet. Start with your Daily Check-In above!'}
            </p>
          ) : (
            data.pointHistory.map((tx) => (
              <div key={tx.id} className="p-3.5 flex items-center justify-between gap-3 text-xs">
                <div className="min-w-0">
                  <div className="font-semibold text-[#FFF8F0] truncate">{tx.description}</div>
                  <div className="text-[11px] text-[#B8A99A] mt-0.5">
                    {tx.category} · {new Date(tx.createdAt).toLocaleString()}
                  </div>
                </div>
                <div className="text-right font-mono-num shrink-0 tabular-nums">
                  <div className={`font-bold ${tx.direction === 'credit' ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
                    {tx.direction === 'credit' ? '+' : '-'}
                    {tx.points} Pts
                  </div>
                  <div className="text-[10px] text-[#B8A99A]">Bal {tx.balanceAfter}</div>
                </div>
              </div>
            ))
          )}
        </div>
      )}

      {/* Quiz Modal */}
      {activeQuiz && (
        <div className="fixed inset-0 z-50 bg-black/80 backdrop-blur-sm flex items-center justify-center p-4">
          <form
            onSubmit={handleSubmitQuiz}
            className="w-full max-w-lg rounded-2xl bg-[#14110E] border border-[#F97316]/40 p-5 space-y-4 max-h-[88dvh] overflow-y-auto text-xs"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#FFF8F0]">
                  {lang === 'id' ? activeQuiz.titleId : activeQuiz.titleEn}
                </h3>
                <p className="text-[11px] text-[#F97316]">
                  Passing {activeQuiz.passingScorePct}% · +{activeQuiz.rewardPoints} JFX Pts
                </p>
              </div>
              <button type="button" onClick={() => setActiveQuiz(null)} className="text-[#B8A99A]">
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="space-y-4">
              {activeQuiz.questions.map((q, qi) => {
                const opts = lang === 'id' ? q.optionsId : q.optionsEn;
                return (
                  <div key={q.id} className="space-y-2 rounded-xl bg-[#0A0908] border border-[#241C15] p-3">
                    <div className="font-semibold text-[#FFF8F0]">
                      {qi + 1}. {lang === 'id' ? q.questionId : q.questionEn}
                    </div>
                    <div className="space-y-1.5">
                      {opts.map((opt, oi) => (
                        <label
                          key={oi}
                          className={`flex items-center gap-2 p-2 rounded-lg border cursor-pointer ${
                            quizAnswers[qi] === oi
                              ? 'border-[#F97316] bg-[#F97316]/10 text-[#FFF8F0]'
                              : 'border-[#241C15] text-[#B8A99A]'
                          }`}
                        >
                          <input
                            type="radio"
                            name={`q-${qi}`}
                            checked={quizAnswers[qi] === oi}
                            onChange={() => setQuizAnswers((prev) => ({ ...prev, [qi]: oi }))}
                            className="accent-[#F97316]"
                          />
                          <span>{opt}</span>
                        </label>
                      ))}
                    </div>
                  </div>
                );
              })}
            </div>

            <button
              type="submit"
              disabled={busyKey === `quiz:${activeQuiz.id}`}
              className="w-full h-10 rounded-xl bg-[#F97316] text-[#0A0908] font-bold"
            >
              {busyKey === `quiz:${activeQuiz.id}` ? '...' : lang === 'id' ? 'Kirim Jawaban Kuis' : 'Submit Quiz'}
            </button>
          </form>
        </div>
      )}
    </div>
  );
}
