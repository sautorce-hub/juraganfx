import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowRightLeft,
  Award, Bell, BookOpen, Bot, CalendarDays, Calculator, ChevronDown, Copy, CreditCard, Crown,
  DollarSign, Flame, Gift, GraduationCap, Headphones, HelpCircle, Landmark, LayoutDashboard,
  LineChart, Link2, LayoutGrid, ListChecks, Lock, MessageCircle, Palette, PlusCircle, Rocket,
  ShieldCheck, Sparkles, Sun, Target, TrendingUp, Trophy, Users, Wallet, X, Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { FeatureGateKey } from '../../lib/featureGates.ts';
import { VIEW_GATE_MAP } from './HomeTab.tsx';
import type { DashboardPayload, FeatureGateStatusDto, MiniAppView } from './types.ts';

/**
 * Beranda Juragan FX tema hitam-oranye (sesuai preview yang disetujui user):
 * header brand di MiniApp, sapaan + chip ID IB/referral, kartu XAU live,
 * kartu saldo terpisah, grid Menu IB 8, banner Program IB + Robot Trading,
 * lalu menu utama 11 + Lainnya + hub fitur 20.
 * Semua panel membaca/menulis API member (/api/member/*) yang tersimpan di
 * Postgres. Posisi terminal adalah latihan (paper) dengan harga asli,
 * bukan order broker. Angka contoh preview tidak dipakai; data asli saja.
 */

// Personalisasi tetap di keluarga hitam-oranye; tidak ada tema ungu/biru lagi.
const THEMES = [
  { id: 'hitam-oranye', name: 'Hitam-Oranye', grad: 'radial-gradient(ellipse 90% 42% at 50% -6%, rgba(249,115,22,0.28), transparent 70%), #050505' },
  { id: 'hitam-emas', name: 'Hitam-Emas', grad: 'radial-gradient(ellipse 90% 42% at 50% -6%, rgba(245,158,11,0.26), transparent 70%), #070604' },
  { id: 'arang-amber', name: 'Arang-Amber', grad: 'radial-gradient(ellipse 90% 42% at 50% -6%, rgba(234,88,12,0.22), transparent 70%), #0B0908' },
];

const TIERS = [
  { name: 'Bronze', pct: 40, cap: 50 },
  { name: 'Silver', pct: 50, cap: 60 },
  { name: 'Gold', pct: 60, cap: 70 },
  { name: 'Platinum', pct: 65, cap: 75 },
  { name: 'Diamond', pct: 70, cap: 80 },
];

type FeatureId =
  | 'alert' | 'journal' | 'signalroom' | 'risk' | 'leaderboard' | 'missions'
  | 'aichart' | 'calendar' | 'rebate' | 'tier' | 'personal' | 'terminal'
  | 'assistant' | 'notif' | 'gamify' | 'walletx' | 'onboarding' | 'theme'
  | 'community' | 'premium';

const FEATURES: Array<{ id: FeatureId; name: string; icon: React.ReactNode; color: string }> = [
  { id: 'alert', name: 'Smart Alert XAU', icon: <Bell className="w-5 h-5" />, color: '#f43f5e' },
  { id: 'journal', name: 'Jurnal Trading', icon: <ListChecks className="w-5 h-5" />, color: '#10B981' },
  { id: 'signalroom', name: 'Signal Room VIP', icon: <Target className="w-5 h-5" />, color: '#F97316' },
  { id: 'risk', name: 'Kalkulator Risiko', icon: <Calculator className="w-5 h-5" />, color: '#f59e0b' },
  { id: 'leaderboard', name: 'Leaderboard', icon: <Trophy className="w-5 h-5" />, color: '#eab308' },
  { id: 'missions', name: 'Misi Harian', icon: <Flame className="w-5 h-5" />, color: '#f97316' },
  { id: 'aichart', name: 'AI Analisis Chart', icon: <LineChart className="w-5 h-5" />, color: '#F59E0B' },
  { id: 'calendar', name: 'Kalender XAU', icon: <CalendarDays className="w-5 h-5" />, color: '#ef4444' },
  { id: 'rebate', name: 'Simulator Rebate', icon: <Gift className="w-5 h-5" />, color: '#22c55e' },
  { id: 'tier', name: 'Tantangan Tier', icon: <Crown className="w-5 h-5" />, color: '#F97316' },
  { id: 'personal', name: 'Beranda Personal', icon: <Sparkles className="w-5 h-5" />, color: '#F59E0B' },
  { id: 'terminal', name: 'Terminal XAU', icon: <LineChart className="w-5 h-5" />, color: '#F97316' },
  { id: 'assistant', name: 'AI Assistant', icon: <Bot className="w-5 h-5" />, color: '#ec4899' },
  { id: 'notif', name: 'Notifikasi Pintar', icon: <Bell className="w-5 h-5" />, color: '#EA580C' },
  { id: 'gamify', name: 'Gamifikasi', icon: <Rocket className="w-5 h-5" />, color: '#f43f5e' },
  { id: 'walletx', name: 'Dompet Transparan', icon: <Wallet className="w-5 h-5" />, color: '#10b981' },
  { id: 'onboarding', name: 'Onboarding 3 Langkah', icon: <ShieldCheck className="w-5 h-5" />, color: '#FB923C' },
  { id: 'theme', name: 'Tema & Personalisasi', icon: <Palette className="w-5 h-5" />, color: '#F97316' },
  { id: 'community', name: 'Komunitas', icon: <Users className="w-5 h-5" />, color: '#10B981' },
  { id: 'premium', name: 'Rasa Premium', icon: <Landmark className="w-5 h-5" />, color: '#f59e0b' },
];

// Gerbang VIP/tier tiap fitur 20 baru/modern, konsisten featureGates.
// null = publik/aktivasi, tetap terbuka untuk akun belum VIP.
const FEATURE_GATE_MAP: Record<FeatureId, FeatureGateKey | null> = {
  alert: 'market_scanner',
  journal: 'trading_journal',
  signalroom: 'signals_vip',
  risk: 'risk_guardian',
  leaderboard: 'cashback',
  missions: 'rewards_loyalty',
  aichart: 'ai_outlook',
  calendar: 'news_analyzer',
  rebate: 'cashback',
  tier: 'vip_club',
  personal: 'vip_club',
  terminal: 'signals_basic',
  assistant: 'ai_outlook',
  notif: null,
  gamify: 'rewards_loyalty',
  walletx: 'withdrawals',
  onboarding: null,
  theme: 'vip_club',
  community: 'vip_community',
  premium: 'vip_club',
};

// Fitur yang tampil di permukaan; sisanya di dalam "Fitur Lainnya".
const FEATURE_PRIMARY_IDS: FeatureId[] = ['alert', 'missions', 'terminal', 'aichart', 'calendar', 'rebate', 'tier'];

type MenuItem = [string, MiniAppView, string, React.ReactNode];
// Menu utama Beranda; menu sekunder/duplikat disembunyikan di "Lainnya".
const MENU_PRIMARY: MenuItem[] = [
  ['Pusat Reward', 'rewards', '#F59E0B', <Gift className="w-5 h-5" />],
  ['Sinyal XAU', 'signals', '#f97316', <TrendingUp className="w-5 h-5" />],
  ['Tarik Dana', 'wallet', '#10b981', <Wallet className="w-5 h-5" />],
  ['Aktivasi IB', 'onboarding', '#10b981', <ShieldCheck className="w-5 h-5" />],
  ['Akun Trading', 'accounts', '#EA580C', <CreditCard className="w-5 h-5" />],
  ['VIP Club', 'vip', '#f59e0b', <Crown className="w-5 h-5" />],
  ['Market Scanner', 'scanner', '#F59E0B', <Target className="w-5 h-5" />],
  ['AI Outlook & News', 'ai_outlook', '#ec4899', <Sun className="w-5 h-5" />],
  ['Kalender Ekonomi', 'calendar', '#f43f5e', <CalendarDays className="w-5 h-5" />],
  ['Kalkulator Trading', 'calculators', '#10B981', <Calculator className="w-5 h-5" />],
  ['Komunitas VIP', 'community', '#10B981', <Users className="w-5 h-5" />],
  ['Ganti IB', 'ganti_ib', '#F97316', <ArrowRightLeft className="w-5 h-5" />],
];
const MENU_MORE: MenuItem[] = [
  ['Pusat Cashback', 'cashback', '#22c55e', <DollarSign className="w-5 h-5" />],
  ['Promosi & VIP Club', 'promotions', '#F97316', <Zap className="w-5 h-5" />],
  ['Lencana VIP', 'badges', '#f59e0b', <Award className="w-5 h-5" />],
  ['Leaderboard', 'leaderboard', '#eab308', <Trophy className="w-5 h-5" />],
  ['Jurnal Trading', 'journal', '#FB923C', <BookOpen className="w-5 h-5" />],
  ['Akademi', 'academy', '#F97316', <GraduationCap className="w-5 h-5" />],
  ['Buka Akun', 'brokers', '#ec4899', <PlusCircle className="w-5 h-5" />],
  ['Notifikasi', 'notifications', '#F97316', <Bell className="w-5 h-5" />],
  ['Bantuan & Tiket', 'support', '#F59E0B', <HelpCircle className="w-5 h-5" />],
  ['Robot Trading', 'robot', '#F97316', <Bot className="w-5 h-5" />],
  ['Hubungkan MT5', 'robot', '#EA580C', <Bot className="w-5 h-5" />],
];

