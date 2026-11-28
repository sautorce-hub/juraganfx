import React, { useEffect, useState } from 'react';
import {
  ArrowLeft,
  Briefcase,
  Crown,
  Gift,
  Home,
  User,
  Wallet,
} from 'lucide-react';
import { CalculatorsModule } from '../components/CalculatorsModule.tsx';
import { JfxLogo } from '../components/BrandAssets.tsx';
import { BrokersTab, TradingAccountsView } from '../components/miniapp/BrokersAndAccounts.tsx';
import { HomeTab } from '../components/miniapp/HomeTab.tsx';
import { RewardsCenterView } from '../components/miniapp/RewardsCenterView.tsx';
import {
  AcademyView,
  EconomicCalendarView,
  LeaderboardView,
  MarketOverviewView,
  NotificationsView,
  ProfileTab,
  PromotionsAndMembershipView,
  SupportView,
  TradingSignalsView,
} from '../components/miniapp/SecondaryViews.tsx';
import { DashboardPayload, MiniAppView } from '../components/miniapp/types.ts';
import { VipClubView } from '../components/miniapp/VipClubView.tsx';
import { ReferralTab, WalletTab } from '../components/miniapp/WalletAndReferral.tsx';
import { apiRequest, getUserSessionToken, setUserSessionToken } from '../lib/api.ts';
import { DICTIONARY, DisplayCurrency, Lang } from '../lib/i18n.ts';
import { getTelegramWebApp, hapticTap, initTelegramWebApp } from '../lib/telegram.ts';

const PRIMARY_TABS: MiniAppView[] = ['home', 'brokers', 'rewards', 'wallet', 'profile'];

