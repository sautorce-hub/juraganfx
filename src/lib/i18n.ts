export type Lang = 'id' | 'en';
export type DisplayCurrency = 'USD' | 'IDR';

export const DICTIONARY = {
  id: {
    brandTagline: 'Trade Smart. Earn More.',
    navHome: 'Beranda',
    navBrokers: 'Broker',
    navRewards: 'Reward',
    navWallet: 'Dompet',
    navReferral: 'Referral',
    navProfile: 'Profil',
    welcome: 'Selamat datang,',
    availableCashback: 'Cashback Tersedia',
    pendingCashback: 'Cashback Pending',
    lifetimeCashback: 'Total Cashback',
    verifiedVolume: 'Volume Terverifikasi',
    linkedAccounts: 'Akun Terhubung',
    totalReferrals: 'Total Referral',
    withdraw: 'Tarik Dana',
    history: 'Riwayat',
    cashbackChart: 'Analitik Cashback',
    partnerBrokers: 'Broker Partner',
    quickAccess: 'Akses Cepat',
    marketOverview: 'Ringkasan Pasar',
    tradingSignals: 'Sinyal & Analisis',
    economicCalendar: 'Kalender Ekonomi',
    calculators: 'Kalkulator Trading',
    academy: 'Akademi Trading',
    leaderboard: 'Papan Peringkat',
    promotions: 'Promosi & VIP Club',
    vipClub: 'VIP Club',
    rewardsCenter: 'Pusat Reward',
    support: 'Bantuan & Tiket',
    tradingAccounts: 'Akun Trading',
    cashbackCenter: 'Pusat Cashback',
    notifications: 'Notifikasi',
    terms: 'Syarat & Ketentuan',
    openAccount: 'Buka Akun',
    linkAccount: 'Tautkan Akun',
    noData: 'Belum ada data transaksi.',
    riskDisclaimer:
      'Peringatan Risiko: Trading Forex dan CFD dengan leverage memiliki risiko kerugian tinggi. Juragan FX adalah Introducing Broker (IB), bukan broker eksekusi, dan tidak menerima deposit dana trading maupun menjanjikan keuntungan pasti.',
  },
  en: {
    brandTagline: 'Trade Smart. Earn More.',
    navHome: 'Home',
    navBrokers: 'Brokers',
    navRewards: 'Rewards',
    navWallet: 'Wallet',
    navReferral: 'Referral',
    navProfile: 'Profile',
    welcome: 'Welcome back,',
    availableCashback: 'Available Cashback',
    pendingCashback: 'Pending Cashback',
    lifetimeCashback: 'Lifetime Cashback',
    verifiedVolume: 'Verified Volume',
    linkedAccounts: 'Linked Accounts',
    totalReferrals: 'Total Referrals',
    withdraw: 'Withdraw',
    history: 'History',
    cashbackChart: 'Cashback Analytics',
    partnerBrokers: 'Partner Brokers',
    quickAccess: 'Quick Access',
    marketOverview: 'Market Overview',
    tradingSignals: 'Trading Signals',
    economicCalendar: 'Economic Calendar',
    calculators: 'Trading Calculators',
    academy: 'Trading Academy',
    leaderboard: 'Leaderboard',
    promotions: 'Promotions & VIP Club',
    vipClub: 'VIP Club',
    rewardsCenter: 'Reward Center',
    support: 'Customer Support',
    tradingAccounts: 'Trading Accounts',
    cashbackCenter: 'Cashback Center',
    notifications: 'Notifications',
    terms: 'Terms & Conditions',
    openAccount: 'Open Account',
    linkAccount: 'Link Account',
    noData: 'No records available yet.',
    riskDisclaimer:
      'Risk Disclosure: Trading leveraged Forex and CFDs carries high risk of loss. Juragan FX operates solely as an Introducing Broker (IB), not an executing broker, and never accepts trading deposits or guarantees returns.',
  },
} as const;

export function formatMoney(
  usdValue: string | number,
  currency: DisplayCurrency,
  usdToIdrRate: number | null,
  masked = false
): string {
  if (masked) return '••••••';
  const num = Number(usdValue || 0);
  if (currency === 'IDR' && usdToIdrRate && usdToIdrRate > 0) {
    const idr = Math.round(num * usdToIdrRate);
    return `Rp ${idr.toLocaleString('id-ID')}`;
  }
  return `$${num.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
}