const glass: React.CSSProperties = {
  background: 'linear-gradient(160deg, #161210 0%, #0D0B09 100%)',
  border: '1px solid rgba(249,115,22,0.28)',
  boxShadow: '0 0 28px -14px rgba(249,115,22,0.55), inset 0 1px 0 rgba(255,178,94,0.10)',
  borderRadius: 24,
};

type AlertRow = { id: number; level: number | null; condition: string; isActive: boolean; triggeredAt: string | null };
type JournalRow = { id: number; direction: string; lotSize: number; entryPrice: number; exitPrice: number | null; pnlUsd: number; notes: string; emotionsTag: string };
type MissionRow = { code: string; name: string; pts: number; done: boolean; claimed: boolean };
type PaperRow = { id: number; side: string; lotSize: number; entryPrice: number; exitPrice: number | null; status: string; resultPips: number | null };

export function BetaHub({
  data,
  onNavigate,
}: {
  data: DashboardPayload;
  onNavigate: (v: MiniAppView) => void;
}) {
  const [theme, setThemeState] = useState(() => THEMES.find((t) => t.id === localStorage.getItem('jfx-theme')) || THEMES[0]);
  const setTheme = (t: (typeof THEMES)[number]) => {
    setThemeState(t);
    try { localStorage.setItem('jfx-theme', t.id); } catch { /* abaikan */ }
  };
  const [open, setOpen] = useState<FeatureId | null>(null);
  const [showMoreMenu, setShowMoreMenu] = useState(false);
  const [showMoreFeatures, setShowMoreFeatures] = useState(false);
  const [toast, setToast] = useState<string | null>(null);
  const [copiedChip, setCopiedChip] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  };
  const fail = (e: unknown) => showToast(e instanceof Error ? e.message : 'Gagal, coba lagi');

  // Harga XAUUSD asli dari server: quote + candle biquote MT5.
  const [xau, setXau] = useState<{
    price: number; bid: number | null; ask: number | null;
    changePct24h: number | null; source: string; timestamp: string;
    candleSource: string; fetchedAt: string;
  } | null>(null);
  type Candle = { t: number; o: number; h: number; l: number; c: number };
  const [candles, setCandles] = useState<Candle[]>([]);
  const [chartTf, setChartTf] = useState<'M5' | 'M15'>('M5');
  const [xauError, setXauError] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await apiRequest<{
          available: boolean; price: number; bid: number | null; ask: number | null;
          changePct24h: number | null; source: string; timestamp: string;
          candleSource: string; fetchedAt: string;
          candles: Candle[];
        }>(`/api/market/xau-live?tf=${chartTf}`);
        if (!alive || !res.available) return;
        setXau(res);
        setXauError(false);
        if (res.candles?.length) setCandles(res.candles);
      } catch {
        if (alive) setXauError(true);
      }
    };
    load();
    const t = window.setInterval(load, 10000);
    return () => { alive = false; window.clearInterval(t); };
  }, [chartTf]);
  const price = xau?.price ?? 0;
  // Geometri candlestick asli (OHLC) untuk kartu harga XAU.
  const candleChart = useMemo(() => {
    if (candles.length < 2) return null;
    const W = 320; const H = 132; const padR = 44; const padY = 8;
    const plotW = W - padR;
    const min = Math.min(...candles.map((c) => c.l));
    const max = Math.max(...candles.map((c) => c.h));
    const range = max - min || 1;
    const y = (v: number) => padY + ((max - v) / range) * (H - padY * 2);
    const step = plotW / candles.length;
    const bodyW = Math.max(2.5, step * 0.62);
    return {
      W, H, plotW, min, max,
      last: candles[candles.length - 1].c,
      lastY: y(candles[candles.length - 1].c),
      bars: candles.map((c, i) => ({
        x: i * step + step / 2,
        bodyW,
        up: c.c >= c.o,
        yHigh: y(c.h), yLow: y(c.l),
        yTop: y(Math.max(c.o, c.c)),
        bodyH: Math.max(1.4, Math.abs(y(c.o) - y(c.c))),
      })),
    };
  }, [candles]);

  const firstName = data.user.firstName || 'Juragan';
  const balance = Number(data.wallet?.availableBalance || 0);
  const lifetime = Number(data.wallet?.lifetimeCashback || 0);
  const points = data.rewardPoints?.balance ?? 0;
  const streak = data.rewardPoints?.streakDay ?? 0;
  const ibVerified = Boolean(data.featureAccess?.ibVerified ?? data.user.ibVerified);
  const isMember = Boolean(
    data.featureAccess?.hasActiveMembership || (data.featureAccess?.currentRank ?? 0) > 0 ||
    data.featureAccess?.isVipSuperAdmin || data.user.isVipSuperAdmin
  );
  const currentRank = data.featureAccess?.currentRank ?? 0;
  const goldUnlocked = Boolean(data.featureAccess?.isVipSuperAdmin || data.user.isVipSuperAdmin) || currentRank >= 3;
  const tierProgress = Math.min(100, Math.max(0, Number(data.vip?.lotsProgressPct || 0)));
  const tierRemaining = Number(data.vip?.lotsRemainingToNext || 0);
  const nextTierName = data.vip?.nextTier?.name || null;
  const spreadPips = xau?.bid && xau?.ask ? (xau.ask - xau.bid) * 10 : null;
  const candleStats = candles.length >= 2
    ? {
        high: Math.max(...candles.map((c) => c.h)),
        low: Math.min(...candles.map((c) => c.l)),
        change: candles[candles.length - 1].c - candles[0].o,
        changePct: candles[0].o ? ((candles[candles.length - 1].c - candles[0].o) / candles[0].o) * 100 : 0,
      }
    : null;
  const copyChip = async (label: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedChip(label);
      showToast(`${label} tersalin: ${value}`);
      window.setTimeout(() => setCopiedChip(null), 2000);
    } catch {
      showToast(`Salin manual: ${value}`);
    }
  };

  // --- State fitur asli (dimuat dari API saat panel dibuka) ---
  const [busy, setBusy] = useState(false);
  const [alerts, setAlerts] = useState<AlertRow[]>([]);
  const [alertLevel, setAlertLevel] = useState('');
  const [journal, setJournal] = useState<JournalRow[]>([]);
  const [journalStats, setJournalStats] = useState<{ total: number; wins: number; losses: number; totalPips: number } | null>(null);
  const [journalNote, setJournalNote] = useState('');
  const [journalDir, setJournalDir] = useState<'BUY' | 'SELL'>('BUY');
  const [journalExit, setJournalExit] = useState('');
  const [leaderboard, setLeaderboard] = useState<Array<{ rank: number; displayName: string; totalLots: number; totalCashbackUsd: number; isMe: boolean }>>([]);
  const [missions, setMissions] = useState<MissionRow[]>([]);
  const [tierChallenge, setTierChallenge] = useState<Record<string, unknown> | null>(null);
  const [poll, setPoll] = useState<{ naik: number; turun: number; total: number; myChoice: string | null } | null>(null);
  const [paper, setPaper] = useState<PaperRow[]>([]);
  const [paperStats, setPaperStats] = useState<{ total: number; closed: number; totalPips: number } | null>(null);
  const [notifPrefs, setNotifPrefs] = useState<Record<string, boolean> | null>(null);
  const [myNotifs, setMyNotifs] = useState<Array<{ id: number; title: string; body: string; telegramSent: boolean }>>([]);
  const [chartResult, setChartResult] = useState<string | null>(null);
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);
  const [risk, setRisk] = useState({ modal: 500, pct: 1, sl: 30 });
  const riskLot = Math.max(0, (risk.modal * (risk.pct / 100)) / (risk.sl * 10) || 0);
  const [lots, setLots] = useState(2);
  const [skeleton, setSkeleton] = useState(false);

  const loadPanel = async (id: FeatureId) => {
    try {
      if (id === 'alert') {
        const r = await apiRequest<{ alerts: AlertRow[] }>('/api/member/alerts');
        setAlerts(r.alerts);
      } else if (id === 'journal') {
        const r = await apiRequest<{ entries: JournalRow[]; stats: typeof journalStats }>('/api/member/journal');
        setJournal(r.entries); setJournalStats(r.stats);
      } else if (id === 'leaderboard') {
        const r = await apiRequest<{ entries: typeof leaderboard }>('/api/member/leaderboard-weekly');
        setLeaderboard(r.entries);
      } else if (id === 'missions') {
        const r = await apiRequest<{ missions: MissionRow[] }>('/api/member/missions');
        setMissions(r.missions);
      } else if (id === 'tier') {
        setTierChallenge(await apiRequest<Record<string, unknown>>('/api/member/tier-challenge'));
      } else if (id === 'community') {
        setPoll(await apiRequest('/api/member/poll'));
      } else if (id === 'terminal') {
        const r = await apiRequest<{ positions: PaperRow[]; stats: typeof paperStats }>('/api/member/paper');
        setPaper(r.positions); setPaperStats(r.stats);
      } else if (id === 'notif') {
        const [p, n] = await Promise.all([
          apiRequest<{ prefs: Record<string, boolean> }>('/api/member/notif-prefs'),
          apiRequest<{ notifications: typeof myNotifs }>('/api/member/notifications'),
        ]);
        setNotifPrefs(p.prefs); setMyNotifs(n.notifications);
      } else if (id === 'calendar') {
        await apiRequest('/api/member/activity', { method: 'POST', body: JSON.stringify({ action: 'calendar_opened' }) }).catch(() => null);
      } else if (id === 'signalroom') {
        await apiRequest('/api/member/activity', { method: 'POST', body: JSON.stringify({ action: 'signals_opened' }) }).catch(() => null);
      } else if (id === 'personal' || id === 'gamify') {
        await apiRequest('/api/member/activity', { method: 'POST', body: JSON.stringify({ action: 'rewards_opened' }) }).catch(() => null);
      }
    } catch (e) { fail(e); }
  };

  const gateOf = (key: FeatureGateKey | null | undefined): FeatureGateStatusDto | null => {
    if (!key) return null;
    if (data.featureAccess?.isVipSuperAdmin || data.user.isVipSuperAdmin) return null;
    const gate = data.featureAccess?.gates?.[key];
    // Fail-closed: tanpa snapshot gate, fitur VIP dianggap terkunci.
    if (!gate) {
      return {
        key, allowed: false, reason: 'membership_inactive',
        labelId: 'Fitur VIP', labelEn: 'VIP Feature',
        descriptionId: 'Aktifkan VIP via IB untuk membuka fitur ini.',
        descriptionEn: 'Activate VIP via IB to unlock this feature.',
        minTier: 'bronze', minTierName: 'Bronze', currentTier: 'unverified',
        currentLots: 0, requiredLots: 0, missingLots: 0, progressPct: 0, benefits: [],
      };
    }
    return gate.allowed ? null : gate;
  };
  const featureGate = (id: FeatureId) => gateOf(FEATURE_GATE_MAP[id]);
  const menuGate = (target: MiniAppView) => {
    if (target === 'wallet' && data.featureAccess?.hasEarnedBalance) return null;
    return gateOf(VIEW_GATE_MAP[target]);
  };

  const togglePanel = (id: FeatureId) => {
    const next = open === id ? null : id;
    setOpen(next);
    // Fitur terkunci hanya menampilkan layar terkunci, API-nya tidak dimuat.
    if (next && !featureGate(next)) void loadPanel(next);
  };

  const lockedPanel = (title: string, gate: FeatureGateStatusDto) => panel(title, (
    <div className="space-y-2.5 text-sm text-center py-1">
      <div className="mx-auto w-12 h-12 rounded-full bg-[#1A1510] border border-[#F97316]/35 flex items-center justify-center">
        <Lock className="w-5 h-5 text-[#FFB25E]" />
      </div>
      <p className="font-extrabold">Fitur VIP Terkunci · Minimal {gate.minTierName}</p>
      <p className="text-white/80 text-xs leading-relaxed">
        {gate.reason === 'tier_insufficient'
          ? `Tier kamu ${gate.currentTier}. Progress naik tier: ${gate.currentLots.toFixed(2)} / ${gate.requiredLots.toFixed(2)} lot (${gate.progressPct}%), kurang ${gate.missingLots.toFixed(2)} lot lagi.`
          : 'Fitur ini khusus member VIP terverifikasi IB. VIP didapat lewat registrasi dan verifikasi akun Exness di bawah IB Juragan FX, tanpa bayar.'}
      </p>
      {gate.reason === 'tier_insufficient' && (
        <div className="h-2.5 rounded-full bg-[#241C15] overflow-hidden">
          <div className="h-full bg-gradient-to-r from-[#EA580C] to-[#F59E0B]" style={{ width: `${Math.min(100, Math.max(4, gate.progressPct))}%` }} />
        </div>
      )}
      <div className="flex gap-2 justify-center pt-1">
        <button className={btn} onClick={() => onNavigate('onboarding')}>Jadi VIP via IB</button>
        <button className={btnGhost} onClick={() => onNavigate('promotions')}>Lihat Benefit Tier</button>
      </div>
    </div>
  ));

  const panel = (title: string, body: React.ReactNode) => (
    <div style={glass} className="p-4 mt-3 jfx-onyx-pop">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="font-extrabold text-[15px]">{title}</h3>
        <button onClick={() => setOpen(null)} aria-label="Tutup" className="p-1 rounded-full bg-[#1A1510] border border-[#F97316]/30">
          <X className="w-4 h-4" />
        </button>
      </div>
      {body}
    </div>
  );

  const btn =
    'px-3 py-2 rounded-2xl bg-gradient-to-r from-[#F97316] to-[#F59E0B] text-black font-extrabold text-xs active:scale-95 transition-transform disabled:opacity-50';
  const btnGhost =
    'px-3 py-2 rounded-2xl bg-[#1A1510] border border-[#F97316]/35 font-bold text-xs active:scale-95 transition-transform disabled:opacity-50';
  const input =
    'w-full px-3 py-2 rounded-2xl bg-[#1A1510] border border-[#F97316]/35 text-sm outline-none placeholder:text-white/50';

  const renderPanel = () => {
    if (open) {
      const gate = featureGate(open);
      if (gate) {
        const name = FEATURES.find((f) => f.id === open)?.name || 'Fitur VIP';
        return lockedPanel(name, gate);
      }
    }
    switch (open) {
      case 'alert':
        return panel('Smart Alert Harga XAU', (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Harga XAU live sekarang <b>{xau ? `$${price.toFixed(2)}` : 'memuat…'}</b>. Alert tersimpan di akunmu, server mengecek harga asli tiap menit dan bot Telegram mengirim notifikasi saat level tersentuh.</p>
            <div className="flex gap-2">
              <input className={input} inputMode="decimal" placeholder="Level harga, mis. 3600" value={alertLevel} onChange={(e) => setAlertLevel(e.target.value)} />
              <button className={btn} disabled={busy} onClick={async () => {
                const v = parseFloat(alertLevel);
                if (!(v > 0)) return;
                setBusy(true);
                try {
                  await apiRequest('/api/member/alerts', { method: 'POST', body: JSON.stringify({ level: v }) });
                  setAlertLevel('');
                  showToast(`Alert $${v.toFixed(2)} terpasang dan tersimpan`);
                  await loadPanel('alert');
                } catch (e) { fail(e); } finally { setBusy(false); }
              }}>Pasang</button>
            </div>
            {alerts.length === 0 && <p className="text-white/65 text-xs">Belum ada alert. Pasang level pertamamu di atas.</p>}
            {alerts.map((a) => (
              <div key={a.id} className="flex items-center justify-between gap-2 bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <span>Alert ${a.level?.toFixed(2)} {a.triggeredAt ? '· sudah tersentuh' : a.isActive ? `· ${Math.abs(((a.level ?? price) - price) * 10).toFixed(0)} pips lagi` : '· nonaktif'}</span>
                <span className="flex gap-1.5 shrink-0">
                  {!a.triggeredAt && (
                    <button className={btnGhost} onClick={async () => {
                      try {
                        await apiRequest(`/api/member/alerts/${a.id}`, { method: 'PATCH', body: JSON.stringify({ isActive: !a.isActive }) });
                        await loadPanel('alert');
                      } catch (e) { fail(e); }
                    }}>{a.isActive ? 'Nonaktif' : 'Aktifkan'}</button>
                  )}
                  <button className={btnGhost} onClick={async () => {
                    try {
                      await apiRequest(`/api/member/alerts/${a.id}`, { method: 'DELETE' });
                      showToast('Alert dihapus');
                      await loadPanel('alert');
                    } catch (e) { fail(e); }
                  }}>Hapus</button>
                </span>
              </div>
            ))}
          </div>
        ));
      case 'journal':
        return panel('Jurnal Trading', (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">
              {journalStats
                ? `${journalStats.total} catatan · ${journalStats.wins} profit / ${journalStats.losses} loss · Total ${journalStats.totalPips > 0 ? '+' : ''}${journalStats.totalPips} pips (dari jurnalmu sendiri)`
                : 'Memuat jurnalmu…'}
            </p>
            {journal.length === 0 && <p className="text-white/65 text-xs">Jurnalmu masih kosong. Catat trade pertamamu di bawah, harga masuk memakai harga XAU live saat ini.</p>}
            {journal.slice(0, 8).map((j) => (
              <div key={j.id} className="flex items-center justify-between gap-2 bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <span className="truncate">{j.direction} {j.lotSize} lot @ ${j.entryPrice.toFixed(2)}{j.exitPrice ? ` → $${j.exitPrice.toFixed(2)}` : ''} · {j.notes}</span>
                <span className="flex items-center gap-1.5 shrink-0">
                  <b className={j.pnlUsd >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{j.exitPrice ? `${j.pnlUsd >= 0 ? '+' : ''}$${j.pnlUsd.toFixed(2)}` : 'terbuka'}</b>
                  <button className={btnGhost} onClick={async () => {
                    try {
                      await apiRequest(`/api/member/journal/${j.id}`, { method: 'DELETE' });
                      await loadPanel('journal');
                    } catch (e) { fail(e); }
                  }}>Hapus</button>
                </span>
              </div>
            ))}
            <div className="flex gap-2">
              <button className={journalDir === 'BUY' ? btn : btnGhost} onClick={() => setJournalDir('BUY')}>BUY</button>
              <button className={journalDir === 'SELL' ? btn : btnGhost} onClick={() => setJournalDir('SELL')}>SELL</button>
              <input className={input} inputMode="decimal" placeholder="Harga keluar (opsional)" value={journalExit} onChange={(e) => setJournalExit(e.target.value)} />
            </div>
            <div className="flex gap-2">
              <input className={input} placeholder="Catatan trade + emosi…" value={journalNote} onChange={(e) => setJournalNote(e.target.value)} />
              <button className={btn} disabled={busy} onClick={async () => {
                if (!journalNote.trim()) return;
                setBusy(true);
                try {
                  await apiRequest('/api/member/journal', {
                    method: 'POST',
                    body: JSON.stringify({
                      direction: journalDir,
                      lotSize: 0.01,
                      exitPrice: parseFloat(journalExit) > 0 ? parseFloat(journalExit) : undefined,
                      notes: journalNote.trim(),
                    }),
                  });
                  setJournalNote(''); setJournalExit('');
                  showToast('Trade tercatat di jurnalmu');
                  await loadPanel('journal');
                } catch (e) { fail(e); } finally { setBusy(false); }
              }}>Catat</button>
            </div>
            <button className={btnGhost} onClick={() => onNavigate('journal')}>Jurnal lengkap</button>
          </div>
        ));
      case 'signalroom':
        return panel('Signal Room VIP', (
          <div className="space-y-2 text-sm">
            <p className="text-white/85">Sinyal XAU <b>live-test ensemble &gt;10 sinyal/hari</b> khusus <b>VIP Gold ke atas</b>, timeframe <b>M5/M15</b>, jam aktif 14:00–04:00 WIB, TP bertingkat TP1 0,8R (50%, SL ke entry) · TP2 1,8R (30%, SL ke TP1) · TP3 2,5R (20%). <b>Belum terbukti</b>: backtest Nov 2026 biaya akun Zero Exness 14,38/hari, TP1 kena 62,6%, PF 1,233 +1.560 pips, SL x1,5 cap 60 pips. Disarankan akun <b>Zero Exness</b> (komisi XAUUSD $5,50/lot/sisi, spread bisa tidak nol). Hasil berjalan ditampilkan apa adanya, tidak ada sinyal karangan.</p>
            <button className={btn} onClick={() => onNavigate('signals')}>Lihat sinyal & riwayat asli</button>
          </div>
        ));
      case 'risk':
        return panel('Kalkulator Risiko Pro', (
          <div className="space-y-2 text-sm">
            {([['modal', 'Modal ($)'], ['pct', 'Risiko (%)'], ['sl', 'Jarak SL (pips)']] as const).map(([k, label]) => (
              <label key={k} className="flex items-center justify-between gap-3">
                <span className="text-white/80">{label}</span>
                <input className={`${input} w-28 text-right`} inputMode="decimal" value={risk[k]}
                  onChange={(e) => setRisk((r) => ({ ...r, [k]: parseFloat(e.target.value) || 0 }))} />
              </label>
            ))}
            <p className="bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">Lot aman: <b>{riskLot.toFixed(2)} lot</b> · Risiko ${(risk.modal * risk.pct / 100).toFixed(2)} · Margin 1:500 ≈ ${((riskLot * 100 * price) / 500).toFixed(2)}</p>
            <button className={btnGhost} onClick={() => onNavigate('calculators')}>Kalkulator lengkap</button>
          </div>
        ));
      case 'leaderboard':
        return panel('Leaderboard Trader Mingguan', (
          <div className="space-y-2 text-sm">
            {leaderboard.length === 0 && <p className="text-white/80">Belum ada volume cashback terverifikasi minggu ini, jadi leaderboard masih kosong. Data ditampilkan apa adanya dari transaksi asli.</p>}
            {leaderboard.map((e) => (
              <div key={e.rank} className="flex justify-between bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <span>{e.rank === 1 ? '🥇' : e.rank === 2 ? '🥈' : e.rank === 3 ? '🥉' : `#${e.rank}`} {e.displayName}</span>
                <b>{e.totalLots} lot · ${e.totalCashbackUsd.toFixed(2)}</b>
              </div>
            ))}
            <p className="text-white/65 text-xs">Dari volume lot cashback terverifikasi minggu ini (Senin WIB). Nama member lain disamarkan.</p>
          </div>
        ));
      case 'missions':
        return panel('Misi Trading Harian', (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Selesaikan misi hari ini, klaim poinnya masuk ke JFX Points aslimu. Sekali per hari per misi.</p>
            {missions.length === 0 && <p className="text-white/65 text-xs">Misi belum termuat. Tutup panel ini lalu buka lagi untuk memuat ulang.</p>}
            {missions.map((m) => (
              <div key={m.code} className="flex items-center justify-between bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <span>{m.done ? '✅' : '⏳'} {m.name} · +{m.pts} poin</span>
                <button disabled={m.claimed || !m.done || busy} className={m.claimed || !m.done ? btnGhost : btn}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const r = await apiRequest<{ claimedPoints: number; pointsBalance: number | null }>(`/api/member/missions/${m.code}/claim`, { method: 'POST', body: '{}' });
                      showToast(`+${r.claimedPoints} JFX Points masuk${r.pointsBalance !== null ? ` · saldo ${r.pointsBalance} poin` : ''}`);
                      await loadPanel('missions');
                    } catch (e) { fail(e); } finally { setBusy(false); }
                  }}>
                  {m.claimed ? 'Sudah diklaim' : m.done ? 'Klaim' : 'Belum selesai'}
                </button>
              </div>
            ))}
            <button className={btnGhost} onClick={() => onNavigate('rewards')}>Pusat Reward</button>
          </div>
        ));
      case 'aichart':
        return panel('Analisis Chart XAU', (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Analisis dari candle XAU asli (EMA, RSI, support/resistance), dihitung server dari data live. Bukan sinyal, bukan rekomendasi.</p>
            <button className={btn} disabled={busy} onClick={async () => {
              setBusy(true);
              try {
                const r = await apiRequest<{ summary: string }>('/api/member/chart-analysis');
                setChartResult(r.summary);
              } catch (e) { fail(e); } finally { setBusy(false); }
            }}>Analisis chart sekarang</button>
            {chartResult && <p className="bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">{chartResult}</p>}
            <button className={btnGhost} onClick={() => onNavigate('ai_outlook')}>AI Outlook</button>
          </div>
        ));
      case 'calendar': {
        const events = (data.upcomingEvents || []).slice(0, 4);
        return panel('Kalender Ekonomi + Dampak XAU', (
          <div className="space-y-2 text-sm">
            {events.length === 0 && <p className="text-white/80">Belum ada event mendatang di data live saat ini.</p>}
            {events.map((e) => (
              <div key={e.id} className="bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <div className="flex justify-between gap-2"><b className="truncate">{e.title}</b><span>{e.currency}</span></div>
                <div className="text-white/70 text-xs">{new Date(e.eventTime).toLocaleString('id-ID')} · Dampak {e.impact}</div>
              </div>
            ))}
            <p className="text-white/65 text-xs">Membuka panel ini tercatat untuk misi harian “Buka kalender ekonomi”.</p>
            <button className={btnGhost} onClick={() => onNavigate('calendar')}>Kalender lengkap</button>
          </div>
        ));
      }
      case 'rebate':
        return panel('Simulator Rebate Interaktif', (
          <div className="space-y-2 text-sm">
            <label className="block text-white/80">Volume: <b>{lots} lot/hari</b> (asumsi komisi $10/lot, 22 hari)</label>
            <input type="range" min={0.1} max={20} step={0.1} value={lots} onChange={(e) => setLots(parseFloat(e.target.value))} className="w-full accent-orange-500" />
            {TIERS.map((t) => (
              <div key={t.name} className="flex justify-between bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <span>{t.name} {t.pct}% (cap {t.cap}%)</span>
                <b>${(lots * 10 * 22 * t.pct / 100).toFixed(0)}/bln</b>
              </div>
            ))}
            <p className="text-white/70 text-xs">Alat hitung estimasi sesuai ladder rebate live. Hasil asli tergantung komisi partner terkonfirmasi.</p>
          </div>
        ));
      case 'tier': {
        const tc = tierChallenge;
        const pct = tc && typeof tc.lotsProgressPct === 'number' ? tc.lotsProgressPct : null;
        return panel('Tantangan Naik Tier', (
          <div className="space-y-2 text-sm">
            {!tc && <p className="text-white/80">Memuat progress tier aslimu…</p>}
            {tc && (
              <>
                <p className="text-white/85">
                  Tier kamu <b>{String(tc.currentTier ?? data.user.membershipTier)}</b> · Volume terverifikasi <b>{String(tc.verifiedLots)} lot</b>
                  {tc.nextTier ? <> · Menuju <b>{String(tc.nextTier)}</b>, kurang <b>{String(tc.lotsRemainingToNext)} lot</b></> : ' · Sudah tier tertinggi'}
                </p>
                {pct !== null && (
                  <div className="h-3 rounded-full bg-[#241C15] overflow-hidden">
                    <div className="h-full bg-gradient-to-r from-[#EA580C] to-[#F59E0B] transition-all" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
                  </div>
                )}
                <p className="text-white/65 text-xs">{String(tc.note ?? '')}</p>
              </>
            )}
            <button className={btnGhost} onClick={() => onNavigate('rewards')}>Booster di Pusat Reward</button>
          </div>
        ));
      }
      case 'personal':
        return panel('Beranda Personal', (
          <div className="space-y-2 text-sm">
            <p>Halo, <b>{firstName}</b> · Tier <b>{data.user.membershipTier}</b></p>
            <p className="text-white/85">Saldo dompet ${balance.toFixed(2)} · Cashback seumur hidup ${lifetime.toFixed(2)} · {points} JFX Points · Streak {streak} hari</p>
            <p className="bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">Rekomendasi: {data.rewardPoints?.todayCheckinClaimed ? 'cek misi harian untuk poin tambahan.' : 'check-in hari ini belum diklaim, ambil poinnya di Pusat Reward.'}</p>
            <button className={btn} onClick={() => onNavigate('rewards')}>Ke Pusat Reward</button>
          </div>
        ));
      case 'terminal': {
        const openPaper = paper.filter((p) => p.status === 'open');
        return panel('Terminal XAU Live · Latihan (Paper)', (
          <div className="space-y-2 text-sm">
            <div className="flex justify-between"><span>XAU/USD live{xau ? ` · ${xau.source}` : ''}</span><b>{xau ? `$${price.toFixed(2)}` : 'Memuat…'}</b></div>
            <div className="flex justify-between text-white/75 text-xs">
              <span>Bid {xau?.bid ? `$${xau.bid.toFixed(2)}` : '—'}</span>
              <span>Ask {xau?.ask ? `$${xau.ask.toFixed(2)}` : '—'}</span>
              <span>{xau ? new Date(xau.timestamp).toLocaleTimeString('id-ID') + ' WIB' : ''}</span>
            </div>
            <p className="text-[11px] text-white/70">Posisi di bawah ini <b>latihan (paper)</b> dengan harga asli dan tersimpan di akunmu. Ini bukan order Exness asli, Mini App tidak bisa mengeksekusi order broker member.</p>
            <div className="flex gap-2">
              {(['BUY', 'SELL'] as const).map((side) => (
                <button key={side} disabled={busy || !xau} className={`${btn} flex-1 ${side === 'BUY' ? '!bg-emerald-400 !text-emerald-950' : '!bg-rose-400 !text-rose-950'}`}
                  onClick={async () => {
                    setBusy(true);
                    try {
                      const r = await apiRequest<{ position: { entryPrice: number } }>('/api/member/paper/open', { method: 'POST', body: JSON.stringify({ side, lotSize: 0.01 }) });
                      showToast(`Posisi latihan ${side} dibuka @ $${r.position.entryPrice.toFixed(2)}`);
                      await loadPanel('terminal');
                    } catch (e) { fail(e); } finally { setBusy(false); }
                  }}>{side} latihan</button>
              ))}
            </div>
            {openPaper.map((p) => {
              const pips = ((p.side === 'BUY' ? price - p.entryPrice : p.entryPrice - price) * 10);
              return (
                <div key={p.id} className="flex items-center justify-between bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                  <span>{p.side} {p.lotSize} lot @ ${p.entryPrice.toFixed(2)} · <b className={pips >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{pips >= 0 ? '+' : ''}{pips.toFixed(1)} pips</b></span>
                  <button className={btn} disabled={busy} onClick={async () => {
                    setBusy(true);
                    try {
                      const r = await apiRequest<{ resultPips: number }>(`/api/member/paper/${p.id}/close`, { method: 'POST', body: '{}' });
                      showToast(`Posisi latihan ditutup ${r.resultPips >= 0 ? '+' : ''}${r.resultPips} pips, tercatat di jurnal`);
                      await loadPanel('terminal');
                    } catch (e) { fail(e); } finally { setBusy(false); }
                  }}>Tutup</button>
                </div>
              );
            })}
            {paperStats && paperStats.closed > 0 && (
              <p className="text-white/70 text-xs">Riwayat latihanmu: {paperStats.closed} posisi ditutup, total {paperStats.totalPips > 0 ? '+' : ''}{paperStats.totalPips} pips.</p>
            )}
          </div>
        ));
      }
      case 'assistant':
        return panel('Asisten Juragan FX', (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Jawaban dari data aslimu dan harga XAU live, bukan karangan.</p>
            <div className="flex flex-wrap gap-2">
              {[
                ['Harga XAU sekarang?', () => xau ? `XAU/USD $${price.toFixed(2)} dari ${xau.source}, ${new Date(xau.timestamp).toLocaleTimeString('id-ID')} WIB. Bid ${xau.bid ? '$' + xau.bid.toFixed(2) : '—'}, ask ${xau.ask ? '$' + xau.ask.toFixed(2) : '—'}.` : 'Harga live sedang dimuat, coba lagi sebentar.'],
                ['Rebate saya berapa?', () => `Tier kamu ${data.user.membershipTier}. Saldo dompet $${balance.toFixed(2)}, cashback seumur hidup $${lifetime.toFixed(2)}. Ladder: Bronze 20%, Silver 30%, Gold 40%, Platinum 45%, Diamond 50% dari komisi partner terkonfirmasi.`],
                ['Poin saya?', () => `Kamu punya ${points} JFX Points, streak check-in ${streak} hari. Tambah poin lewat misi harian dan Pusat Reward.`],
                ['Cara jadi VIP?', () => 'VIP didapat lewat registrasi dan verifikasi akun Exness di bawah jaringan IB Juragan FX, tanpa bayar.'],
                ['Sinyal aktif?', () => 'Sinyal XAU khusus VIP Gold ke atas, live-test ensemble >10 sinyal/hari M5/M15, jam aktif 14:00–04:00 WIB, TP bertingkat 0,8R/1,8R/2,5R. Belum terbukti (backtest Nov 2026 biaya Zero PF 1,233 +1.560 pips, 14,38/hari, TP1 kena 62,6%, SL x1,5 cap 60 pips), disarankan akun Zero Exness. Hasilnya ditampilkan apa adanya di menu Sinyal.'],
              ].map(([q, a]) => (
                <button key={q as string} className={btnGhost} onClick={() => setAiAnswer((a as () => string)())}>{q as string}</button>
              ))}
            </div>
            {aiAnswer && <p className="bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">{aiAnswer}</p>}
          </div>
        ));
      case 'notif': {
        const labels: Record<string, string> = {
          notifyRebate: 'Cashback masuk',
          notifyWithdrawal: 'Penarikan dana',
          notifyReferral: 'Referral',
          notifySignals: 'Alert harga & sinyal',
          notifyAnnouncements: 'Pengumuman',
          notifyEconomic: 'Berita ekonomi',
        };
        return panel('Notifikasi Pintar Bot', (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Pilih notifikasi bot Telegram yang kamu terima. Tersimpan di akunmu.</p>
            {!notifPrefs && <p className="text-white/65 text-xs">Memuat preferensimu…</p>}
            {notifPrefs && Object.entries(labels).map(([key, label]) => (
              <div key={key} className="flex items-center justify-between bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <span>{label}</span>
                <button className={notifPrefs[key] ? btn : btnGhost} onClick={async () => {
                  try {
                    const r = await apiRequest<{ prefs: Record<string, boolean> }>('/api/member/notif-prefs', {
                      method: 'PATCH', body: JSON.stringify({ [key]: !notifPrefs[key] }),
                    });
                    setNotifPrefs(r.prefs);
                    showToast(`Notifikasi ${label} ${r.prefs[key] ? 'dinyalakan' : 'dimatikan'}`);
                  } catch (e) { fail(e); }
                }}>{notifPrefs[key] ? 'Nyala' : 'Mati'}</button>
              </div>
            ))}
            {myNotifs.slice(0, 4).map((n) => (
              <div key={n.id} className="bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <b>{n.title}</b>
                <div className="text-white/75 text-xs">{n.body}{n.telegramSent ? ' · terkirim ke Telegram' : ''}</div>
              </div>
            ))}
            <button className={btnGhost} onClick={() => onNavigate('notifications')}>Semua notifikasi</button>
          </div>
        ));
      }
      case 'gamify':
        return panel('Gamifikasi Penuh', (
          <div className="space-y-2 text-sm">
            <p>{points} JFX Points · Streak {streak} hari · {data.rewardPoints?.unlockedBadgesCount ?? 0} lencana terbuka</p>
            <div className="flex gap-2">
              <button className={btn} onClick={() => onNavigate('rewards')}>Pusat Reward</button>
              <button className={btnGhost} onClick={() => onNavigate('badges')}>Lencana</button>
              <button className={btnGhost} onClick={() => togglePanel('missions')}>Misi Harian</button>
            </div>
          </div>
        ));
      case 'walletx':
        return panel('Dompet Transparan', (
          <div className="space-y-2 text-sm">
            <p>Saldo tersedia <b>${balance.toFixed(2)}</b> · Pending ${Number(data.wallet?.pendingBalance || 0).toFixed(2)} · Total ditarik ${Number(data.wallet?.totalWithdrawn || 0).toFixed(2)}</p>
            <p className="text-white/75 text-xs">Setiap cashback tercatat per transaksi di ledger dompet asli.</p>
            <button className={btn} onClick={() => onNavigate('wallet')}>Buka Dompet</button>
          </div>
        ));
      case 'onboarding': {
        const verified = Boolean(data.user.ibVerified);
        const steps = [
          { name: 'Daftar akun Exness via link IB', done: verified || Boolean(data.user.brokerConnected) },
          { name: 'Verifikasi akun di bawah jaringan IB', done: verified },
          { name: 'VIP aktif', done: Boolean(data.user.hasActiveMembership) },
        ];
        return panel('Onboarding 3 Langkah', (
          <div className="space-y-2 text-sm">
            {steps.map((s, i) => (
              <div key={s.name} className="flex justify-between bg-[#0D0B09] border border-[#F97316]/15 rounded-2xl px-3 py-2">
                <span>{i + 1}. {s.name}</span><b>{s.done ? '✅' : '⏳'}</b>
              </div>
            ))}
            <button className={btn} onClick={() => onNavigate('onboarding')}>Lanjutkan onboarding</button>
          </div>
        ));
      }
      case 'theme':
        return panel('Tema & Personalisasi', (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Ganti nuansa hitam-oranye:</p>
            <div className="flex flex-wrap gap-2">
              {THEMES.map((t) => (
                <button key={t.id} className={theme.id === t.id ? btn : btnGhost} onClick={() => setTheme(t)}>{t.name}</button>
              ))}
            </div>
          </div>
        ));
      case 'community': {
        const total = poll?.total ?? 0;
        const naikPct = total > 0 ? Math.round(((poll?.naik ?? 0) / total) * 100) : 0;
        return panel('Komunitas di App', (
          <div className="space-y-2 text-sm">
            <p className="text-white/85">Polling hari ini: arah XAU menurut member?</p>
            {!poll && <p className="text-white/65 text-xs">Memuat polling…</p>}
            {poll && (
              <>
                <div className="flex gap-2">
                  {(['naik', 'turun'] as const).map((choice) => (
                    <button key={choice} disabled={busy} className={poll.myChoice === choice ? btn : btnGhost}
                      onClick={async () => {
                        setBusy(true);
                        try {
                          setPoll(await apiRequest('/api/member/poll', { method: 'POST', body: JSON.stringify({ choice }) }));
                          showToast('Suaramu tercatat');
                        } catch (e) { fail(e); } finally { setBusy(false); }
                      }}>
                      {choice === 'naik' ? '📈 Naik' : '📉 Turun'} · {choice === 'naik' ? poll.naik : poll.turun} suara{total > 0 ? ` (${choice === 'naik' ? naikPct : 100 - naikPct}%)` : ''}
                    </button>
                  ))}
                </div>
                <p className="text-white/65 text-xs">{total} member sudah memilih hari ini. Kamu bisa mengganti pilihanmu.</p>
              </>
            )}
            <button className={btnGhost} onClick={() => onNavigate('community')}>Komunitas VIP</button>
          </div>
        ));
      }
      case 'premium':
        return panel('Rasa Premium', (
          <div className="space-y-2 text-sm">
            <p className="text-white/85">Animasi menu halus, skeleton loading, feedback sentuh, ikon konsisten.</p>
            <button className={btn} onClick={() => { setSkeleton(true); window.setTimeout(() => setSkeleton(false), 1200); }}>Coba skeleton loading</button>
            {skeleton && (
              <div className="space-y-2 animate-pulse">
                <div className="h-4 rounded-full bg-[#241C15] w-3/4" />
                <div className="h-4 rounded-full bg-[#1A1510] w-1/2" />
                <div className="h-10 rounded-3xl bg-[#12100D] border border-[#F97316]/20" />
              </div>
            )}
          </div>
        ));
      default:
        return null;
    }
  };


  const ibMenu: Array<{
    label: string;
    target: MiniAppView;
    color: string;
    icon: React.ReactNode;
    gateTarget?: MiniAppView;
  }> = [
    {
      label: 'Link Akun Exness',
      target: ibVerified ? 'accounts' : 'onboarding',
      color: '#F59E0B',
      icon: <Link2 className="w-5 h-5" />,
    },
    { label: 'Dashboard IB', target: 'ib_dashboard', color: '#F97316', icon: <LayoutDashboard className="w-5 h-5" />, gateTarget: 'ib_dashboard' },
    { label: 'Daftar Klien', target: 'ib_clients', color: '#22C55E', icon: <Users className="w-5 h-5" />, gateTarget: 'ib_clients' },
    { label: 'Komisi Hari Ini', target: 'ib_commission', color: '#EAB308', icon: <DollarSign className="w-5 h-5" />, gateTarget: 'ib_commission' },
    { label: 'Level & Rank', target: 'ib_level', color: '#FB923C', icon: <Crown className="w-5 h-5" /> },
    { label: 'Kalkulator Lot', target: 'lot_calculator', color: '#10B981', icon: <Calculator className="w-5 h-5" /> },
    { label: 'Edukasi Panduan IB', target: 'academy', color: '#EC4899', icon: <GraduationCap className="w-5 h-5" />, gateTarget: 'academy' },
    { label: 'Support 24/7', target: 'support', color: '#EF4444', icon: <Headphones className="w-5 h-5" /> },
  ];

  const menuButton = (
    label: string,
    target: MiniAppView,
    color: string,
    icon: React.ReactNode,
    i: number,
    gateTarget?: MiniAppView
  ) => {
    const gate = menuGate(gateTarget ?? target);
    const robotLocked = target === 'robot' && !goldUnlocked;
    const locked = Boolean(gate) || robotLocked;
    return (
      <button
        key={label}
        onClick={() => onNavigate(target)}
        aria-label={locked ? `${label} terkunci${robotLocked ? ', minimal Gold' : gate ? `, minimal ${gate.minTierName}` : ''}` : label}
        className="jfx-onyx-menu relative flex flex-col items-center justify-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
        style={{ ...glass, animationDelay: `${i * 30}ms`, opacity: locked ? 0.85 : 1 }}
      >
        <span
          className="relative w-11 h-11 rounded-full flex items-center justify-center text-white shadow-lg"
          style={{ background: `linear-gradient(145deg, ${color}, #0D0B09 160%)`, boxShadow: `0 8px 20px -8px ${color}` }}
        >
          {icon}
          {locked && (
            <span className="absolute -top-1.5 -right-1.5 min-w-[18px] min-h-[18px] rounded-full bg-black border border-[#F97316]/70 flex items-center justify-center">
              <Lock className="w-2.5 h-2.5 text-[#FFB25E]" />
            </span>
          )}
        </span>
        <span className="text-[10px] font-bold leading-tight">{label}</span>
        {robotLocked ? (
          <span className="text-[9px] font-extrabold text-[#FFB25E] leading-none">Gold+</span>
        ) : gate ? (
          <span className="text-[9px] font-extrabold text-[#FFB25E] leading-none">VIP {gate.minTierName}</span>
        ) : null}
      </button>
    );
  };

  return (
    <section className="mb-5 text-white" style={{ fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif" }}>
      <div className="rounded-[28px] p-4 border border-[#F97316]/25" style={{ background: theme.grad }}>
        {/* Sapaan member asli + chip ID IB / kode referral + badge level */}
        <div>
          <h2 className="text-[22px] font-black leading-tight">
            Halo, <span className="text-[#FFB25E]">{firstName}</span>
          </h2>
          <p className="text-xs text-[#B8A99A] mt-0.5">Selamat datang kembali di dashboard IB kamu.</p>
          <div className="flex flex-wrap items-center gap-2 mt-3">
            <button
              onClick={() => void copyChip('ID IB', `JFX-${data.user.id}`)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#12100D] border border-[#F97316]/40 text-[11px] font-extrabold tabular-nums active:scale-95 transition-transform"
              aria-label="Salin ID IB"
            >
              ID IB: JFX-{data.user.id}
              <Copy className="w-3 h-3 text-[#F97316]" />
              {copiedChip === 'ID IB' && <span className="text-[#FFB25E]">Tersalin</span>}
            </button>
            <button
              onClick={() => void copyChip('Kode Referral', data.user.referralCode)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-[#12100D] border border-[#F97316]/40 text-[11px] font-extrabold font-mono-num active:scale-95 transition-transform"
              aria-label="Salin kode referral"
            >
              Kode Referral: {data.user.referralCode}
              <Copy className="w-3 h-3 text-[#F97316]" />
              {copiedChip === 'Kode Referral' && <span className="text-[#FFB25E]">Tersalin</span>}
            </button>
            <span className="inline-flex items-center gap-1 px-3 py-1.5 rounded-full bg-gradient-to-r from-[#F97316] to-[#F59E0B] text-black text-[11px] font-black">
              <Crown className="w-3.5 h-3.5" />
              {isMember ? `IB Level ${data.user.membershipTier}` : 'Belum VIP · Jadi VIP via IB'}
            </span>
          </div>
        </div>

        {/* Kartu harga XAU sendiri — terpisah dari saldo supaya tidak terbaca sebagai saldo. */}
        <div style={glass} className="mt-4 p-3.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold text-[#B8A99A]">XAU/USD · HARGA LIVE{xau ? ` · ${xau.source}` : ''}</p>
              <p className="text-[30px] leading-tight font-black tabular-nums text-[#FFB25E] drop-shadow-[0_0_14px_rgba(249,115,22,0.45)]">
                {xau ? `$${price.toFixed(2)}` : xauError ? 'Tidak tersedia' : 'Memuat…'}
              </p>
              {xau && (
                <p className="text-[10px] text-[#B8A99A]">
                  {xau.changePct24h !== null && (
                    <span className={xau.changePct24h >= 0 ? 'text-emerald-300' : 'text-rose-300'}>
                      {xau.changePct24h >= 0 ? '+' : ''}
                      {xau.changePct24h.toFixed(2)}% 24j ·{' '}
                    </span>
                  )}
                  {new Date(xau.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} WIB
                </p>
              )}
            </div>
            <div className="flex shrink-0 rounded-full bg-[#0D0B09] border border-[#F97316]/35 p-0.5" role="group" aria-label="Timeframe chart XAU">
              {(['M5', 'M15'] as const).map((tf) => (
                <button
                  key={tf}
                  onClick={() => setChartTf(tf)}
                  aria-pressed={chartTf === tf}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold transition-colors ${
                    chartTf === tf ? 'bg-gradient-to-r from-[#F97316] to-[#F59E0B] text-black' : 'text-[#B8A99A]'
                  }`}
                >
                  {tf}
                </button>
              ))}
            </div>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-2.5 text-center">
            {[
              ['BID', xau?.bid ? `$${xau.bid.toFixed(2)}` : '—'],
              ['ASK', xau?.ask ? `$${xau.ask.toFixed(2)}` : '—'],
              ['SPREAD', spreadPips !== null ? `${spreadPips.toFixed(1)} pips` : '—'],
            ].map(([label, value]) => (
              <div key={label} className="rounded-2xl bg-[#0D0B09] border border-[#F97316]/20 py-1.5">
                <p className="text-[9px] font-bold tracking-widest text-[#8A7B6B]">{label}</p>
                <p className="text-xs font-black tabular-nums">{value}</p>
              </div>
            ))}
          </div>
          {candleChart ? (
            <svg viewBox={`0 0 ${candleChart.W} ${candleChart.H}`} className="mt-2 w-full" role="img" aria-label={`Chart candlestick XAUUSD ${chartTf}`}>
              {[0.25, 0.5, 0.75].map((f) => (
                <line key={f} x1="0" x2={candleChart.plotW} y1={candleChart.H * f} y2={candleChart.H * f} stroke="rgba(249,115,22,0.14)" strokeWidth="1" />
              ))}
              <line x1="0" x2={candleChart.plotW} y1={candleChart.lastY} y2={candleChart.lastY} stroke="rgba(249,115,22,0.65)" strokeWidth="1" strokeDasharray="3 3" />
              {candleChart.bars.map((b, i) => (
                <g key={i} stroke={b.up ? '#34D399' : '#FB7185'} fill={b.up ? '#34D399' : '#FB7185'}>
                  <line x1={b.x} x2={b.x} y1={b.yHigh} y2={b.yLow} strokeWidth="1.1" />
                  <rect x={b.x - b.bodyW / 2} y={b.yTop} width={b.bodyW} height={b.bodyH} rx="0.8" stroke="none" />
                </g>
              ))}
              <text x={candleChart.plotW + 4} y="12" fontSize="9" fill="rgba(184,169,154,0.9)" className="tabular-nums">
                {candleChart.max.toFixed(0)}
              </text>
              <text x={candleChart.plotW + 4} y={Math.min(candleChart.H - 4, Math.max(12, candleChart.lastY + 3))} fontSize="9" fontWeight="800" fill="#F97316" className="tabular-nums">
                {candleChart.last.toFixed(0)}
              </text>
              <text x={candleChart.plotW + 4} y={candleChart.H - 3} fontSize="9" fill="rgba(184,169,154,0.9)" className="tabular-nums">
                {candleChart.min.toFixed(0)}
              </text>
            </svg>
          ) : (
            <p className="mt-3 text-[11px] text-[#B8A99A]">{xauError ? 'Chart candle tidak tersedia saat ini.' : 'Memuat chart candlestick…'}</p>
          )}
          {candleStats && (
            <div className="grid grid-cols-3 gap-2 mt-1.5 text-center">
              <div>
                <p className="text-[9px] font-bold tracking-widest text-[#8A7B6B]">TERTINGGI {chartTf}</p>
                <p className="text-xs font-black tabular-nums text-emerald-300">${candleStats.high.toFixed(2)}</p>
              </div>
              <div>
                <p className="text-[9px] font-bold tracking-widest text-[#8A7B6B]">TERENDAH {chartTf}</p>
                <p className="text-xs font-black tabular-nums text-rose-300">${candleStats.low.toFixed(2)}</p>
              </div>
              <div>
                <p className="text-[9px] font-bold tracking-widest text-[#8A7B6B]">PERUBAHAN {chartTf}</p>
                <p className={`text-xs font-black tabular-nums ${candleStats.change >= 0 ? 'text-emerald-300' : 'text-rose-300'}`}>
                  {candleStats.change >= 0 ? '+' : ''}${candleStats.change.toFixed(2)} ({candleStats.changePct >= 0 ? '+' : ''}
                  {candleStats.changePct.toFixed(2)}%)
                </p>
              </div>
            </div>
          )}
          <p className="mt-1.5 text-[10px] text-[#8A7B6B]">Candlestick {chartTf} · {xau?.candleSource || 'XAUUSD (biquote MT5)'}</p>
        </div>

        {/* Kartu saldo sendiri, di bawah kartu harga. */}
        <div style={glass} className="mt-3 p-3.5">
          <div className="flex items-center justify-between gap-3">
            <p className="text-[11px] font-bold tracking-widest text-[#B8A99A]">SALDO &amp; REWARD SAYA</p>
            <button
              onClick={() => onNavigate('wallet')}
              className="px-3.5 py-2 rounded-full bg-gradient-to-r from-[#F97316] to-[#F59E0B] text-black text-xs font-black active:scale-95 transition-transform inline-flex items-center gap-1.5 shadow-[0_8px_22px_-8px_rgba(249,115,22,0.9)]"
            >
              <Wallet className="w-3.5 h-3.5" /> Tarik Dana
            </button>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-2.5 text-center">
            {[
              ['Saldo', `$${balance.toFixed(2)}`],
              ['Cashback', `$${lifetime.toFixed(2)}`],
              ['Poin', `${points}`],
            ].map(([label, value]) => (
              <div key={label} className="bg-[#0D0B09] border border-[#F97316]/20 rounded-2xl py-2">
                <p className="text-[10px] font-bold text-[#8A7B6B]">{label}</p>
                <p className="font-black tabular-nums text-[#FFB25E]">{value}</p>
              </div>
            ))}
          </div>
          {isMember && nextTierName ? (
            <div className="mt-3">
              <div className="flex justify-between text-[11px] text-[#B8A99A]">
                <span>
                  Progress ke <b className="text-white">{nextTierName}</b>
                </span>
                <span className="tabular-nums">
                  {tierProgress}% · kurang {tierRemaining.toFixed(2)} lot
                </span>
              </div>
              <div className="h-2.5 rounded-full bg-[#241C15] overflow-hidden mt-1.5">
                <div className="h-full rounded-full bg-gradient-to-r from-[#EA580C] to-[#F59E0B]" style={{ width: `${Math.max(3, tierProgress)}%` }} />
              </div>
            </div>
          ) : isMember ? (
            <p className="text-[11px] text-[#B8A99A] mt-3">Level tertinggi sudah tercapai.</p>
          ) : (
            <p className="text-[11px] text-[#B8A99A] mt-3">
              Saldo dan cashback terisi setelah akun Exness kamu terverifikasi di bawah IB Juragan FX.
            </p>
          )}
        </div>

        {/* Grid Menu IB 8 sesuai preview */}
        <p className="mt-4 mb-2 text-xs font-extrabold tracking-widest text-[#FFB25E]">MENU IB</p>
        <div className="grid grid-cols-4 gap-2">
          {ibMenu.map((m, i) => menuButton(m.label, m.target, m.color, m.icon, i, m.gateTarget))}
        </div>

        {/* Banner Program IB: cashback tier asli 20-50% */}
        <button
          onClick={() => onNavigate('ib_level')}
          className="mt-3 w-full text-left rounded-3xl p-4 border border-[#F97316]/60 bg-gradient-to-r from-[#1C1206] via-[#12100D] to-black shadow-[0_0_32px_-12px_rgba(249,115,22,0.8)] active:scale-[0.99] transition-transform"
        >
          <p className="text-[10px] font-black tracking-[0.22em] text-[#F97316]">PROGRAM IB JURAGAN FX</p>
          <p className="font-black text-[17px] leading-snug mt-1">
            Cashback komisi <span className="text-[#FFB25E]">20% – 50%</span> sesuai level IB
          </p>
          <p className="text-[11px] text-[#B8A99A] mt-1">
            Bronze 20% · Silver 30% · Gold 40% · Platinum 45% · Diamond 50% dari komisi partner terkonfirmasi.
          </p>
          <span className="inline-flex mt-2.5 px-3 py-1.5 rounded-full bg-gradient-to-r from-[#F97316] to-[#F59E0B] text-black text-[11px] font-black">
            Lihat Level &amp; Rank
          </span>
        </button>

        {/* Banner Robot Trading (gerbang Gold di UI) */}
        <button
          onClick={() => onNavigate('robot')}
          className="mt-3 w-full text-left rounded-3xl p-4 border border-[#F97316]/45 bg-[#12100D] shadow-[0_0_28px_-14px_rgba(249,115,22,0.7)] active:scale-[0.99] transition-transform"
          aria-label={goldUnlocked ? 'Robot Trading' : 'Robot Trading terkunci, minimal Gold'}
        >
          <div className="flex items-center gap-3">
            <span className="w-12 h-12 rounded-full bg-[#F97316]/15 border border-[#F97316]/55 flex items-center justify-center shrink-0">
              <Bot className="w-6 h-6 text-[#F97316]" />
            </span>
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 font-black">
                Robot Trading
                {!goldUnlocked && (
                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-black border border-[#F97316]/60 text-[10px] font-black text-[#FFB25E]">
                    <Lock className="w-3 h-3" /> Gold+
                  </span>
                )}
              </span>
              <span className="block text-[11px] text-[#B8A99A] mt-0.5">
                {goldUnlocked
                  ? 'Akses Gold aktif: bot Paper, Demo, dan Live akun MT5 Exness.'
                  : 'Khusus Gold+: bot strategi XAU paper/demo/live. Naikkan level IB untuk membuka.'}
              </span>
            </span>
          </div>
        </button>

        <p className="mt-4 mb-2 text-xs font-extrabold tracking-widest text-[#FFB25E]">MENU JURAGAN FX</p>
        <div className="grid grid-cols-4 gap-2">
          {(showMoreMenu ? [...MENU_PRIMARY, ...MENU_MORE] : MENU_PRIMARY).map(([label, target, color, icon], i) =>
            menuButton(label, target, color, icon, i)
          )}
          <button
            onClick={() => setShowMoreMenu((v) => !v)}
            aria-expanded={showMoreMenu}
            className="jfx-onyx-menu flex flex-col items-center justify-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
            style={glass}
          >
            <span className="w-11 h-11 rounded-full flex items-center justify-center text-white shadow-lg" style={{ background: 'linear-gradient(145deg, #EA580C, #0D0B09 160%)' }}>
              {showMoreMenu ? <ChevronDown className="w-5 h-5 rotate-180 transition-transform" /> : <LayoutGrid className="w-5 h-5" />}
            </span>
            <span className="text-[10px] font-bold leading-tight">{showMoreMenu ? 'Tutup' : 'Lainnya'}</span>
          </button>
        </div>

        <p className="mt-4 mb-2 text-xs font-extrabold tracking-widest text-[#FFB25E]">FITUR BARU + MODERN · 20 FITUR</p>
        <div className="grid grid-cols-4 gap-2">
          {(showMoreFeatures ? FEATURES : FEATURES.filter((f) => FEATURE_PRIMARY_IDS.includes(f.id))).map((f, i) => {
            const gate = featureGate(f.id);
            return (
              <button
                key={f.id}
                onClick={() => togglePanel(f.id)}
                aria-label={gate ? `${f.name} terkunci, minimal ${gate.minTierName}` : f.name}
                className="jfx-onyx-menu relative flex flex-col items-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
                style={{ ...glass, animationDelay: `${i * 35}ms`, opacity: gate ? 0.85 : 1, outline: open === f.id ? '2px solid rgba(249,115,22,0.85)' : 'none' }}
              >
                <span
                  className="relative w-11 h-11 rounded-full flex items-center justify-center text-white shadow-lg"
                  style={{ background: `linear-gradient(145deg, ${f.color}, #0D0B09 160%)`, boxShadow: `0 8px 20px -8px ${f.color}` }}
                >
                  {f.icon}
                  {gate && (
                    <span className="absolute -top-1.5 -right-1.5 min-w-[18px] min-h-[18px] rounded-full bg-black border border-[#F97316]/70 flex items-center justify-center">
                      <Lock className="w-2.5 h-2.5 text-[#FFB25E]" />
                    </span>
                  )}
                </span>
                <span className="text-[10px] font-bold leading-tight">{f.name}</span>
                {gate && <span className="text-[9px] font-extrabold text-[#FFB25E] leading-none">VIP {gate.minTierName}</span>}
              </button>
            );
          })}
          <button
            onClick={() => setShowMoreFeatures((v) => !v)}
            aria-expanded={showMoreFeatures}
            className="jfx-onyx-menu flex flex-col items-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
            style={glass}
          >
            <span className="w-11 h-11 rounded-full flex items-center justify-center text-white shadow-lg" style={{ background: 'linear-gradient(145deg, #EA580C, #0D0B09 160%)' }}>
              {showMoreFeatures ? <ChevronDown className="w-5 h-5 rotate-180 transition-transform" /> : <LayoutGrid className="w-5 h-5" />}
            </span>
            <span className="text-[10px] font-bold leading-tight">{showMoreFeatures ? 'Tutup' : 'Fitur Lainnya'}</span>
          </button>
        </div>

        {renderPanel()}

        <p className="mt-3 text-[11px] text-[#8A7B6B] flex items-center gap-1.5">
          <MessageCircle className="w-3.5 h-3.5" />
          Semua fitur di sini asli dan tersimpan di akunmu. Posisi terminal adalah latihan (paper), bukan order Exness.
        </p>
      </div>

      {toast && (
        <div className="fixed left-1/2 -translate-x-1/2 bottom-24 z-50 px-4 py-2.5 rounded-full bg-[#12100D] border border-[#F97316]/60 text-[#FFB25E] text-xs font-extrabold shadow-2xl jfx-onyx-pop">
          {toast}
        </div>
      )}
    </section>
  );
}
