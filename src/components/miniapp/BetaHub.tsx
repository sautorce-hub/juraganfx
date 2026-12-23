import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award, Bell, BookOpen, Bot, CalendarDays, Calculator, ChevronDown, CreditCard, Crown,
  DollarSign, Flame, Gift, GraduationCap, HelpCircle, Landmark, LineChart,
  LayoutGrid, ListChecks, Lock, MessageCircle, Palette, PlusCircle, Rocket, ShieldCheck,
  Sparkles, Sun, Target, TrendingUp, Trophy, Users, Wallet, X, Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { FeatureGateKey } from '../../lib/featureGates.ts';
import { VIEW_GATE_MAP } from './HomeTab.tsx';
import type { DashboardPayload, FeatureGateStatusDto, MiniAppView } from './types.ts';

/**
 * Konsep D (Glass Gradient) — hub fitur member asli.
 * Semua panel membaca/menulis API member (/api/member/*) yang
 * tersimpan di Postgres. Posisi terminal adalah latihan (paper)
 * dengan harga asli, bukan order broker.
 */

const THEMES = [
  { id: 'ungu', name: 'Ungu-Biru', grad: 'linear-gradient(160deg,#3b1d7a 0%,#1d2a8f 55%,#0b3b8f 100%)' },
  { id: 'emerald', name: 'Emerald', grad: 'linear-gradient(160deg,#064e3b 0%,#065f46 55%,#0f766e 100%)' },
  { id: 'sunset', name: 'Sunset', grad: 'linear-gradient(160deg,#7c2d12 0%,#9d174d 55%,#6d28d9 100%)' },
  { id: 'ocean', name: 'Ocean', grad: 'linear-gradient(160deg,#082f49 0%,#075985 55%,#155e75 100%)' },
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
  { id: 'journal', name: 'Jurnal Trading', icon: <ListChecks className="w-5 h-5" />, color: '#14b8a6' },
  { id: 'signalroom', name: 'Signal Room VIP', icon: <Target className="w-5 h-5" />, color: '#a855f7' },
  { id: 'risk', name: 'Kalkulator Risiko', icon: <Calculator className="w-5 h-5" />, color: '#f59e0b' },
  { id: 'leaderboard', name: 'Leaderboard', icon: <Trophy className="w-5 h-5" />, color: '#eab308' },
  { id: 'missions', name: 'Misi Harian', icon: <Flame className="w-5 h-5" />, color: '#f97316' },
  { id: 'aichart', name: 'AI Analisis Chart', icon: <LineChart className="w-5 h-5" />, color: '#06b6d4' },
  { id: 'calendar', name: 'Kalender XAU', icon: <CalendarDays className="w-5 h-5" />, color: '#ef4444' },
  { id: 'rebate', name: 'Simulator Rebate', icon: <Gift className="w-5 h-5" />, color: '#22c55e' },
  { id: 'tier', name: 'Tantangan Tier', icon: <Crown className="w-5 h-5" />, color: '#d4af37' },
  { id: 'personal', name: 'Beranda Personal', icon: <Sparkles className="w-5 h-5" />, color: '#8b5cf6' },
  { id: 'terminal', name: 'Terminal XAU', icon: <LineChart className="w-5 h-5" />, color: '#3b82f6' },
  { id: 'assistant', name: 'AI Assistant', icon: <Bot className="w-5 h-5" />, color: '#ec4899' },
  { id: 'notif', name: 'Notifikasi Pintar', icon: <Bell className="w-5 h-5" />, color: '#6366f1' },
  { id: 'gamify', name: 'Gamifikasi', icon: <Rocket className="w-5 h-5" />, color: '#f43f5e' },
  { id: 'walletx', name: 'Dompet Transparan', icon: <Wallet className="w-5 h-5" />, color: '#10b981' },
  { id: 'onboarding', name: 'Onboarding 3 Langkah', icon: <ShieldCheck className="w-5 h-5" />, color: '#0ea5e9' },
  { id: 'theme', name: 'Tema & Personalisasi', icon: <Palette className="w-5 h-5" />, color: '#a855f7' },
  { id: 'community', name: 'Komunitas', icon: <Users className="w-5 h-5" />, color: '#14b8a6' },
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
  ['Pusat Reward', 'rewards', '#8b5cf6', <Gift className="w-5 h-5" />],
  ['Sinyal XAU', 'signals', '#f97316', <TrendingUp className="w-5 h-5" />],
  ['Tarik Dana', 'wallet', '#10b981', <Wallet className="w-5 h-5" />],
  ['Aktivasi IB', 'onboarding', '#10b981', <ShieldCheck className="w-5 h-5" />],
  ['Akun Trading', 'accounts', '#6366f1', <CreditCard className="w-5 h-5" />],
  ['VIP Club', 'vip', '#f59e0b', <Crown className="w-5 h-5" />],
  ['Market Scanner', 'scanner', '#8b5cf6', <Target className="w-5 h-5" />],
  ['AI Outlook & News', 'ai_outlook', '#ec4899', <Sun className="w-5 h-5" />],
  ['Kalender Ekonomi', 'calendar', '#f43f5e', <CalendarDays className="w-5 h-5" />],
  ['Kalkulator Trading', 'calculators', '#14b8a6', <Calculator className="w-5 h-5" />],
  ['Komunitas VIP', 'community', '#14b8a6', <Users className="w-5 h-5" />],
];
const MENU_MORE: MenuItem[] = [
  ['Pusat Cashback', 'cashback', '#22c55e', <DollarSign className="w-5 h-5" />],
  ['Promosi & VIP Club', 'promotions', '#a855f7', <Zap className="w-5 h-5" />],
  ['Lencana VIP', 'badges', '#f59e0b', <Award className="w-5 h-5" />],
  ['Leaderboard', 'leaderboard', '#eab308', <Trophy className="w-5 h-5" />],
  ['Jurnal Trading', 'journal', '#0ea5e9', <BookOpen className="w-5 h-5" />],
  ['Akademi', 'academy', '#a855f7', <GraduationCap className="w-5 h-5" />],
  ['Buka Akun', 'brokers', '#ec4899', <PlusCircle className="w-5 h-5" />],
  ['Notifikasi', 'notifications', '#3b82f6', <Bell className="w-5 h-5" />],
  ['Bantuan & Tiket', 'support', '#06b6d4', <HelpCircle className="w-5 h-5" />],
];

