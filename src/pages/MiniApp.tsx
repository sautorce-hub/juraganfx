import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Bell,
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
import { BrokerLogo, JfxLogo } from '../components/BrandAssets.tsx';
import { PublicAiChatbot } from '../components/landing/PublicAiChatbot.tsx';
import { BetaHub } from '../components/miniapp/BetaHub.tsx';
import { BrokersTab, TradingAccountsView } from '../components/miniapp/BrokersAndAccounts.tsx';
import { BadgesView, VipCommunityView } from '../components/miniapp/CommunityAndBadgesView.tsx';
import { VIEW_GATE_MAP } from '../components/miniapp/HomeTab.tsx';
import {
  IbClientsView,
  IbCommissionView,
  IbDashboardView,
  IbLevelRankView,
  LotCalculatorView,
} from '../components/miniapp/IbMenuViews.tsx';
import { IbOnboardingView } from '../components/miniapp/IbOnboardingView.tsx';
import { GantiIbView } from '../components/miniapp/GantiIbView.tsx';
import { RobotTradingView } from '../components/miniapp/RobotTradingView.tsx';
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

const PRIMARY_TABS: MiniAppView[] = ['home', 'rewards', 'wallet', 'referral', 'profile'];
const UNVERIFIED_ALLOWED_VIEWS = new Set<MiniAppView>([
  'home',
  'onboarding',
  'brokers',
  'accounts',
  'profile',
  'support',
  'notifications',
  'terms',
  'promotions',
  'ganti_ib',
  // Menu IB terbuka untuk non-VIP: level/rank dan kalkulator lot.
  'ib_level',
  'lot_calculator',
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
  'ib_dashboard',
  'ib_clients',
  'ib_commission',
  'ib_level',
  'lot_calculator',
  'robot',
  'ganti_ib',
];

const STARTAPP_VIEW_MAP: Record<string, MiniAppView> = {
  home: 'home',
  menu: 'home',
  robot: 'robot',
  hubungkan_mt5: 'robot',
  ganti_ib: 'ganti_ib',
  sinyal: 'signals',
  cashback: 'cashback',
  kalkulator: 'lot_calculator',
  referral: 'referral',
  support: 'support',
};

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
  const [robotInitialTab, setRobotInitialTab] = useState<'bots' | 'accounts'>('bots');
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);
  // Tema hitam-oranye adalah tampilan utama Mini App untuk semua
  // (preview disetujui user 23 Des 2026); tidak ada toggle tema lama.
  useEffect(() => {
    document.body.classList.add('jfx-onyx-body');
    return () => document.body.classList.remove('jfx-onyx-body');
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

    if (gateKey) {
      if (!gate) {
        return { allowed: false, redirectTo: 'onboarding' };
      }
      if (!gate.allowed) {
        return {
          allowed: false,
          gate,
          redirectTo:
            isBrokerRequiredGate(gate.key) ||
            gate.reason === 'ib_unverified' ||
            gate.reason === 'membership_inactive' ||
            gate.reason === 'membership_expired'
              ? 'onboarding'
              : 'promotions',
        };
      }
      return { allowed: true };
    }

    if (UNVERIFIED_ALLOWED_VIEWS.has(target)) {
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
      const startParam = getTelegramWebApp()?.initDataUnsafe?.start_param?.trim() || '';
      const startView = STARTAPP_VIEW_MAP[startParam];
      if (startView) {
        if (startParam === 'hubungkan_mt5') setRobotInitialTab('accounts');
        navigateToView(startView);
        return;
      }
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
    try {
      await apiRequest('/api/profile/preferences', {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadDashboard();
    } catch {
      // Preferensi gagal disimpan; dashboard tetap menampilkan nilai lama.
    }
  };

  if (authState === 'authenticating') {
    return (
      <div
        className="min-h-tg-stable flex flex-col items-center justify-center p-6 pt-safe pb-safe px-safe relative overflow-hidden"
        style={{
          background: 'radial-gradient(ellipse 90% 45% at 50% -8%, rgba(249,115,22,0.30), transparent 70%), #050505',
          fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif",
        }}
      >
        <div className="absolute -top-24 -right-24 w-72 h-72 rounded-full bg-[#F97316]/25 blur-3xl pointer-events-none" />
        <div className="absolute -bottom-28 -left-24 w-72 h-72 rounded-full bg-[#F59E0B]/20 blur-3xl pointer-events-none" />
        <div className="relative flex flex-col items-center text-center max-w-xs space-y-5">
          <JfxLogo size={104} />
          <div className="space-y-1.5">
            <h1 className="text-2xl font-black tracking-tight text-white">Juragan <span className="text-[#F97316]">FX</span></h1>
            <p className="text-[11px] font-black tracking-[0.28em] text-[#FFB25E]">FOREX IB PARTNER</p>
          </div>
          <div className="w-48 h-1.5 rounded-full bg-white/20 overflow-hidden">
            <div className="h-full w-1/2 rounded-full bg-gradient-to-r from-[#EA580C] via-[#F97316] to-[#F59E0B] animate-pulse" />
          </div>
          <p className="text-xs font-semibold text-white/85 leading-relaxed">
            Mengautentikasi akun Telegram Anda secara otomatis...
          </p>
        </div>
      </div>
    );
  }

  if (authState === 'auth_failed') {
    return (
      <div
        className="min-h-tg-stable flex flex-col items-center justify-center p-4 pt-safe pb-safe px-safe"
        style={{
          background: 'radial-gradient(ellipse 90% 45% at 50% -8%, rgba(249,115,22,0.30), transparent 70%), #050505',
          fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif",
        }}
      >
        <div className="w-full max-w-md rounded-3xl bg-[#12100D] border border-[#F97316]/35 shadow-[0_0_36px_-14px_rgba(249,115,22,0.7)] p-6 space-y-5 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center justify-center mx-auto text-[#EF4444]">
            <AlertTriangle className="w-6 h-6" />
          </div>
          <div className="space-y-2">
            <h1 className="text-lg font-bold text-[#FFF8F0]">Verifikasi Telegram Gagal</h1>
            <p className="text-xs text-[#B8A99A] leading-relaxed">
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
              className="w-full h-11 rounded-xl bg-gradient-to-r from-[#F97316] via-[#FFB25E] to-[#F97316] text-[#0A0908] text-sm font-bold inline-flex items-center justify-center gap-2 jfx-shimmer"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Coba Lagi</span>
            </button>
            {authConfig.telegramBotUrl && (
              <a
                href={authConfig.telegramBotUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full h-11 rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] text-xs font-semibold text-[#FFF8F0] inline-flex items-center justify-center gap-2 hover:border-[#F97316]/50"
              >
                <Send className="w-4 h-4 text-[#F97316]" />
                <span>Buka Ulang di Telegram</span>
              </a>
            )}
            <button
              onClick={onExitToLanding}
              className="w-full py-2 text-xs text-[#B8A99A] hover:text-[#FFF8F0]"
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
      <div
        className="min-h-tg-stable flex flex-col items-center justify-center p-4 pt-safe pb-safe px-safe relative overflow-hidden"
        style={{
          background: 'radial-gradient(ellipse 90% 45% at 50% -8%, rgba(249,115,22,0.30), transparent 70%), #050505',
          fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif",
        }}
      >
        <div className="relative w-full max-w-md rounded-3xl bg-[#12100D] border border-[#F97316]/35 shadow-[0_0_36px_-14px_rgba(249,115,22,0.7)] p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <JfxLogo size={38} />
              <div>
                <h1 className="text-base font-bold text-[#FFF8F0]">Juragan FX</h1>
                <p className="text-[10px] font-black tracking-[0.24em] text-[#FFB25E]">FOREX IB PARTNER</p>
              </div>
            </div>
            <button onClick={onExitToLanding} className="text-xs text-[#B8A99A] hover:text-[#FFF8F0]">
              Beranda
            </button>
          </div>

          <div className="space-y-2.5">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-[#F97316]/15 border border-[#F97316]/40 text-[11px] font-semibold text-[#FFB25E]">
              <ShieldCheck className="w-3.5 h-3.5" />
              <span>Telegram-Native Authentication</span>
            </div>
            <h2 className="text-lg font-bold text-[#FFF8F0] leading-snug">
              Masuk Otomatis melalui Telegram Mini App
            </h2>
            <p className="text-xs text-[#B8A99A] leading-relaxed">
              Juragan FX menggunakan autentikasi kriptografis native Telegram tanpa form pendaftaran atau kata sandi manual. Daftar lewat link IB dan hubungkan akun broker Exness yang terverifikasi untuk membuka akses VIP, rebate, dan cashback komisi. Tidak ada pembelian VIP berbayar.
            </p>
          </div>

          <div className="space-y-2.5 pt-1">
            {authConfig.telegramBotUrl ? (
              <a
                href={authConfig.telegramBotUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="w-full h-12 rounded-xl bg-gradient-to-r from-[#F97316] via-[#FFB25E] to-[#F97316] text-[#0A0908] text-sm font-bold inline-flex items-center justify-center gap-2 jfx-shimmer shadow-lg"
              >
                <Send className="w-4 h-4" />
                <span>Open in Telegram</span>
                <ExternalLink className="w-3.5 h-3.5 opacity-80" />
              </a>
            ) : (
              <div className="rounded-xl bg-[#0A0908]/80 border border-[#3A2E22] p-3.5 text-xs text-[#B8A99A] space-y-1">
                <div className="font-semibold text-[#FFF8F0]">Buka dari Bot Telegram Juragan FX</div>
                <p>
                  Jalankan aplikasi ini melalui tombol Mini App pada bot Telegram resmi Juragan FX untuk login otomatis.
                </p>
              </div>
            )}

            {authConfig.devPreviewEnabled && (
              <div className="pt-3 border-t border-[#241C15]/80 space-y-2">
                <button
                  onClick={enterDevPreview}
                  disabled={previewLoading}
                  className="w-full h-10 rounded-xl bg-[#171310] border border-[#F97316]/40 text-xs font-semibold text-[#FFB25E] inline-flex items-center justify-center gap-2 hover:bg-[#241C15] disabled:opacity-60"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  <span>
                    {previewLoading
                      ? 'Memuat Preview Sandbox...'
                      : 'AI Studio Dev Preview (Sandbox Only)'}
                  </span>
                </button>
                <p className="text-[10px] text-[#B8A99A] text-center leading-relaxed">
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
      <div className={`min-h-tg-stable pt-safe pb-safe px-safe jfx-onyx`}>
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

  const navItems: Array<{ id: MiniAppView; label: string; icon: React.ReactNode; badge?: number; locked?: boolean }> = [
    { id: 'home', label: t.navHome, icon: <Home className="w-5 h-5" /> },
    { id: 'rewards', label: t.navRewards, icon: <Gift className="w-5 h-5" />, badge: claimableCount, locked: !featureAccess?.gates?.rewards_loyalty?.allowed && !isVipSuperAdmin },
    {
      id: 'wallet',
      label: t.navWallet,
      icon: <Wallet className="w-5 h-5" />,
      locked: !hasBrokerAccess && !featureAccess?.hasEarnedBalance,
    },
    { id: 'referral', label: t.navReferral, icon: <Users className="w-5 h-5" />, locked: !featureAccess?.gates?.referral?.allowed && !isVipSuperAdmin },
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
    ib_dashboard: 'Dashboard IB',
    ib_clients: 'Daftar Klien',
    ib_commission: 'Komisi Hari Ini',
    ib_level: 'Level & Rank',
    lot_calculator: 'Kalkulator Lot',
    robot: 'Robot Trading',
    ganti_ib: 'Ganti IB',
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
    ? 'Admin'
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
    <div className={`min-h-tg-stable flex flex-col text-[#FFF8F0] jfx-onyx`}>
      {/* Header hitam-oranye sesuai preview: logo perisai JFX asli transparan,
          Juragan FX (FX oranye) FOREX IB PARTNER, badge Exness, notifikasi, avatar. */}
      <header className="sticky top-0 z-30 shrink-0 backdrop-blur-xl pt-safe px-safe jfx-onyx-header">
        <div className="max-w-5xl mx-auto px-4 h-[58px] flex items-center justify-between gap-2.5 sm:gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {isSecondary ? (
              <>
                <button
                  onClick={() => {
                    hapticTap();
                    setView('home');
                  }}
                  className="min-w-[40px] min-h-[40px] -ml-2 flex items-center justify-center text-[#FFB25E] shrink-0"
                  aria-label="Kembali ke Beranda"
                >
                  <ArrowLeft className="w-5 h-5" />
                </button>
                <span className="text-sm font-black text-white truncate whitespace-nowrap">{viewTitleMap[view]}</span>
              </>
            ) : (
              <>
                <img
                  src="/assets/jfx-logo-onyx-20261223.png"
                  alt="Juragan FX"
                  className="w-10 h-10 object-contain shrink-0 drop-shadow-[0_0_12px_rgba(249,115,22,0.55)]"
                />
                <span className="min-w-0 leading-none">
                  <span className="block text-[17px] font-black tracking-tight text-white whitespace-nowrap">
                    Juragan <span className="text-[#F97316]">FX</span>
                  </span>
                  <span className="block text-[8.5px] font-black tracking-[0.26em] text-[#FFB25E] mt-1 whitespace-nowrap">
                    FOREX IB PARTNER
                  </span>
                </span>
              </>
            )}
          </div>

          <div className="flex items-center gap-1.5 sm:gap-2 text-xs shrink-0">
            {isSecondary ? (
              <button
                onClick={() => navigateToView('vip')}
                className={`px-2.5 py-1.5 rounded-full border font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 ${
                  hasMembershipAccess
                    ? 'bg-[#F97316]/15 border-[#F97316]/50 text-[#FFB25E]'
                    : 'bg-[#12100D] border-[#F97316]/35 text-[#EDE4D8]'
                }`}
              >
                {hasMembershipAccess ? <Crown className="w-3 h-3 text-[#F97316]" /> : <Lock className="w-3 h-3 text-[#FFB25E]" />}
                <span>{headerStatusLabel}</span>
              </button>
            ) : (
              <span className="hidden min-[400px]:inline-flex items-center px-2.5 py-1.5 rounded-full bg-black border border-[#F97316]/40 shrink-0">
                <BrokerLogo code="exness" compact className="h-5" />
              </span>
            )}
            <button
              onClick={() => navigateToView('notifications')}
              className="relative w-10 h-10 rounded-full bg-[#12100D] border border-[#F97316]/40 flex items-center justify-center text-[#FFB25E] shrink-0 active:scale-95 transition-transform"
              aria-label="Notifikasi"
            >
              <Bell className="w-5 h-5" />
              {dashboard.unreadNotifications > 0 && (
                <span className="absolute -top-1 -right-1 min-w-[17px] h-[17px] px-1 rounded-full bg-gradient-to-r from-[#F97316] to-[#F59E0B] text-black text-[9px] font-black flex items-center justify-center tabular-nums">
                  {dashboard.unreadNotifications}
                </span>
              )}
            </button>
            <button
              onClick={() => navigateToView('profile')}
              className="shrink-0 active:scale-95 transition-transform"
              aria-label="Profil saya"
            >
              {dashboard.user.photoUrl ? (
                <img
                  src={dashboard.user.photoUrl}
                  alt={dashboard.user.firstName}
                  className="w-10 h-10 rounded-full object-cover border-2 border-[#F97316]/70"
                />
              ) : (
                <span className="w-10 h-10 rounded-full bg-gradient-to-br from-[#F97316] to-[#F59E0B] text-black font-black flex items-center justify-center border-2 border-[#FFB25E]/60">
                  {(dashboard.user.firstName || 'J').slice(0, 1).toUpperCase()}
                </span>
              )}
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
          <div className="mb-4 rounded-xl bg-[#F97316]/10 border border-[#F97316]/40 px-3.5 py-2.5 flex items-center justify-between gap-3 text-[11px] text-[#FFB25E]">
            <div>
              <span className="font-bold">DEV PREVIEW · SANDBOX</span>
              <span className="text-[#B8A99A] ml-2">
                Mode pengembangan AI Studio — nonaktif di produksi dan tidak mengakses data finansial riil.
              </span>
            </div>
          </div>
        )}

        {view === 'home' && (
          <BetaHub data={dashboard} onNavigate={navigateToView} />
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
        {view === 'ib_dashboard' &&
          renderGatedView('ib_dashboard', <IbDashboardView data={dashboard} onNavigate={navigateToView} />)}
        {view === 'ib_clients' && renderGatedView('ib_clients', <IbClientsView data={dashboard} />)}
        {view === 'ib_commission' && renderGatedView('ib_commission', <IbCommissionView data={dashboard} />)}
        {view === 'ib_level' && <IbLevelRankView data={dashboard} onNavigate={navigateToView} />}
        {view === 'lot_calculator' && <LotCalculatorView />}
        {view === 'robot' &&
          renderGatedView(
            'robot',
            <RobotTradingView data={dashboard} onNavigate={navigateToView} initialTab={robotInitialTab} />
          )}
        {view === 'ganti_ib' && <GantiIbView brokers={dashboard.brokers} />}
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
        {view === 'calculators' &&
          renderGatedView(
            'calculators',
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
        {view === 'academy' && renderGatedView('academy', <AcademyView lang={lang} />)}
        {view === 'promotions' && <PromotionsAndMembershipView lang={lang} />}
        {view === 'leaderboard' && renderGatedView('leaderboard', <LeaderboardView lang={lang} />)}
        {view === 'support' && <SupportView lang={lang} />}
        {view === 'notifications' && (
          <NotificationsView lang={lang} onRead={loadDashboard} />
        )}
        {view === 'terms' && (
          <div className="rounded-2xl jfx-glass p-5 space-y-3 text-xs text-[#B8A99A] leading-relaxed">
            <h2 className="text-sm font-bold text-[#FFF8F0]">{t.terms}</h2>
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
              await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
              setUserSessionToken(null);
              setDashboard(null);
              setAuthState('outside_telegram');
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
      {view !== 'signals' && hasMembershipAccess && (
        <PublicAiChatbot
          lang={lang}
          containerClassName="fixed bottom-[calc(64px+var(--jfx-inset-bottom)+12px)] right-3 sm:right-5 z-40 flex flex-col items-end"
        />
      )}

      {/* Fixed 5-Item Mobile Glass Bottom Navigation with Telegram Safe Area Inset */}
      <nav className={`fixed bottom-0 left-0 right-0 z-40 backdrop-blur-xl pb-safe px-safe jfx-onyx-nav`}>
        <div className="max-w-5xl mx-auto grid grid-cols-5 h-[60px] items-center">
          {navItems.map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                onClick={() => navigateToView(item.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 h-full min-h-[44px] transition-colors ${
                  active ? 'jfx-onyx-nav-active' : 'text-[#B8A99A] hover:text-white'
                }`}
              >
                <div className="relative">
                  {item.icon}
                  {item.locked && (
                    <span
                      className="absolute -top-1 -right-1.5 w-3.5 h-3.5 rounded-full bg-black border border-[#F97316]/50 flex items-center justify-center"
                      aria-hidden="true"
                    >
                      <Lock className="w-2 h-2 text-[#C2703D]" />
                    </span>
                  )}
                  {!item.locked && item.badge && item.badge > 0 ? (
                    <span className="absolute -top-1.5 -right-2 min-w-[16px] h-[16px] px-1 rounded-full bg-gradient-to-r from-[#F97316] to-[#F59E0B] text-black text-[9px] font-black flex items-center justify-center jfx-badge-pulse tabular-nums">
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
