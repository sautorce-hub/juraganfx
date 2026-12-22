import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Briefcase,
  Crown,
  ExternalLink,
  Gift,
  Home,
  Lock,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  User,
  Users,
  Wallet,
} from 'lucide-react';
import { CalculatorsModule } from '../components/CalculatorsModule.tsx';
import { JfxLogo } from '../components/BrandAssets.tsx';
import { PublicAiChatbot } from '../components/landing/PublicAiChatbot.tsx';
import { BetaHub } from '../components/miniapp/BetaHub.tsx';
import { BrokersTab, TradingAccountsView } from '../components/miniapp/BrokersAndAccounts.tsx';
import { BadgesView, VipCommunityView } from '../components/miniapp/CommunityAndBadgesView.tsx';
import { HomeTab, VIEW_GATE_MAP } from '../components/miniapp/HomeTab.tsx';
import { IbOnboardingView } from '../components/miniapp/IbOnboardingView.tsx';
import { RiskGuardianView, SmartJournalView } from '../components/miniapp/JournalAndRiskView.tsx';
import { LockedFeatureView, UpgradeMembershipModal } from '../components/miniapp/MembershipGateUi.tsx';
import { RewardsCenterView } from '../components/miniapp/RewardsCenterView.tsx';
import { AiOutlookAndNewsView, MarketScannerView } from '../components/miniapp/ScannerAndAiView.tsx';
import {
  AcademyView,
  EconomicCalendarView,
  LeaderboardView,
  MarketOverviewView,
  NotificationsView,
  ProfileTab,
  PromotionsAndMembershipView,
  SupportView,
} from '../components/miniapp/SecondaryViews.tsx';
import { SignalsIntelligenceView } from '../components/miniapp/SignalsIntelligenceView.tsx';
import { DashboardPayload, FeatureGateStatusDto, MiniAppView } from '../components/miniapp/types.ts';
import { VipChatView } from '../components/miniapp/VipChatView.tsx';
import {
  DiamondConciergeView,
  DiamondIndicatorsView,
  VipClubView,
} from '../components/miniapp/VipClubView.tsx';
import { ReferralTab, WalletTab } from '../components/miniapp/WalletAndReferral.tsx';
import { apiRequest, getUserSessionToken, setUserSessionToken } from '../lib/api.ts';
import { isBrokerRequiredGate } from '../lib/featureGates.ts';
import { DICTIONARY, DisplayCurrency, Lang } from '../lib/i18n.ts';
import {
  bindTelegramLayoutListeners,
  getTelegramWebApp,
  hapticResult,
  hapticTap,
  hideTelegramBackButton,
  initTelegramWebApp,
  isInsideTelegramApp,
  showTelegramBackButton,
} from '../lib/telegram.ts';

const PRIMARY_TABS: MiniAppView[] = ['home', 'brokers', 'rewards', 'wallet', 'profile'];
const UNVERIFIED_ALLOWED_VIEWS = new Set<MiniAppView>([
  'home',
  'vip',
  'rewards',
  'onboarding',
  'brokers',
  'accounts',
  'profile',
  'support',
  'notifications',
  'terms',
  'academy',
  'promotions',
  'calculators',
]);

type AuthState = 'authenticating' | 'authenticated' | 'auth_failed' | 'outside_telegram';

interface PublicAuthConfig {
  telegramBotUrl: string | null;
  telegramBotUsername: string | null;
  telegramMiniAppShortName: string | null;
  devPreviewEnabled: boolean;
}

const ALL_MINIAPP_VIEWS: MiniAppView[] = [
  'home',
  'onboarding',
  'brokers',
  'rewards',
  'wallet',
  'referral',
  'profile',
  'vip',
  'accounts',
  'cashback',
  'signals',
  'scanner',
  'ai_outlook',
  'journal',
  'risk_guardian',
  'community',
  'vip_chat',
  'badges',
  'exclusive_indicators',
  'concierge',
  'market',
  'calendar',
  'calculators',
  'academy',
  'leaderboard',
  'promotions',
  'notifications',
  'support',
  'terms',
];

function parseRequestedViewFromUrl(): MiniAppView | null {
  try {
    const url = new URL(window.location.href);
    const param = (url.searchParams.get('tab') || url.searchParams.get('view') || url.hash.replace('#', '')).trim();
    if (ALL_MINIAPP_VIEWS.includes(param as MiniAppView)) {
      return param as MiniAppView;
    }
  } catch {
    // Ignore malformed URL
  }
  return null;
}