export function MiniApp({ onExitToLanding }: { onExitToLanding: () => void }) {
  const [authState, setAuthState] = useState<'checking' | 'authenticated' | 'browser_login'>('checking');
  const [authError, setAuthError] = useState('');
  const [browserMode, setBrowserMode] = useState<'login' | 'register'>('login');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [firstName, setFirstName] = useState('');
  const [referralCode, setReferralCode] = useState('');

  const [view, setView] = useState<MiniAppView>('home');
  const [dashboard, setDashboard] = useState<DashboardPayload | null>(null);

  const loadDashboard = async () => {
    const res = await apiRequest<DashboardPayload>('/api/dashboard');
    setDashboard(res);
  };

  useEffect(() => {
    const tg = initTelegramWebApp();
    const urlParams = new URLSearchParams(window.location.search);
    const refParam = urlParams.get('ref') || tg?.initDataUnsafe?.start_param || '';
    if (refParam) setReferralCode(refParam.replace(/^ref_/i, ''));

    const existing = getUserSessionToken();
    if (existing) {
      setAuthState('authenticated');
      loadDashboard().catch(() => {
        setUserSessionToken(null);
        setAuthState('browser_login');
      });
      return;
    }

    if (tg?.initData) {
      apiRequest<{ token: string }>('/api/auth/telegram', {
        method: 'POST',
        authMode: 'none',
        body: JSON.stringify({ initData: tg.initData }),
      })
        .then(async (res) => {
          setUserSessionToken(res.token);
          await loadDashboard();
          setAuthState('authenticated');
        })
        .catch((err) => {
          setAuthError(err instanceof Error ? err.message : 'Telegram authentication failed');
          setAuthState('browser_login');
        });
    } else {
      setAuthState('browser_login');
    }
  }, []);

  // Telegram BackButton integration for secondary views
  useEffect(() => {
    const tg = getTelegramWebApp();
    if (!tg?.BackButton) return;
    const handleBack = () => setView('home');
    if (!PRIMARY_TABS.includes(view)) {
      tg.BackButton.show();
      tg.BackButton.onClick(handleBack);
    } else {
      tg.BackButton.hide();
    }
    return () => {
      tg.BackButton?.offClick(handleBack);
    };
  }, [view]);

  const handleBrowserAuth = async (e: React.FormEvent) => {
    e.preventDefault();
    setAuthError('');
    try {
      const endpoint = browserMode === 'register' ? '/api/auth/browser/register' : '/api/auth/browser/login';
      const body =
        browserMode === 'register'
          ? { email, password, firstName, referralCode: referralCode || undefined }
          : { email, password };

      const res = await apiRequest<{ token: string }>(endpoint, {
        method: 'POST',
        authMode: 'none',
        body: JSON.stringify(body),
      });
      setUserSessionToken(res.token);
      await loadDashboard();
      setAuthState('authenticated');
    } catch (err) {
      setAuthError(err instanceof Error ? err.message : 'Authentication failed');
    }
  };

  const lang: Lang = dashboard?.preferences?.language || 'id';
  const currency: DisplayCurrency = dashboard?.preferences?.currency || 'USD';
  const hideBalances = dashboard?.preferences?.hideBalances || false;
  const usdToIdrRate = dashboard?.exchangeRate?.available && dashboard.exchangeRate.rate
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

  if (authState === 'checking') {
    return (
      <div className="min-h-[100dvh] bg-[#080D15] flex flex-col items-center justify-center p-6 space-y-3">
        <JfxLogo size={48} />
        <p className="text-xs text-[#94A3B8]">Memverifikasi sesi Juragan FX...</p>
      </div>
    );
  }

  if (authState === 'browser_login') {
    return (
      <div className="min-h-[100dvh] bg-[#080D15] flex flex-col items-center justify-center p-4">
        <div className="w-full max-w-md rounded-2xl bg-[#17212F] border border-slate-800 p-6 space-y-5">
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <JfxLogo size={36} />
              <div>
                <h1 className="text-base font-bold text-[#F8FAFC]">Juragan FX</h1>
                <p className="text-[11px] text-[#94A3B8]">Trade Smart. Earn More.</p>
              </div>
            </div>
            <button onClick={onExitToLanding} className="text-xs text-[#94A3B8] hover:text-[#F8FAFC]">
              Beranda
            </button>
          </div>

          <div className="flex p-1 rounded-xl bg-[#080D15] border border-slate-800">
            <button
              onClick={() => setBrowserMode('login')}
              className={`flex-1 py-2 rounded-lg text-xs font-semibold ${
                browserMode === 'login' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8]'
              }`}
            >
              Masuk
            </button>
            <button
              onClick={() => setBrowserMode('register')}
              className={`flex-1 py-2 rounded-lg text-xs font-semibold ${
                browserMode === 'register' ? 'bg-[#D4AF37] text-[#080D15]' : 'text-[#94A3B8]'
              }`}
            >
              Daftar Akun
            </button>
          </div>

          <form onSubmit={handleBrowserAuth} className="space-y-3">
            {browserMode === 'register' && (
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Nama Depan</label>
                <input
                  type="text"
                  required
                  value={firstName}
                  onChange={(e) => setFirstName(e.target.value)}
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
                />
              </div>
            )}
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Email</label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              />
            </div>
            <div>
              <label className="block text-xs text-[#94A3B8] mb-1">Password (min. 8 karakter)</label>
              <input
                type="password"
                required
                minLength={8}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm text-[#F8FAFC]"
              />
            </div>
            {browserMode === 'register' && (
              <div>
                <label className="block text-xs text-[#94A3B8] mb-1">Kode Referral (Opsional)</label>
                <input
                  type="text"
                  value={referralCode}
                  onChange={(e) => setReferralCode(e.target.value)}
                  placeholder="JFX..."
                  className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2.5 text-sm font-mono-num text-[#F8FAFC]"
                />
              </div>
            )}

            {authError && <p className="text-xs text-[#EF4444]">{authError}</p>}

            <button
              type="submit"
              className="w-full h-11 rounded-xl bg-[#D4AF37] text-[#080D15] text-sm font-bold"
            >
              {browserMode === 'register' ? 'Buat Akun Juragan FX' : 'Masuk ke Dashboard'}
            </button>
          </form>

          <p className="text-[11px] text-[#94A3B8] text-center leading-relaxed">
            Di dalam Telegram Mini App, akun Anda terotentikasi otomatis melalui tanda tangan kriptografis Telegram initData.
          </p>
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
            lang={lang}
            onAccountLinked={loadDashboard}
          />
        )}

        {view === 'vip' && (
          <VipClubView
            lang={lang}
            initialVip={dashboard.vip}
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
          <TradingSignalsView
            lang={lang}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
          />
        )}
        {view === 'calendar' && <EconomicCalendarView lang={lang} />}
        {view === 'calculators' && <CalculatorsModule lang={lang} usdToIdrRate={usdToIdrRate} />}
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
              Cashback rebates apply strictly to confirmed IB commissions on trading accounts verified under the Juragan FX partner network. Withdrawals require verified payout account ownership and comply with AML screening.
            </p>
          </div>
        )}

        {view === 'profile' && (
          <ProfileTab
            data={dashboard}
            lang={lang}
            currency={currency}
            onPrefChange={updatePref}
            onNavigate={(v) => {
              hapticTap();
              setView(v);
            }}
            onLogout={async () => {
              await apiRequest('/api/auth/logout', { method: 'POST' }).catch(() => {});
              setUserSessionToken(null);
              setAuthState('browser_login');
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
