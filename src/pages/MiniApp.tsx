import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  ArrowLeft,
  Briefcase,
  Crown,
  ExternalLink,
  Gift,
  Home,
  RefreshCw,
  Send,
  ShieldCheck,
  Sparkles,
  User,
  Wallet,
} from 'lucide-react';
import { CalculatorsModule } from '../components/CalculatorsModule.tsx';
import { JfxLogo } from '../components/BrandAssets.tsx';
import { BrokersTab, TradingAccountsView } from '../components/miniapp/BrokersAndAccounts.tsx';
import { BadgesView, VipCommunityView } from '../components/miniapp/CommunityAndBadgesView.tsx';
import { HomeTab } from '../components/miniapp/HomeTab.tsx';
import { RiskGuardianView, SmartJournalView } from '../components/miniapp/JournalAndRiskView.tsx';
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
import { DashboardPayload, MiniAppView } from '../components/miniapp/types.ts';
import { VipChatView } from '../components/miniapp/VipChatView.tsx';
import { VipClubView } from '../components/miniapp/VipClubView.tsx';
import { ReferralTab, WalletTab } from '../components/miniapp/WalletAndReferral.tsx';
import { apiRequest, getUserSessionToken, setUserSessionToken } from '../lib/api.ts';
import { DICTIONARY, DisplayCurrency, Lang } from '../lib/i18n.ts';
import {
  getTelegramWebApp,
  hapticResult,
  hapticTap,
  hideTelegramBackButton,
  initTelegramWebApp,
  isInsideTelegramApp,
  showTelegramBackButton,
} from '../lib/telegram.ts';

const PRIMARY_TABS: MiniAppView[] = ['home', 'brokers', 'rewards', 'wallet', 'profile'];

type AuthState = 'authenticating' | 'authenticated' | 'auth_failed' | 'outside_telegram';

interface PublicAuthConfig {
  telegramBotUrl: string | null;
  telegramBotUsername: string | null;
  telegramMiniAppShortName: string | null;
  devPreviewEnabled: boolean;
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

  const loadDashboard = useCallback(async () => {
    const res = await apiRequest<DashboardPayload>('/api/dashboard');
    setDashboard(res);
  }, []);