export function MiniApp({ onExitToLanding }: { onExitToLanding: () => void }) {
  const [authState, setAuthState] = useState<AuthState>('authenticating');
  const [authError, setAuthError] = useState('');
  const [authConfig, setAuthConfig] = useState<PublicAuthConfig>({
    telegramBotUrl: null,
    telegramBotUsername: null,
    telegramMiniAppShortName: null,
    devPreviewEnabled: false,
  });
  const [previewLoading, setPreviewLoading] = useState(false);

  const [view, setView] = useState<MiniAppView>('home');
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  // Beta konsep D: aktif via ?beta=1, start_param Telegram "beta", atau tombol
  // "Coba Beta" di header; tersimpan di perangkat, bisa keluar kapan saja.
  const [betaMode, setBetaMode] = useState<boolean>(() => {
    try {
      const params = new URLSearchParams(window.location.search);
      if (params.get('beta') === '1') return true;
      if (params.get('beta') === '0') return false;
      const startParam = (window as any)?.Telegram?.WebApp?.initDataUnsafe?.start_param;
      if (startParam === 'beta') return true;
      return window.localStorage.getItem('jfx-beta') === '1';
    } catch {
      return false;
    }
  });
  const setBeta = useCallback((on: boolean) => {
    setBetaMode(on);
    try {
      window.localStorage.setItem('jfx-beta', on ? '1' : '0');
    } catch { /* abaikan */ }
  }, []);
  const [upgradeModalGate, setUpgradeModalGate] = useState<FeatureGateStatusDto | null>(null);

  const loadDashboard = useCallback(async () => {
    const res = await apiRequest<DashboardPayload>('/api/dashboard');
    setDashboard(res);
    return res;
  }, []);

  const isViewPermitted = useCallback((target: MiniAppView, dash: DashboardPayload | null): {
    allowed: boolean;
    gate?: FeatureGateStatusDto;
    redirectTo?: MiniAppView;
  } => {
    if (!dash) return { allowed: true };
    const featureAccess = dash.featureAccess;
    const ibVerified = featureAccess ? featureAccess.ibVerified : dash.user.ibVerified !== false;
    const isVipSuperAdmin = Boolean(featureAccess?.isVipSuperAdmin || dash.user.isVipSuperAdmin);
    const gateKey = VIEW_GATE_MAP[target];
    const gate = gateKey ? featureAccess?.gates?.[gateKey] : undefined;

    if (isVipSuperAdmin) {
      return { allowed: true };
    }

    if (target === 'wallet' && featureAccess?.hasEarnedBalance) {
      return { allowed: true };
    }

    if (UNVERIFIED_ALLOWED_VIEWS.has(target)) {
      return { allowed: true };
    }

    if (gate) {
      if (!gate.allowed) {
        return {
          allowed: false,
          gate,
          redirectTo: isBrokerRequiredGate(gate.key) || gate.reason === 'ib_unverified' ? 'onboarding' : 'vip',
        };
      }
      return { allowed: true };
    }

    if (!ibVerified) {
      return {
        allowed: false,
        redirectTo: 'onboarding',
      };
    }

    return { allowed: true };
  }, []);

  const navigateToView = useCallback(
    (target: MiniAppView) => {
      hapticTap();
      const check = isViewPermitted(target, dashboard);
      if (!check.allowed) {
        if (check.gate) {
          setUpgradeModalGate(check.gate);
        } else if (check.redirectTo) {
          setView(check.redirectTo);
        }
        return;
      }
      setView(target);
    },
    [dashboard, isViewPermitted]
  );

  // Enforce access guard whenever dashboard refreshes (e.g. after downgrade or revocation) or hash changes
  useEffect(() => {
    if (!dashboard) return;
    const currentCheck = isViewPermitted(view, dashboard);
    if (!currentCheck.allowed) {
      setView(currentCheck.redirectTo || 'home');
      if (currentCheck.gate) {
        setUpgradeModalGate(currentCheck.gate);
      }
    }
  }, [dashboard, view, isViewPermitted]);

  useEffect(() => {
    if (authState !== 'authenticated' || !dashboard) return;
    const applyUrlView = () => {
      const reqView = parseRequestedViewFromUrl();
      if (reqView) {
        navigateToView(reqView);
      }
    };
    applyUrlView();
    window.addEventListener('hashchange', applyUrlView);
    return () => window.removeEventListener('hashchange', applyUrlView);
  }, [authState, dashboard, navigateToView]);

  const authenticateWithTelegram = useCallback(async () => {
    setAuthState('authenticating');
    setAuthError('');

    const tg = initTelegramWebApp();

    apiRequest<PublicAuthConfig>('/api/auth/config', { authMode: 'none' })
      .then(setAuthConfig)
      .catch(() => {});

    const rawInitData = tg?.initData?.trim() || '';
    const existingToken = getUserSessionToken();
    if (existingToken) {
      try {
        const loaded = await loadDashboard();
        const tgUserId = tg?.initDataUnsafe?.user?.id ? String(tg.initDataUnsafe.user.id) : null;
        const mismatchTelegramSession =
          Boolean(rawInitData) &&
          (Boolean(loaded.isDevPreview) || (tgUserId !== null && String(loaded.user.telegramId) !== tgUserId));

        if (!mismatchTelegramSession) {
          setUpgradeModalGate(null);
          setAuthState('authenticated');
          return;
        }
        setUserSessionToken(null);
      } catch {
        setUserSessionToken(null);
      }
    }

    if (rawInitData) {
      try {
        const res = await apiRequest<{ token: string }>('/api/auth/telegram', {
          method: 'POST',
          authMode: 'none',
          body: JSON.stringify({ initData: rawInitData }),
        });
        setUserSessionToken(res.token);
        await loadDashboard();
        setUpgradeModalGate(null);
        hapticResult('success');
        setAuthState('authenticated');
        return;
      } catch (err) {
        hapticResult('error');
        setAuthError(
          err instanceof Error
            ? err.message
            : 'Autentikasi Telegram gagal diverifikasi. Silakan coba lagi.'
        );
        setAuthState('auth_failed');
        return;
      }
    }

    if (isInsideTelegramApp()) {
      setAuthError(
        'Sesi Telegram initData tidak ditemukan atau kedaluwarsa. Tutup lalu buka kembali Mini App dari menu bot Telegram.'
      );
      setAuthState('auth_failed');
      return;
    }

    setAuthState('outside_telegram');
  }, [loadDashboard]);

  useEffect(() => {
    return bindTelegramLayoutListeners();
  }, []);

  useEffect(() => {
    authenticateWithTelegram();
  }, [authenticateWithTelegram]);

  const enterDevPreview = async () => {
    setPreviewLoading(true);
    setAuthError('');
    try {
      const res = await apiRequest<{ token: string }>('/api/auth/dev-preview', {
        method: 'POST',
        authMode: 'none',
      });
      setUserSessionToken(res.token);
      await loadDashboard();
      setAuthState('authenticated');
    } catch (err) {
      setAuthError(
        err instanceof Error ? err.message : 'Mode preview tidak tersedia.'
      );
    } finally {
      setPreviewLoading(false);
    }
  };

  useEffect(() => {
    const handleBack = () => setView('home');
    if (authState === 'authenticated' && !PRIMARY_TABS.includes(view)) {
      showTelegramBackButton(handleBack);
    } else {
      hideTelegramBackButton(handleBack);
    }
    return () => {
      hideTelegramBackButton(handleBack);
    };
  }, [authState, view]);

  const lang: Lang = dashboard?.preferences?.language || 'id';
  const currency: DisplayCurrency = dashboard?.preferences?.currency || 'USD';
  const hideBalances = dashboard?.preferences?.hideBalances || false;
  const usdToIdrRate =
    dashboard?.exchangeRate?.available && dashboard.exchangeRate.rate
      ? Number(dashboard.exchangeRate.rate)
      : null;
  const t = DICTIONARY[lang];

  const updatePref = async (patch: Record<string, unknown>) => {
    await apiRequest('/api/profile/preferences', {
      method: 'PATCH',
      body: JSON.stringify(patch),
    });
    await loadDashboard();
  };

  if (authState === 'authenticating') {
    return (
      <div className="min-h-tg-stable bg-[#070B12] flex flex-col items-center justify-center p-6 pt-safe pb-safe px-safe relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(212,175,55,0.16),transparent_55%)] pointer-events-none" />
        <div className="relative flex flex-col items-center text-center max-w-xs space-y-5">
          <div className="relative">
            <div className="absolute -inset-4 rounded-full bg-[#D4AF37]/20 blur-xl animate-pulse" />
            <div className="relative w-20 h-20 rounded-2xl jfx-glass-gold flex items-center justify-center shadow-2xl">
              <JfxLogo size={52} />
            </div>
          </div>
          <div className="space-y-1.5">
            <h1 className="text-xl font-extrabold tracking-tight text-[#F8FAFC]">Juragan FX</h1>
            <p className="text-xs font-medium text-[#D4AF37] tracking-wide">Trade Smart. Earn More.</p>
          </div>
          <div className="w-48 h-1.5 rounded-full bg-slate-800/90 overflow-hidden">
            <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-[#D4AF37] via-[#F3D97E] to-[#D4AF37] animate-pulse" />
          </div>
          <p className="text-xs text-[#94A3B8] leading-relaxed">
            Mengautentikasi akun Telegram Anda secara otomatis...
          </p>
        </div>
      </div>
    );
  }

  if (authState === 'auth_failed') {
    return (
      <div className="min-h-tg-stable bg-[#070B12] flex flex-col items-center justify-center p-4 pt-safe pb-safe px-safe">
        <div className="w-full max-w-md rounded-2xl jfx-glass-gold p-6 space-y-5 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center justify-center mx-auto text-[#EF4444]">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h1 className="text-lg font-bold text-[#F8FAFC]">Verifikasi Telegram Gagal</h1>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              {authError ||
                'Tidak dapat memverifikasi tanda tangan Telegram Mini App. Pastikan Anda membuka aplikasi langsung dari Telegram.'}
            </p>
          </div>
          <div className="space-y-2.5">
            <button
              onClick={() => {
                hapticTap('medium');
                authenticateWithTelegram();
              }}
              className="w-full h-11 rounded-xl bg-gradient-to-r from-[#D4AF37] via-[#F3D97E] to-[#D4AF37] text-[#080D15] text-sm font-bold inline-flex items-center justify-center gap-2 jfx-shimmer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Coba Lagi</span>
            </button>
            {authConfig.telegramBotUrl && (
              <a
                href={authConfig.telegramBotUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full h-11 rounded-xl bg-[#080D15]/80 border border-slate-700 text-xs font-semibold text-[#F8FAFC] inline-flex items-center justify-center gap-2 hover:border-[#D4AF37]/50"
              >
                <Send className="w-4 h-4 text-[#D4AF37]" />
                <span>Buka Ulang di Telegram</span>
              </a>
            )}
            <button
              onClick={onExitToLanding}
              className="w-full py-2 text-xs text-[#94A3B8] hover:text-[#F8FAFC]"
            >
              Kembali ke Beranda
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (authState === 'outside_telegram') {
    return (
      <div className="min-h-tg-stable bg-[#070B12] flex flex-col items-center justify-center p-4 pt-safe pb-safe px-safe relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(212,175,55,0.14),transparent_55%)] pointer-events-none" />
        <div className="relative w-full max-w-md rounded-2xl jfx-glass-gold p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <JfxLogo size={38} />
              <div>
                <h1 className="text-base font-bold text-[#F8FAFC]">Juragan FX</h1>
                <p className="text-[11px] text-[#D4AF37]">Trade Smart. Earn More.</p>
              </div>
            </div>
            <button onClick={onExitToLanding} className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]">
              Beranda
            </button>
          </div>

          <div className="space-y-2.5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[11px] font-semibold text-[#F3D97E]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Telegram-Native Authentication</span>
            </div>
            <h2 className="text-lg font-bold text-[#F8FAFC] leading-snug">
              Masuk Otomatis melalui Telegram Mini App
            </h2>
            <p className="text-xs text-[#94A3B8] leading-relaxed">
              Juragan FX menggunakan autentikasi kriptografis native Telegram tanpa form pendaftaran atau kata sandi manual. Daftar lewat link IB dan hubungkan akun broker Exness/HFM yang terverifikasi untuk membuka akses VIP, rebate, dan cashback komisi. Tidak ada pembelian VIP berbayar.
            </p>
          </div>

          <div className="space-y-2.5 pt-1">
            {authConfig.telegramBotUrl ? (
              <a
                href={authConfig.telegramBotUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full h-12 rounded-xl bg-gradient-to-r from-[#D4AF37] via-[#F3D97E] to-[#D4AF37] text-[#080D15] text-sm font-bold inline-flex items-center justify-center gap-2 jfx-shimmer shadow-lg"
              >
                <Send className="w-4 h-4" />
                <span>Open in Telegram</span>
                <ExternalLink className="w-3.5 h-3.5 opacity-80" />
              </a>
            ) : (
              <div className="rounded-xl bg-[#080D15]/80 border border-slate-700 p-3.5 text-xs text-[#94A3B8] space-y-1">
                <div className="font-semibold text-[#F8FAFC]">Buka dari Bot Telegram Juragan FX</div>
                <p>
                  Jalankan aplikasi ini melalui tombol Mini App pada bot Telegram resmi Juragan FX untuk login otomatis.
                </p>
              </div>
            )}

            {authConfig.devPreviewEnabled && (
              <div className="pt-3 border-t border-slate-800/80 space-y-2">
                <button
                  onClick={enterDevPreview}
                  disabled={previewLoading}
                  className="w-full h-10 rounded-xl bg-[#17212F] border border-[#D4AF37]/40 text-xs font-semibold text-[#F3D97E] inline-flex items-center justify-center gap-2 hover:bg-[#1E2B3D] disabled:opacity-60"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {previewLoading
                      ? 'Memuat Preview Sandbox...'
                      : 'AI Studio Dev Preview (Sandbox Only)'}
                  </span>
                </button>
                <p className="text-[10px] text-[#94A3B8] text-center leading-relaxed">
                  Khusus lingkungan pengembangan AI Studio. Dinonaktifkan otomatis di produksi dan tidak memiliki akses ke saldo atau transaksi riil.
                </p>
              </div>
            )}
          </div>

          {authError && <p className="text-xs text-[#EF4444] text-center">{authError}</p>}
        </div>
      </div>
    );
  }

  if (!dashboard) {
    return (
      <div className="min-h-tg-stable bg-[#070B12] pt-safe pb-safe px-safe">
        <div className="p-4 max-w-4xl mx-auto space-y-4">
          <div className="h-12 rounded-xl jfx-skeleton" />
          <div className="h-44 rounded-2xl jfx-skeleton" />
          <div className="h-28 rounded-2xl jfx-skeleton" />
          <div className="h-32 rounded-2xl jfx-skeleton" />
        </div>
      </div>
    );
  }

  const featureAccess = dashboard.featureAccess;
  const ibVerified = featureAccess ? featureAccess.ibVerified : dashboard.user.ibVerified !== false;
  const isVipSuperAdmin = Boolean(featureAccess?.isVipSuperAdmin || dashboard.user.isVipSuperAdmin);
  const hasMembershipAccess = Boolean(
    featureAccess?.hasActiveMembership || (featureAccess?.currentRank ?? 0) > 0 || isVipSuperAdmin
  );
  const hasBrokerAccess = ibVerified || isVipSuperAdmin;
  const membershipStatus = featureAccess?.membershipStatus || (hasMembershipAccess ? 'active' : 'inactive');
  const isSecondary = !PRIMARY_TABS.includes(view);
  const claimableCount = hasMembershipAccess ? dashboard.rewardPoints?.claimableCount || 0 : 0;

  const navItems: Array<{ id: MiniAppView; label: string; icon: React.ReactNode; badge?: number; locked?: boolean }> = betaMode
    ? [
        { id: 'home', label: t.navHome, icon: <Home className="w-5 h-5" /> },
        { id: 'rewards', label: t.navRewards, icon: <Gift className="w-5 h-5" />, badge: claimableCount },
        {
          id: 'wallet',
          label: t.navWallet,
          icon: <Wallet className="w-5 h-5" />,
          locked: !hasBrokerAccess && !featureAccess?.hasEarnedBalance,
        },
        { id: 'referral', label: t.navReferral, icon: <Users className="w-5 h-5" /> },
        { id: 'profile', label: t.navProfile, icon: <User className="w-5 h-5" /> },
      ]
    : [
    { id: 'home', label: t.navHome, icon: <Home className="w-5 h-5" /> },
    { id: 'brokers', label: t.navBrokers, icon: <Briefcase className="w-5 h-5" /> },
    { id: 'rewards', label: t.navRewards, icon: <Gift className="w-5 h-5" />, badge: claimableCount },
    {
      id: 'wallet',
      label: t.navWallet,
      icon: <Wallet className="w-5 h-5" />,
      locked: !hasBrokerAccess && !featureAccess?.hasEarnedBalance,
    },
    { id: 'profile', label: t.navProfile, icon: <User className="w-5 h-5" /> },
  ];

  const viewTitleMap: Record<MiniAppView, string> = {
    home: 'Juragan FX',
    onboarding: t.onboarding,
    brokers: t.navBrokers,
    rewards: t.rewardsCenter,
    wallet: t.navWallet,
    referral: t.navReferral,
    profile: t.navProfile,
    vip: t.vipClub,
    accounts: t.tradingAccounts,
    cashback: t.cashbackCenter,
    signals: t.tradingSignals,
    scanner: t.scanner,
    ai_outlook: t.aiOutlook,
    journal: t.journal,
    risk_guardian: t.riskGuardian,
    community: t.community,
    vip_chat: t.vipChat,
    badges: t.badges,
    exclusive_indicators: t.exclusiveIndicators,
    concierge: t.priorityConcierge,
    market: t.marketOverview,
    calendar: t.economicCalendar,
    calculators: t.calculators,
    academy: t.academy,
    leaderboard: t.leaderboard,
    promotions: t.promotions,
    notifications: t.notifications,
    support: t.support,
    terms: t.terms,
  };

  const renderGatedView = (targetView: MiniAppView, children: React.ReactNode) => {
    const check = isViewPermitted(targetView, dashboard);
    if (!check.allowed) {
      return (
        <LockedFeatureView
          gate={check.gate}
          lang={lang}
          onNavigate={navigateToView}
          onOpenUpgradeModal={(g) => setUpgradeModalGate(g)}
        />
      );
    }
    return children;
  };

  const headerStatusLabel = isVipSuperAdmin
    ? 'Diamond VIP'
    : hasMembershipAccess
    ? dashboard.user.membershipTier
    : membershipStatus === 'expired'
    ? lang === 'id'
      ? 'VIP Kedaluwarsa'
      : 'VIP Expired'
    : lang === 'id'
    ? 'Jadi VIP via IB'
    : 'Become VIP via IB';

  return (
    <div className={`min-h-tg-stable flex flex-col text-[#F8FAFC] ${betaMode ? 'jfx-beta' : ''}`}>
      {/* Dynamic Safe-Area-Aware Sticky Glass Top Bar */}
      <header className={`sticky top-0 z-30 shrink-0 backdrop-blur-xl pt-safe px-safe ${betaMode ? 'jfx-beta-header' : 'bg-[#070B12]/90 border-b border-[#D4AF37]/20'}`}>
        <div className="max-w-5xl mx-auto px-4 h-[52px] flex items-center justify-between gap-2.5 sm:gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {isSecondary ? (
              <button
                onClick={() => {
                  hapticTap();
                  setView('home');
                }}
                className="min-w-[40px] min-h-[40px] -ml-2 flex items-center justify-center text-[#94A3B8] hover:text-[#F8FAFC] shrink-0"
                aria-label="Back"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            ) : (
              <span className="shrink-0 flex items-center">
                <JfxLogo size={28} />
              </span>
            )}
            <span className="text-sm font-bold text-[#F8FAFC] truncate whitespace-nowrap">
              {viewTitleMap[view]}
            </span>
            <span className="shrink-0 px-1.5 py-0.5 rounded-md bg-[#D4AF37]/15 border border-[#D4AF37]/50 text-[10px] font-extrabold tracking-widest text-[#F3D97E]">
              BETA
            </span>
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 text-xs shrink-0">
            <button
              onClick={() => navigateToView('vip')}
              className={`px-2.5 py-1 rounded-lg border font-semibold inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                hasMembershipAccess
                  ? 'bg-[#D4AF37]/15 border-[#D4AF37]/40 text-[#F3D97E]'
                  : 'bg-[#111827]/90 border-[#D4AF37]/25 text-[#CBD5E1]'
              }`}
            >
              {hasMembershipAccess ? (
                <Crown className="w-3 h-3 text-[#D4AF37]" />
              ) : (
                <Lock className="w-3 h-3 text-[#B89B5E]" />
              )}
              <span>{headerStatusLabel}</span>
            </button>
            <button
              onClick={() => {
                hapticTap();
                setBeta(!betaMode);
              }}
              className={`px-2.5 py-1 rounded-lg border font-extrabold whitespace-nowrap shrink-0 inline-flex items-center gap-1 ${
                betaMode
                  ? 'bg-white text-[#1d2a8f] border-white'
                  : 'bg-[#7c3aed]/25 border-[#a855f7]/60 text-[#d8b4fe]'
              }`}
            >
              <Sparkles className="w-3 h-3" />
              {betaMode ? 'Beta ON' : 'Coba Beta'}
            </button>
            <button
              onClick={() => {
                hapticTap();
                updatePref({ currency: currency === 'USD' ? 'IDR' : 'USD' });
              }}
              className="px-2.5 py-1 rounded-lg jfx-glass font-mono-num text-[#D4AF37] whitespace-nowrap shrink-0"
            >
              {currency}
            </button>
            <button
              onClick={onExitToLanding}
              className="hidden sm:inline-flex px-2.5 py-1 rounded-lg text-[#94A3B8] hover:text-[#F8FAFC] whitespace-nowrap shrink-0"
            >
              Landing
            </button>
          </div>
        </div>
      </header>

      {/* Main Content with Smooth Tab Transition & Dynamic Bottom Nav Clearance */}
      <main
        key={`${view}-${dashboard.user.id}-${isVipSuperAdmin ? 'sa' : dashboard.user.ibStatus}`}
        className="flex-1 w-full max-w-5xl mx-auto pt-4 pb-tg-nav jfx-tab-enter"
        style={{
          paddingLeft: 'calc(1rem + var(--jfx-inset-left))',
          paddingRight: 'calc(1rem + var(--jfx-inset-right))',
        }}
      >
        {dashboard.isDevPreview && (
          <div className="mb-4 rounded-xl bg-[#D4AF37]/10 border border-[#D4AF37]/40 px-3.5 py-2.5 flex items-center justify-between gap-3 text-[11px] text-[#F3D97E]">
            <div>
              <span className="font-bold">DEV PREVIEW · SANDBOX</span>
              <span className="text-[#94A3B8] ml-2">
                Mode pengembangan AI Studio — nonaktif di produksi dan tidak mengakses data finansial riil.
              </span>
            </div>
          </div>
        )}

        {view === 'home' && betaMode && (
          <BetaHub data={dashboard} onNavigate={navigateToView} onExitBeta={() => setBeta(false)} />
        )}

        {view === 'home' && (
          <HomeTab
            data={dashboard}
            lang={lang}
            currency={currency}
            usdToIdrRate={usdToIdrRate}
            hideBalances={hideBalances}
            onToggleHide={() => updatePref({ hideBalances: !hideBalances })}
            onNavigate={navigateToView}
            onOpenUpgradeModal={(g) => setUpgradeModalGate(g)}
          />
        )}

        {view === 'onboarding' && (
          <IbOnboardingView
            lang={lang}
            isDevPreview={Boolean(dashboard.isDevPreview)}
            onNavigate={navigateToView}
            onVerifiedRefresh={async () => {
              await loadDashboard();
            }}
          />
        )}

        {view === 'brokers' && (
          <BrokersTab
            brokers={dashboard.brokers}
            rebateConfig={dashboard.rebateConfig}
            lang={lang}
            onAccountLinked={loadDashboard}
          />
        )}

        {view === 'accounts' && (
          <TradingAccountsView
            brokers={dashboard.brokers}
            lang={lang}
            onChanged={loadDashboard}
          />
        )}

        {view === 'vip' &&
          renderGatedView(
            'vip',
            <VipClubView
              lang={lang}
              initialVip={dashboard.vip}
              featureAccess={featureAccess}
              rebateConfig={dashboard.rebateConfig}
              onNavigate={navigateToView}
              onOpenUpgradeModal={(g) => setUpgradeModalGate(g)}
              onUpgraded={loadDashboard}
            />
          )}

        {view === 'rewards' &&
          renderGatedView(
            'rewards',
            <RewardsCenterView
              lang={lang}
              referralCode={dashboard.user.referralCode}
              membershipTierName={dashboard.user.membershipTier}
              membershipStatus={featureAccess?.membershipStatus}
              brokerConnected={featureAccess?.brokerConnected}
              onNavigate={navigateToView}
              onUpdated={loadDashboard}
            />
          )}

        {(view === 'wallet' || view === 'cashback') &&
          renderGatedView(
            view,
            <WalletTab
              lang={lang}
              currency={currency}
              usdToIdrRate={usdToIdrRate}
              hideBalances={hideBalances}
              initialSubTab={view === 'cashback' ? 'cashback' : 'overview'}
              rewardPointsBalance={dashboard.rewardPoints?.balance || 0}
              onNavigate={navigateToView}
              onBalanceChanged={loadDashboard}
            />
          )}

        {view === 'referral' && renderGatedView('referral', <ReferralTab lang={lang} />)}
        {view === 'market' && renderGatedView('market', <MarketOverviewView lang={lang} />)}
        {view === 'signals' &&
          renderGatedView('signals', <SignalsIntelligenceView lang={lang} onNavigate={navigateToView} />)}
        {view === 'scanner' &&
          renderGatedView('scanner', <MarketScannerView lang={lang} onNavigate={navigateToView} />)}
        {view === 'ai_outlook' &&
          renderGatedView('ai_outlook', <AiOutlookAndNewsView lang={lang} onNavigate={navigateToView} />)}
        {view === 'journal' &&
          renderGatedView('journal', <SmartJournalView lang={lang} onNavigate={navigateToView} />)}
        {view === 'risk_guardian' &&
          renderGatedView('risk_guardian', <RiskGuardianView lang={lang} onNavigate={navigateToView} />)}
        {view === 'community' &&
          renderGatedView('community', <VipCommunityView lang={lang} onNavigate={navigateToView} />)}
        {view === 'vip_chat' &&
          renderGatedView(
            'vip_chat',
            <VipChatView
              lang={lang}
              currentUserId={dashboard.user.id}
              isDevPreview={Boolean(dashboard.isDevPreview)}
              onNavigate={navigateToView}
            />
          )}
        {view === 'badges' && renderGatedView('badges', <BadgesView lang={lang} />)}
        {view === 'exclusive_indicators' && (
          <DiamondIndicatorsView
            lang={lang}
            gate={featureAccess?.gates?.exclusive_indicators}
            onNavigate={navigateToView}
            onOpenUpgradeModal={(g) => setUpgradeModalGate(g)}
          />
        )}
        {view === 'concierge' && (
          <DiamondConciergeView
            lang={lang}
            gate={featureAccess?.gates?.priority_concierge}
            onNavigate={navigateToView}
            onOpenUpgradeModal={(g) => setUpgradeModalGate(g)}
          />
        )}
        {view === 'calendar' && renderGatedView('calendar', <EconomicCalendarView lang={lang} />)}
        {view === 'calculators' && (
          <CalculatorsModule
            lang={lang}
            usdToIdrRate={usdToIdrRate}
            brokers={dashboard.brokers}
            rebateConfig={dashboard.rebateConfig}
            userVipBonusPct={Number(
              dashboard.vip?.effectiveTier?.cashbackBonusPct ??
                dashboard.vip?.currentTier?.cashbackBonusPct ??
                0
            )}
          />
        )}
        {view === 'academy' && <AcademyView lang={lang} />}
        {view === 'promotions' && <PromotionsAndMembershipView lang={lang} />}
        {view === 'leaderboard' && renderGatedView('leaderboard', <LeaderboardView lang={lang} />)}
        {view === 'support' && <SupportView lang={lang} />}
        {view === 'notifications' && (
          <NotificationsView lang={lang} onRead={loadDashboard} />
        )}
        {view === 'terms' && (
          <div className="rounded-2xl jfx-glass p-5 space-y-3 text-xs text-[#94A3B8] leading-relaxed">
            <h2 className="text-sm font-bold text-[#F8FAFC]">{t.terms}</h2>
            <p>{t.riskDisclaimer}</p>
            <p>
              Cashback rebates apply strictly to confirmed partner commissions on trading accounts verified under the Juragan FX partner network. Withdrawals require verified payout account ownership and comply with AML screening.
            </p>
          </div>
        )}

        {view === 'profile' && (
          <ProfileTab
            data={dashboard}
            lang={lang}
            currency={currency}
            onPrefChange={updatePref}
            onProfileUpdated={async () => {
              await loadDashboard();
            }}
            onNavigate={navigateToView}
            onLogout={async () => {
              const wasPreview = Boolean(dashboard.isDevPreview);
              await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
              setUserSessionToken(null);
              setDashboard(null);
              if (!wasPreview && getTelegramWebApp()?.initData?.trim()) {
                await authenticateWithTelegram();
              } else {
                setAuthState('outside_telegram');
              }
            }}
          />
        )}
      </main>

      {/* Upgrade Membership Modal for Locked Features */}
      <UpgradeMembershipModal
        gate={upgradeModalGate}
        lang={lang}
        onClose={() => setUpgradeModalGate(null)}
        onNavigate={(v) => {
          setUpgradeModalGate(null);
          navigateToView(v);
        }}
      />

      {/* Mini App AI Assistant Chatbot (hidden on Signals view so floating trigger never covers P/L or history rows) */}
      {view !== 'signals' && (
        <PublicAiChatbot
          lang={lang}
          containerClassName="fixed bottom-[calc(64px+var(--jfx-inset-bottom)+12px)] right-3 sm:right-5 z-40 flex flex-col items-end"
        />
      )}

      {/* Fixed 5-Item Mobile Glass Bottom Navigation with Telegram Safe Area Inset */}
      <nav className={`fixed bottom-0 left-0 right-0 z-40 backdrop-blur-xl pb-safe px-safe ${betaMode ? 'jfx-beta-nav' : 'bg-[#0B111C]/92 border-t border-[#D4AF37]/20'}`}>
        <div className="max-w-5xl mx-auto grid grid-cols-5 h-[60px] items-center">
          {navItems.map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                onClick={() => navigateToView(item.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors ${
                  active ? 'text-[#F3D97E]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                <div className="relative">
                  {item.icon}
                  {item.locked && (
                    <span
                      className="absolute -top-1 -right-1.5 w-3.5 h-3.5 rounded-full bg-[#111827] border border-[#D4AF37]/30 flex items-center justify-center"
                      aria-hidden="true"
                    >
                      <Lock className="w-2 h-2 text-[#B89B5E]" />
                    </span>
                  )}
                  {!item.locked && item.badge && item.badge > 0 ? (
                    <span className="absolute -top-1.5 -right-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#D4AF37] text-[#080D15] text-[9px] font-extrabold flex items-center justify-center jfx-badge-pulse tabular-nums">
                      {item.badge}
                    </span>
                  ) : null}
                </div>
                <span className="text-[10px] font-semibold tracking-tight whitespace-nowrap">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