const glass: React.CSSProperties = {
  background: 'rgba(255,255,255,0.10)',
  border: '1px solid rgba(255,255,255,0.22)',
  backdropFilter: 'blur(14px)',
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
  const toastTimer = useRef<number | null>(null);
  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 3200);
  };
  const fail = (e: unknown) => showToast(e instanceof Error ? e.message : 'Gagal, coba lagi');

  // Harga XAU asli dari server: spot Gold-API, candle + bid/ask Binance PAXG.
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
      <div className="mx-auto w-12 h-12 rounded-full bg-white/12 border border-white/25 flex items-center justify-center">
        <Lock className="w-5 h-5 text-amber-300" />
      </div>
      <p className="font-extrabold">Fitur VIP Terkunci · Minimal {gate.minTierName}</p>
      <p className="text-white/80 text-xs leading-relaxed">
        {gate.reason === 'tier_insufficient'
          ? `Tier kamu ${gate.currentTier}. Progress naik tier: ${gate.currentLots.toFixed(2)} / ${gate.requiredLots.toFixed(2)} lot (${gate.progressPct}%), kurang ${gate.missingLots.toFixed(2)} lot lagi.`
          : 'Fitur ini khusus member VIP terverifikasi IB. VIP didapat lewat registrasi dan verifikasi akun Exness di bawah IB Juragan FX, tanpa bayar.'}
      </p>
      {gate.reason === 'tier_insufficient' && (
        <div className="h-2.5 rounded-full bg-white/15 overflow-hidden">
          <div className="h-full bg-gradient-to-r from-amber-300 to-pink-400" style={{ width: `${Math.min(100, Math.max(4, gate.progressPct))}%` }} />
        </div>
      )}
      <div className="flex gap-2 justify-center pt-1">
        <button className={btn} onClick={() => onNavigate('onboarding')}>Jadi VIP via IB</button>
        <button className={btnGhost} onClick={() => onNavigate('promotions')}>Lihat Benefit Tier</button>
      </div>
    </div>
  ));

  const panel = (title: string, body: React.ReactNode) => (
    <div style={glass} className="p-4 mt-3 jfx-beta-pop">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="font-extrabold text-[15px]">{title}</h3>
        <button onClick={() => setOpen(null)} aria-label="Tutup" className="p-1 rounded-full bg-white/10">
          <X className="w-4 h-4" />
        </button>
      </div>
      {body}
    </div>
  );

  const btn =
    'px-3 py-2 rounded-2xl bg-white text-[#1d2a8f] font-extrabold text-xs active:scale-95 transition-transform disabled:opacity-50';
  const btnGhost =
    'px-3 py-2 rounded-2xl bg-white/12 border border-white/25 font-bold text-xs active:scale-95 transition-transform disabled:opacity-50';
  const input =
    'w-full px-3 py-2 rounded-2xl bg-white/12 border border-white/25 text-sm outline-none placeholder:text-white/50';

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
              <div key={a.id} className="flex items-center justify-between gap-2 bg-white/8 rounded-2xl px-3 py-2">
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
              <div key={j.id} className="flex items-center justify-between gap-2 bg-white/8 rounded-2xl px-3 py-2">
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
            <p className="text-white/85">Sinyal XAU <b>live-test breakout</b> hanya di timeframe <b>M5 dan M15</b>, jam aktif 14:00–04:00 WIB. Logika ini belum terbukti menguntungkan (backtest minus), jadi hasil berjalan ditampilkan apa adanya. Tidak ada sinyal karangan di sini.</p>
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
            <p className="bg-white/8 rounded-2xl px-3 py-2">Lot aman: <b>{riskLot.toFixed(2)} lot</b> · Risiko ${(risk.modal * risk.pct / 100).toFixed(2)} · Margin 1:500 ≈ ${((riskLot * 100 * price) / 500).toFixed(2)}</p>
            <button className={btnGhost} onClick={() => onNavigate('calculators')}>Kalkulator lengkap</button>
          </div>
        ));
      case 'leaderboard':
        return panel('Leaderboard Trader Mingguan', (
          <div className="space-y-2 text-sm">
            {leaderboard.length === 0 && <p className="text-white/80">Belum ada volume cashback terverifikasi minggu ini, jadi leaderboard masih kosong. Data ditampilkan apa adanya dari transaksi asli.</p>}
            {leaderboard.map((e) => (
              <div key={e.rank} className="flex justify-between bg-white/8 rounded-2xl px-3 py-2">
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
              <div key={m.code} className="flex items-center justify-between bg-white/8 rounded-2xl px-3 py-2">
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
            {chartResult && <p className="bg-white/8 rounded-2xl px-3 py-2">{chartResult}</p>}
            <button className={btnGhost} onClick={() => onNavigate('ai_outlook')}>AI Outlook</button>
          </div>
        ));
      case 'calendar': {
        const events = (data.upcomingEvents || []).slice(0, 4);
        return panel('Kalender Ekonomi + Dampak XAU', (
          <div className="space-y-2 text-sm">
            {events.length === 0 && <p className="text-white/80">Belum ada event mendatang di data live saat ini.</p>}
            {events.map((e) => (
              <div key={e.id} className="bg-white/8 rounded-2xl px-3 py-2">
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
            <input type="range" min={0.1} max={20} step={0.1} value={lots} onChange={(e) => setLots(parseFloat(e.target.value))} className="w-full accent-white" />
            {TIERS.map((t) => (
              <div key={t.name} className="flex justify-between bg-white/8 rounded-2xl px-3 py-2">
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
                  <div className="h-3 rounded-full bg-white/15 overflow-hidden">
                    <div className="h-full bg-gradient-to-r from-amber-300 to-pink-400 transition-all" style={{ width: `${Math.min(100, Math.max(0, pct))}%` }} />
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
            <p className="bg-white/8 rounded-2xl px-3 py-2">Rekomendasi: {data.rewardPoints?.todayCheckinClaimed ? 'cek misi harian untuk poin tambahan.' : 'check-in hari ini belum diklaim, ambil poinnya di Pusat Reward.'}</p>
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
                <div key={p.id} className="flex items-center justify-between bg-white/8 rounded-2xl px-3 py-2">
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
                ['Rebate saya berapa?', () => `Tier kamu ${data.user.membershipTier}. Saldo dompet $${balance.toFixed(2)}, cashback seumur hidup $${lifetime.toFixed(2)}. Ladder: Bronze 40%, Silver 50%, Gold 60%, Platinum 65%, Diamond 70% dari komisi partner terkonfirmasi.`],
                ['Poin saya?', () => `Kamu punya ${points} JFX Points, streak check-in ${streak} hari. Tambah poin lewat misi harian dan Pusat Reward.`],
                ['Cara jadi VIP?', () => 'VIP didapat lewat registrasi dan verifikasi akun Exness di bawah jaringan IB Juragan FX, tanpa bayar.'],
                ['Sinyal aktif?', () => 'Sinyal XAU live-test breakout hanya M5 dan M15, jam aktif 14:00–04:00 WIB. Logikanya belum terbukti menguntungkan, hasilnya ditampilkan apa adanya di menu Sinyal.'],
              ].map(([q, a]) => (
                <button key={q as string} className={btnGhost} onClick={() => setAiAnswer((a as () => string)())}>{q as string}</button>
              ))}
            </div>
            {aiAnswer && <p className="bg-white/8 rounded-2xl px-3 py-2">{aiAnswer}</p>}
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
              <div key={key} className="flex items-center justify-between bg-white/8 rounded-2xl px-3 py-2">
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
              <div key={n.id} className="bg-white/8 rounded-2xl px-3 py-2">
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
              <div key={s.name} className="flex justify-between bg-white/8 rounded-2xl px-3 py-2">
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
            <p className="text-white/80">Ganti gradasi tampilan:</p>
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
                <div className="h-4 rounded-full bg-white/20 w-3/4" />
                <div className="h-4 rounded-full bg-white/15 w-1/2" />
                <div className="h-10 rounded-3xl bg-white/10" />
              </div>
            )}
          </div>
        ));
      default:
        return null;
    }
  };


  return (
    <section className="mb-5 text-white" style={{ fontFamily: "'Nunito', 'Plus Jakarta Sans', sans-serif" }}>
      <div className="rounded-[28px] p-4" style={{ background: theme.grad }}>
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <img src="/assets/jfx-logo-transparan.png" alt="Juragan FX" className="w-12 h-12 object-contain shrink-0"
              onError={(e) => { (e.target as HTMLImageElement).style.display = 'none'; }} />
            <div className="min-w-0">
              <p className="text-[11px] font-bold tracking-widest text-white/70">JURAGAN FX · GLASS GRADIENT</p>
              <h2 className="text-lg font-black leading-tight truncate">Halo, {firstName} 👋</h2>
              <p className="text-xs text-white/80">{data.user.membershipTier} · Exness + XAU</p>
            </div>
          </div>
        </div>

        {/* Kartu harga XAU sendiri — terpisah dari saldo supaya tidak terbaca sebagai saldo. */}
        <div style={glass} className="mt-4 p-3.5">
          <div className="flex items-start justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold text-white/70">XAU/USD · HARGA LIVE{xau ? ` · ${xau.source}` : ''}</p>
              <p className="text-[28px] leading-tight font-black tabular-nums">{xau ? `$${price.toFixed(2)}` : xauError ? 'Tidak tersedia' : 'Memuat…'}</p>
              {xau && (
                <p className="text-[10px] text-white/70">
                  {xau.changePct24h !== null && <span className={xau.changePct24h >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{xau.changePct24h >= 0 ? '+' : ''}{xau.changePct24h.toFixed(2)}% 24j · </span>}
                  {new Date(xau.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} WIB
                </p>
              )}
            </div>
            <div className="flex shrink-0 rounded-full bg-white/10 border border-white/20 p-0.5" role="group" aria-label="Timeframe chart XAU">
              {(['M5', 'M15'] as const).map((tf) => (
                <button key={tf} onClick={() => setChartTf(tf)} aria-pressed={chartTf === tf}
                  className={`px-2.5 py-1 rounded-full text-[11px] font-extrabold transition-colors ${chartTf === tf ? 'bg-white text-[#1d2a8f]' : 'text-white/75'}`}>
                  {tf}
                </button>
              ))}
            </div>
          </div>
          {candleChart ? (
            <svg viewBox={`0 0 ${candleChart.W} ${candleChart.H}`} className="mt-2 w-full" role="img"
              aria-label={`Chart candlestick XAU ${chartTf}, candle referensi Binance PAXG/USD`}>
              {[0.25, 0.5, 0.75].map((f) => (
                <line key={f} x1="0" x2={candleChart.plotW} y1={candleChart.H * f} y2={candleChart.H * f}
                  stroke="rgba(255,255,255,0.12)" strokeWidth="1" />
              ))}
              <line x1="0" x2={candleChart.plotW} y1={candleChart.lastY} y2={candleChart.lastY}
                stroke="rgba(251,191,36,0.55)" strokeWidth="1" strokeDasharray="3 3" />
              {candleChart.bars.map((b, i) => (
                <g key={i} stroke={b.up ? '#34d399' : '#fb7185'} fill={b.up ? '#34d399' : '#fb7185'}>
                  <line x1={b.x} x2={b.x} y1={b.yHigh} y2={b.yLow} strokeWidth="1.1" />
                  <rect x={b.x - b.bodyW / 2} y={b.yTop} width={b.bodyW} height={b.bodyH} rx="0.8" stroke="none" />
                </g>
              ))}
              <text x={candleChart.plotW + 4} y="12" fontSize="9" fill="rgba(255,255,255,0.65)" className="tabular-nums">
                {candleChart.max.toFixed(0)}
              </text>
              <text x={candleChart.plotW + 4} y={Math.min(candleChart.H - 4, Math.max(12, candleChart.lastY + 3))} fontSize="9" fontWeight="800" fill="#fbbf24" className="tabular-nums">
                {candleChart.last.toFixed(0)}
              </text>
              <text x={candleChart.plotW + 4} y={candleChart.H - 3} fontSize="9" fill="rgba(255,255,255,0.65)" className="tabular-nums">
                {candleChart.min.toFixed(0)}
              </text>
            </svg>
          ) : (
            <p className="mt-3 text-[11px] text-white/65">{xauError ? 'Chart candle tidak tersedia saat ini.' : 'Memuat chart candlestick…'}</p>
          )}
          <p className="mt-1 text-[10px] text-white/55">
            Candlestick {chartTf} · {xau?.candleSource || 'Binance PAXG/USD (referensi)'} · harga spot Gold-API
          </p>
        </div>

        {/* Kartu saldo sendiri, di bawah kartu harga. */}
        <div style={glass} className="mt-3 p-3.5">
          <p className="text-[11px] font-bold tracking-widest text-white/70">SALDO &amp; REWARD SAYA</p>
          <div className="grid grid-cols-3 gap-2 mt-2 text-center">
            {[
              ['Saldo', `$${balance.toFixed(2)}`],
              ['Cashback', `$${lifetime.toFixed(2)}`],
              ['Poin', `${points}`],
            ].map(([label, value]) => (
              <div key={label} className="bg-white/10 rounded-2xl py-2">
                <p className="text-[10px] font-bold text-white/65">{label}</p>
                <p className="font-black tabular-nums">{value}</p>
              </div>
            ))}
          </div>
        </div>


        <p className="mt-4 mb-2 text-xs font-extrabold tracking-widest text-white/75">MENU JURAGAN FX</p>
        <div className="grid grid-cols-4 gap-2">
          {(showMoreMenu ? [...MENU_PRIMARY, ...MENU_MORE] : MENU_PRIMARY).map(([label, target, color, icon], i) => {
            const gate = menuGate(target);
            return (
            <button
              key={label}
              onClick={() => onNavigate(target)}
              aria-label={gate ? `${label} terkunci, minimal ${gate.minTierName}` : label}
              className="jfx-beta-menu relative flex flex-col items-center justify-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
              style={{ ...glass, animationDelay: `${i * 30}ms`, opacity: gate ? 0.82 : 1 }}
            >
              <span className="relative w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-lg" style={{ background: color }}>
                {icon}
                {gate && (
                  <span className="absolute -top-1.5 -right-1.5 w-4.5 h-4.5 min-w-[18px] min-h-[18px] rounded-full bg-[#1d2a8f] border border-amber-300/70 flex items-center justify-center">
                    <Lock className="w-2.5 h-2.5 text-amber-300" />
                  </span>
                )}
              </span>
              <span className="text-[10px] font-bold leading-tight">{label}</span>
              {gate && <span className="text-[9px] font-extrabold text-amber-300 leading-none">VIP {gate.minTierName}</span>}
            </button>
            );
          })}
          <button
            onClick={() => setShowMoreMenu((v) => !v)}
            aria-expanded={showMoreMenu}
            className="jfx-beta-menu flex flex-col items-center justify-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
            style={glass}
          >
            <span className="w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-lg" style={{ background: '#6366f1' }}>
              {showMoreMenu ? <ChevronDown className="w-5 h-5 rotate-180 transition-transform" /> : <LayoutGrid className="w-5 h-5" />}
            </span>
            <span className="text-[10px] font-bold leading-tight">{showMoreMenu ? 'Tutup' : 'Lainnya'}</span>
          </button>
        </div>

        <p className="mt-4 mb-2 text-xs font-extrabold tracking-widest text-white/75">FITUR BARU + MODERN · 20 FITUR</p>
        <div className="grid grid-cols-4 gap-2">
          {(showMoreFeatures ? FEATURES : FEATURES.filter((f) => FEATURE_PRIMARY_IDS.includes(f.id))).map((f, i) => {
            const gate = featureGate(f.id);
            return (
            <button
              key={f.id}
              onClick={() => togglePanel(f.id)}
              aria-label={gate ? `${f.name} terkunci, minimal ${gate.minTierName}` : f.name}
              className="jfx-beta-menu relative flex flex-col items-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
              style={{ ...glass, animationDelay: `${i * 35}ms`, opacity: gate ? 0.82 : 1, outline: open === f.id ? '2px solid rgba(255,255,255,0.8)' : 'none' }}
            >
              <span className="relative w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-lg" style={{ background: f.color }}>
                {f.icon}
                {gate && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] min-h-[18px] rounded-full bg-[#1d2a8f] border border-amber-300/70 flex items-center justify-center">
                    <Lock className="w-2.5 h-2.5 text-amber-300" />
                  </span>
                )}
              </span>
              <span className="text-[10px] font-bold leading-tight">{f.name}</span>
              {gate && <span className="text-[9px] font-extrabold text-amber-300 leading-none">VIP {gate.minTierName}</span>}
            </button>
            );
          })}
          <button
            onClick={() => setShowMoreFeatures((v) => !v)}
            aria-expanded={showMoreFeatures}
            className="jfx-beta-menu flex flex-col items-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
            style={glass}
          >
            <span className="w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-lg" style={{ background: '#6366f1' }}>
              {showMoreFeatures ? <ChevronDown className="w-5 h-5 rotate-180 transition-transform" /> : <LayoutGrid className="w-5 h-5" />}
            </span>
            <span className="text-[10px] font-bold leading-tight">{showMoreFeatures ? 'Tutup' : 'Fitur Lainnya'}</span>
          </button>
        </div>

        {renderPanel()}

        <p className="mt-3 text-[11px] text-white/65 flex items-center gap-1.5">
          <MessageCircle className="w-3.5 h-3.5" />
          Semua fitur di sini asli dan tersimpan di akunmu. Posisi terminal adalah latihan (paper), bukan order Exness.
        </p>
      </div>

      {toast && (
        <div className="fixed left-1/2 -translate-x-1/2 bottom-24 z-50 px-4 py-2.5 rounded-full bg-white text-[#1d2a8f] text-xs font-extrabold shadow-2xl jfx-beta-pop">
          {toast}
        </div>
      )}
    </section>
  );
}