  const authenticateWithTelegram = useCallback(async () => {
    setAuthState('authenticating');
    setAuthError('');

    const tg = initTelegramWebApp();

    // Fetch public non-secret Telegram bot link & dev preview capability
    apiRequest<PublicAuthConfig>('/api/auth/config', { authMode: 'none' })
      .then(setAuthConfig)
      .catch(() => {});

    const existingToken = getUserSessionToken();
    if (existingToken) {
      try {
        await loadDashboard();
        setAuthState('authenticated');
        return;
      } catch {
        setUserSessionToken(null);
      }
    }

    const rawInitData = tg?.initData?.trim() || '';
    if (rawInitData) {
      try {
        const res = await apiRequest<{ token: string }>('/api/auth/telegram', {
          method: 'POST',
          authMode: 'none',
          body: JSON.stringify({ initData: rawInitData }),
        });
        setUserSessionToken(res.token);
        await loadDashboard();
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

  // Version-checked Telegram BackButton integration for secondary views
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

  // 1. Premium Juragan FX Splash Screen during automatic Telegram authentication
  if (authState === 'authenticating') {
    return (
      <div className="min-h-[100dvh] bg-[#070B12] flex flex-col items-center justify-center p-6 relative overflow-hidden">
        <div className="absolute inset-0 bg-[radial-gradient(circle_at_top,rgba(212,175,55,0.16),transparent_55%)] pointer-events-none" />
        <div className="relative flex flex-col items-center text-center max-w-xs space-y-5">
          <div className="relative">
            <div className="absolute -inset-4 rounded-full bg-[#D4AF37]/20 blur-xl animate-pulse" />
            <div className="relative w-20 h-20 rounded-2xl jfx-glass-gold flex items-center justify-center shadow-2xl">
              <JfxLogo size={52} />
            </div>
          </div>

          <div className="space-y-1.5">
            <h1 className="text-xl font-extrabold tracking-tight text-[#F8FAFC]">
              Juragan FX
            </h1>
            <p className="text-xs font-medium text-[#D4AF37] tracking-wide">
              Trade Smart. Earn More.
            </p>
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

  // 2. Retry Screen when Telegram verification fails or expires
  if (authState === 'auth_failed') {
    return (
      <div className="min-h-[100dvh] bg-[#070B12] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl jfx-glass-gold p-6 space-y-5 text-center">
          <div className="w-12 h-12 rounded-2xl bg-[#EF4444]/15 border border-[#EF4444]/40 flex items-center justify-center mx-auto text-[#EF4444]">
            <AlertTriangle className="w-6 h-6" />
          </div>

          <div className="space-y-2">
            <h1 className="text-lg font-bold text-[#F8FAFC]">
              Verifikasi Telegram Gagal
            </h1>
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

  // 3. Outside Telegram Welcome Page (No manual email/password forms)
  if (authState === 'outside_telegram') {
    return (
      <div className="min-h-[100dvh] bg-[#070B12] flex flex-col items-center justify-center p-4 relative overflow-hidden">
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
            <button
              onClick={onExitToLanding}
              className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]"
            >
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
              Juragan FX menggunakan autentikasi kriptografis native Telegram tanpa form pendaftaran atau kata sandi manual. Pantau rebate cashback Exness & HFM, status VIP, dan penarikan dana langsung dari Telegram Anda.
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
                <div className="font-semibold text-[#F8FAFC]">
                  Buka dari Bot Telegram Juragan FX
                </div>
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
      <div className="min-h-[100dvh] bg-[#070B12] p-4 max-w-4xl mx-auto space-y-4">
        <div className="h-12 rounded-xl jfx-skeleton" />
        <div className="h-44 rounded-2xl jfx-skeleton" />
        <div className="h-28 rounded-2xl jfx-skeleton" />
        <div className="h-32 rounded-2xl jfx-skeleton" />
      </div>
    );
  }

  const isSecondary = !PRIMARY_TABS.includes(view);
  const claimableCount = dashboard.rewardPoints?.claimableCount || 0;

  const navItems: Array<{ id: MiniAppView; label: string; icon: React.ReactNode; badge?: number }> = [
    { id: 'home', label: t.navHome, icon: <Home className="w-5 h-5" /> },
    { id: 'brokers', label: t.navBrokers, icon: <Briefcase className="w-5 h-5" /> },
    { id: 'rewards', label: t.navRewards, icon: <Gift className="w-5 h-5" />, badge: claimableCount },
    { id: 'wallet', label: t.navWallet, icon: <Wallet className="w-5 h-5" /> },
    { id: 'profile', label: t.navProfile, icon: <User className="w-5 h-5" /> },
  ];

  const viewTitleMap: Record<MiniAppView, string> = {
    home: 'Juragan FX',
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

  return (
    <div className="min-h-[100dvh] text-[#F8FAFC] pb-28">
      {/* Compact Sticky Glass Top Bar */}
      <header className="sticky top-0 z-30 h-13 bg-[#070B12]/85 backdrop-blur-xl border-b border-[#D4AF37]/20 pt-safe">
        <div className="max-w-5xl mx-auto px-4 h-full flex items-center justify-between gap-4">
          <div className="flex items-center gap-2.5 min-w-0">
            {isSecondary ? (
              <button
                onClick={() => {
                  hapticTap();
                  setView('home');
                }}
                className="p-2 -ml-2 text-[#94A3B8] hover:text-[#F8FAFC]"
                aria-label="Back"
              >
                <ArrowLeft className="w-5 h-5" />
              </button>
            ) : (
              <JfxLogo size={28} />
            )}
            <span className="text-sm font-bold text-[#F8FAFC] truncate">{viewTitleMap[view]}</span>
          </div>

          <div className="flex items-center gap-2 text-xs shrink-0">
            <button
              onClick={() => {
                hapticTap();
                setView('vip');
              }}
              className="px-2.5 py-1 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/40 font-semibold text-[#F3D97E] inline-flex items-center gap-1"
            >
              <Crown className="w-3 h-3" />
              <span>{dashboard.user.membershipTier}</span>
            </button>
            <button
              onClick={() => {
                hapticTap();
                updatePref({ currency: currency === 'USD' ? 'IDR' : 'USD' });
              }}
              className="px-2.5 py-1 rounded-lg jfx-glass font-mono-num text-[#D4AF37]"
            >
              {currency}
            </button>
            <button
              onClick={onExitToLanding}
              className="hidden sm:inline-flex px-2.5 py-1 rounded-lg text-[#94A3B8] hover:text-[#F8FAFC]"
            >
              Landing
            </button>
          </div>
        </div>
      </header>

      {/* Main Content with Smooth Tab Transition */}
      <main key={view} className="max-w-5xl mx-auto px-4 pt-4 jfx-tab-enter">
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

        {view === 'home' && (
          <HomeTab
            data={dashboard}
            lang={lang}
            currency={currency}
            usdToIdrRate={usdToIdrRate}
            hideBalances={hideBalances}
            onToggleHide={() => updatePref({ hideBalances: !hideBalances })}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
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

        {view === 'vip' && (
          <VipClubView
            lang={lang}
            initialVip={dashboard.vip}
            rebateConfig={dashboard.rebateConfig}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}

        {view === 'rewards' && (
          <RewardsCenterView
            lang={lang}
            referralCode={dashboard.user.referralCode}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
            onUpdated={loadDashboard}
          />
        )}

        {view === 'accounts' && (
          <TradingAccountsView
            brokers={dashboard.brokers}
            lang={lang}
            onChanged={loadDashboard}
          />
        )}

        {(view === 'wallet' || view === 'cashback') && (
          <WalletTab
            lang={lang}
            currency={currency}
            usdToIdrRate={usdToIdrRate}
            hideBalances={hideBalances}
            initialSubTab={view === 'cashback' ? 'cashback' : 'overview'}
            rewardPointsBalance={dashboard.rewardPoints?.balance || 0}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
            onBalanceChanged={loadDashboard}
          />
        )}

        {view === 'referral' && <ReferralTab lang={lang} />}
        {view === 'market' && <MarketOverviewView lang={lang} />}
        {view === 'signals' && (
          <SignalsIntelligenceView
            lang={lang}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}
        {view === 'scanner' && (
          <MarketScannerView
            lang={lang}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}
        {view === 'ai_outlook' && (
          <AiOutlookAndNewsView
            lang={lang}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}
        {view === 'journal' && (
          <SmartJournalView
            lang={lang}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}
        {view === 'risk_guardian' && (
          <RiskGuardianView
            lang={lang}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}
        {view === 'community' && (
          <VipCommunityView
            lang={lang}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}
        {view === 'vip_chat' && (
          <VipChatView
            lang={lang}
            currentUserId={dashboard.user.id}
            isDevPreview={Boolean(dashboard.isDevPreview)}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}
        {view === 'badges' && <BadgesView lang={lang} />}
        {view === 'calendar' && <EconomicCalendarView lang={lang} />}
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
        {view === 'leaderboard' && <LeaderboardView lang={lang} />}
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
            onProfileUpdated={loadDashboard}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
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

      {/* Fixed 5-Item Mobile Glass Bottom Navigation with Safe Area Inset */}
      <nav className="fixed bottom-0 left-0 right-0 z-40 bg-[#0B111C]/90 backdrop-blur-xl border-t border-[#D4AF37]/20 pb-safe">
        <div className="max-w-5xl mx-auto grid grid-cols-5 h-15 items-center">
          {navItems.map((item) => {
            const active = view === item.id;
            return (
              <button
                key={item.id}
                onClick={() => {
                  hapticTap();
                  setView(item.id);
                }}
                className={`relative flex flex-col items-center justify-center gap-0.5 h-full transition-colors ${
                  active ? 'text-[#F3D97E]' : 'text-[#94A3B8] hover:text-[#F8FAFC]'
                }`}
              >
                <div className="relative">
                  {item.icon}
                  {item.badge && item.badge > 0 ? (
                    <span className="absolute -top-1.5 -right-2 min-w-[16px] h-[16px] px-1 rounded-full bg-[#D4AF37] text-[#080D15] text-[9px] font-extrabold flex items-center justify-center jfx-badge-pulse tabular-nums">
                      {item.badge}
                    </span>
                  ) : null}
                </div>
                <span className="text-[10px] font-semibold tracking-tight">{item.label}</span>
              </button>
            );
          })}
        </div>
      </nav>
    </div>
  );
}
