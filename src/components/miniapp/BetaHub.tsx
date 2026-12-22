import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  Award, Bell, BookOpen, Bot, CalendarDays, Calculator, CreditCard, Crown,
  DollarSign, Flame, Gift, GraduationCap, HelpCircle, Landmark, LineChart,
  ListChecks, MessageCircle, Palette, PlusCircle, Rocket, ShieldCheck,
  Sparkles, Sun, Target, TrendingUp, Trophy, Users, Wallet, X, Zap,
} from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import type { DashboardPayload, MiniAppView } from './types.ts';

/**
 * Beta konsep D (Glass Gradient) — hub fitur baru + modern.
 * Data member asli diambil dari dashboard live; semua angka contoh
 * diberi label "Simulasi" agar tidak terbaca sebagai data asli.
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

const glass: React.CSSProperties = {
  background: 'rgba(255,255,255,0.10)',
  border: '1px solid rgba(255,255,255,0.22)',
  backdropFilter: 'blur(14px)',
  borderRadius: 24,
};

function SimBadge() {
  return (
    <span className="px-1.5 py-0.5 rounded-md bg-white/15 border border-white/30 text-[9px] font-extrabold tracking-widest">
      SIMULASI
    </span>
  );
}

export function BetaHub({
  data,
  onNavigate,
}: {
  data: DashboardPayload;
  onNavigate: (v: MiniAppView) => void;
}) {
  const [theme, setTheme] = useState(THEMES[0]);
  const [open, setOpen] = useState<FeatureId | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const toastTimer = useRef<number | null>(null);
  const showToast = (msg: string) => {
    setToast(msg);
    if (toastTimer.current) window.clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(null), 2600);
  };

  // Harga XAU asli dari server: spot Gold-API, candle + bid/ask Binance PAXG.
  const [xau, setXau] = useState<{
    price: number; bid: number | null; ask: number | null;
    changePct24h: number | null; source: string; timestamp: string;
    candleSource: string; fetchedAt: string;
  } | null>(null);
  const [history, setHistory] = useState<number[]>([]);
  const [xauError, setXauError] = useState(false);
  useEffect(() => {
    let alive = true;
    const load = async () => {
      try {
        const res = await apiRequest<{
          available: boolean; price: number; bid: number | null; ask: number | null;
          changePct24h: number | null; source: string; timestamp: string;
          candleSource: string; fetchedAt: string;
          candles: Array<{ t: number; c: number }>;
        }>('/api/market/xau-live');
        if (!alive || !res.available) return;
        setXau(res);
        setXauError(false);
        if (res.candles?.length) setHistory(res.candles.map((c) => c.c));
      } catch {
        if (alive) setXauError(true);
      }
    };
    load();
    const t = window.setInterval(load, 10000);
    return () => { alive = false; window.clearInterval(t); };
  }, []);
  const price = xau?.price ?? 0;
  const spark = useMemo(() => {
    if (history.length < 2) return '';
    const min = Math.min(...history);
    const max = Math.max(...history);
    const range = max - min || 1;
    return history
      .map((v, i) => `${(i / (history.length - 1)) * 100},${34 - ((v - min) / range) * 30}`)
      .join(' ');
  }, [history]);

  const [position, setPosition] = useState<{ side: 'BUY' | 'SELL'; entry: number } | null>(null);
  const posPips = position
    ? ((position.side === 'BUY' ? price - position.entry : position.entry - price) * 10)
    : 0;

  const [alertLevel, setAlertLevel] = useState('');
  const [alerts, setAlerts] = useState<number[]>([]);
  const [journal, setJournal] = useState<Array<{ note: string; pips: number }>>([
    { note: 'Contoh: buy pullback sesi London', pips: 42 },
    { note: 'Contoh: sell rejection resistance', pips: -18 },
  ]);
  const [journalNote, setJournalNote] = useState('');
  const [risk, setRisk] = useState({ modal: 500, pct: 1, sl: 30 });
  const riskLot = Math.max(0, (risk.modal * (risk.pct / 100)) / (risk.sl * 10) || 0);
  const [missions, setMissions] = useState([
    { name: 'Login hari ini', pts: 10, done: false },
    { name: 'Buka kalender ekonomi', pts: 10, done: false },
    { name: 'Check-in reward', pts: 15, done: Boolean(data.rewardPoints?.todayCheckinClaimed) },
    { name: 'Trading minimal 0,01 lot', pts: 25, done: false },
  ]);
  const [lots, setLots] = useState(2);
  const [tierProgress, setTierProgress] = useState(6);
  const [poll, setPoll] = useState<'naik' | 'turun' | null>(null);
  const [aiAnswer, setAiAnswer] = useState<string | null>(null);
  const [chartResult, setChartResult] = useState<string | null>(null);
  const [skeleton, setSkeleton] = useState(false);

  const firstName = data.user.firstName || 'Juragan';
  const balance = Number(data.wallet?.availableBalance || 0);
  const lifetime = Number(data.wallet?.lifetimeCashback || 0);
  const points = data.rewardPoints?.balance ?? 0;
  const streak = data.rewardPoints?.streakDay ?? 0;

  const panel = (title: string, sim: boolean, body: React.ReactNode) => (
    <div style={glass} className="p-4 mt-3 jfx-beta-pop">
      <div className="flex items-center justify-between gap-2 mb-2">
        <h3 className="font-extrabold text-[15px]">{title}</h3>
        <span className="flex items-center gap-1.5">
          {sim && <SimBadge />}
          <button onClick={() => setOpen(null)} aria-label="Tutup" className="p-1 rounded-full bg-white/10">
            <X className="w-4 h-4" />
          </button>
        </span>
      </div>
      {body}
    </div>
  );

  const btn =
    'px-3 py-2 rounded-2xl bg-white text-[#1d2a8f] font-extrabold text-xs active:scale-95 transition-transform';
  const btnGhost =
    'px-3 py-2 rounded-2xl bg-white/12 border border-white/25 font-bold text-xs active:scale-95 transition-transform';
  const input =
    'w-full px-3 py-2 rounded-2xl bg-white/12 border border-white/25 text-sm outline-none placeholder:text-white/50';

  const renderPanel = () => {
    switch (open) {
      case 'alert':
        return panel('Smart Alert Harga XAU', false, (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Harga XAU live sekarang <b>{xau ? `$${price.toFixed(2)}` : 'memuat…'}</b>. Pasang level, bot akan memberi tahu saat tersentuh (notifikasi masih simulasi).</p>
            <div className="flex gap-2">
              <input className={input} inputMode="decimal" placeholder="Level harga, mis. 2655" value={alertLevel} onChange={(e) => setAlertLevel(e.target.value)} />
              <button className={btn} onClick={() => { const v = parseFloat(alertLevel); if (v > 0) { setAlerts((a) => [...a, v]); setAlertLevel(''); showToast(`Alert $${v.toFixed(2)} terpasang (simulasi)`); } }}>Pasang</button>
            </div>
            {alerts.map((a, i) => (
              <div key={i} className="flex justify-between bg-white/8 rounded-2xl px-3 py-2">
                <span>Alert ${a.toFixed(2)}</span>
                <span className="text-white/70">{Math.abs((a - price) * 10).toFixed(0)} pips lagi</span>
              </div>
            ))}
          </div>
        ));
      case 'journal':
        return panel('Jurnal Trading Otomatis', true, (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Winrate contoh {journal.filter((j) => j.pips > 0).length}/{journal.length} · Total {journal.reduce((s, j) => s + j.pips, 0)} pips</p>
            {journal.map((j, i) => (
              <div key={i} className="flex justify-between bg-white/8 rounded-2xl px-3 py-2">
                <span className="truncate">{j.note}</span>
                <b className={j.pips >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{j.pips > 0 ? '+' : ''}{j.pips} pips</b>
              </div>
            ))}
            <div className="flex gap-2">
              <input className={input} placeholder="Catatan trade + emosi…" value={journalNote} onChange={(e) => setJournalNote(e.target.value)} />
              <button className={btn} onClick={() => { if (journalNote.trim()) { setJournal((j) => [{ note: journalNote.trim(), pips: 0 }, ...j]); setJournalNote(''); showToast('Trade tercatat di jurnal (simulasi)'); } }}>Catat</button>
            </div>
          </div>
        ));
      case 'signalroom':
        return panel('Signal Room VIP', false, (
          <div className="space-y-2 text-sm">
            <p className="text-white/85">Pembentukan sinyal sedang <b>dijeda</b>. Hasil uji terakhir: <b>−56,5 pips dari 9 sinyal</b>. Sinyal tidak akan diaktifkan lagi sebelum terbukti positif di luar sampel setelah spread.</p>
            <button className={btn} onClick={() => onNavigate('signals')}>Lihat halaman Sinyal</button>
          </div>
        ));
      case 'risk':
        return panel('Kalkulator Risiko Pro', false, (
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
        return panel('Leaderboard Trader Mingguan', true, (
          <div className="space-y-2 text-sm">
            {[['🥇 Member A', '18,4 lot'], ['🥈 Member B', '12,1 lot'], ['🥉 Member C', '9,7 lot']].map(([n, v]) => (
              <div key={n} className="flex justify-between bg-white/8 rounded-2xl px-3 py-2"><span>{n}</span><b>{v}</b></div>
            ))}
            <p className="text-white/70 text-xs">Nama contoh. Leaderboard asli ada di menu Peringkat.</p>
            <button className={btnGhost} onClick={() => onNavigate('leaderboard')}>Leaderboard asli</button>
          </div>
        ));
      case 'missions':
        return panel('Misi Trading Harian', true, (
          <div className="space-y-2 text-sm">
            {missions.map((m, i) => (
              <div key={m.name} className="flex items-center justify-between bg-white/8 rounded-2xl px-3 py-2">
                <span>{m.name} · +{m.pts} poin</span>
                <button disabled={m.done} className={m.done ? btnGhost : btn}
                  onClick={() => { setMissions((ms) => ms.map((x, j) => (j === i ? { ...x, done: true } : x))); showToast(`+${m.pts} JFX Points (simulasi)`); }}>
                  {m.done ? 'Selesai' : 'Klaim'}
                </button>
              </div>
            ))}
            <button className={btnGhost} onClick={() => onNavigate('rewards')}>Pusat Reward asli</button>
          </div>
        ));
      case 'aichart':
        return panel('AI Analisis Chart', true, (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Contoh hasil analisis chart XAU:</p>
            <button className={btn} onClick={() => setChartResult('Trend naik (higher high). Support terdekat $2.638, resistance $2.662. Skenario: buy on pullback ke support dengan SL di bawah $2.632. Ini contoh simulasi, bukan rekomendasi trading.')}>Analisis contoh chart</button>
            {chartResult && <p className="bg-white/8 rounded-2xl px-3 py-2">{chartResult}</p>}
            <button className={btnGhost} onClick={() => onNavigate('ai_outlook')}>AI Outlook asli</button>
          </div>
        ));
      case 'calendar': {
        const events = (data.upcomingEvents || []).slice(0, 4);
        return panel('Kalender Ekonomi + Dampak XAU', events.length === 0, (
          <div className="space-y-2 text-sm">
            {events.length === 0 && <p className="text-white/80">Belum ada event mendatang di data live. Contoh: CPI AS berdampak tinggi ke XAU, pengingat bot 15 menit sebelum rilis.</p>}
            {events.map((e) => (
              <div key={e.id} className="bg-white/8 rounded-2xl px-3 py-2">
                <div className="flex justify-between gap-2"><b className="truncate">{e.title}</b><span>{e.currency}</span></div>
                <div className="text-white/70 text-xs">{new Date(e.eventTime).toLocaleString('id-ID')} · Dampak {e.impact}</div>
              </div>
            ))}
            <button className={btnGhost} onClick={() => onNavigate('calendar')}>Kalender lengkap</button>
          </div>
        ));
      }
      case 'rebate':
        return panel('Simulator Rebate Interaktif', false, (
          <div className="space-y-2 text-sm">
            <label className="block text-white/80">Volume: <b>{lots} lot/hari</b> (asumsi komisi $10/lot, 22 hari)</label>
            <input type="range" min={0.1} max={20} step={0.1} value={lots} onChange={(e) => setLots(parseFloat(e.target.value))} className="w-full accent-white" />
            {TIERS.map((t) => (
              <div key={t.name} className="flex justify-between bg-white/8 rounded-2xl px-3 py-2">
                <span>{t.name} {t.pct}% (cap {t.cap}%)</span>
                <b>${(lots * 10 * 22 * t.pct / 100).toFixed(0)}/bln</b>
              </div>
            ))}
            <p className="text-white/70 text-xs">Estimasi sesuai ladder rebate live. Hasil asli tergantung komisi partner terkonfirmasi.</p>
          </div>
        ));
      case 'tier':
        return panel('Tantangan Naik Tier', true, (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Progress contoh: {tierProgress}/10 lot menuju booster sementara.</p>
            <div className="h-3 rounded-full bg-white/15 overflow-hidden">
              <div className="h-full bg-gradient-to-r from-amber-300 to-pink-400 transition-all" style={{ width: `${Math.min(100, tierProgress * 10)}%` }} />
            </div>
            <button className={btn} onClick={() => { if (tierProgress >= 10) showToast('Booster sementara diklaim (simulasi)'); else setTierProgress((p) => p + 1); }}>
              {tierProgress >= 10 ? 'Klaim booster' : '+1 lot (simulasi)'}
            </button>
          </div>
        ));
      case 'personal':
        return panel('Beranda Personal', false, (
          <div className="space-y-2 text-sm">
            <p>Halo, <b>{firstName}</b> · Tier <b>{data.user.membershipTier}</b></p>
            <p className="text-white/85">Saldo dompet ${balance.toFixed(2)} · Cashback seumur hidup ${lifetime.toFixed(2)} · {points} JFX Points · Streak {streak} hari</p>
            <p className="bg-white/8 rounded-2xl px-3 py-2">Rekomendasi: {data.rewardPoints?.todayCheckinClaimed ? 'cek misi harian untuk poin tambahan.' : 'check-in hari ini belum diklaim, ambil poinnya di Pusat Reward.'}</p>
            <button className={btn} onClick={() => onNavigate('rewards')}>Ke Pusat Reward</button>
          </div>
        ));
      case 'terminal':
        return panel('Terminal XAU Live', false, (
          <div className="space-y-2 text-sm">
            <div className="flex justify-between"><span>XAU/USD live{xau ? ` · ${xau.source}` : ''}</span><b>{xau ? `$${price.toFixed(2)}` : 'Memuat…'}</b></div>
            <div className="flex justify-between text-white/75 text-xs">
              <span>Bid {xau?.bid ? `$${xau.bid.toFixed(2)}` : '—'}</span>
              <span>Ask {xau?.ask ? `$${xau.ask.toFixed(2)}` : '—'}</span>
              <span>{xau ? new Date(xau.timestamp).toLocaleTimeString('id-ID') + ' WIB' : ''}</span>
            </div>
            <p className="text-[10px] text-white/60">Bid/ask & candle: Binance PAXG/USD (referensi XAU). Posisi di bawah ini simulasi, bukan order asli.</p>
            {!position ? (
              <div className="flex gap-2">
                <button className={`${btn} flex-1 !bg-emerald-400 !text-emerald-950`} onClick={() => setPosition({ side: 'BUY', entry: price })}>BUY simulasi</button>
                <button className={`${btn} flex-1 !bg-rose-400 !text-rose-950`} onClick={() => setPosition({ side: 'SELL', entry: price })}>SELL simulasi</button>
              </div>
            ) : (
              <div className="flex items-center justify-between bg-white/8 rounded-2xl px-3 py-2">
                <span>{position.side} @ ${position.entry.toFixed(2)} · <b className={posPips >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{posPips >= 0 ? '+' : ''}{posPips.toFixed(1)} pips</b></span>
                <button className={btn} onClick={() => { showToast(`Posisi simulasi ditutup ${posPips >= 0 ? '+' : ''}${posPips.toFixed(1)} pips`); setPosition(null); }}>Tutup</button>
              </div>
            )}
          </div>
        ));
      case 'assistant':
        return panel('AI Assistant', true, (
          <div className="space-y-2 text-sm">
            <div className="flex flex-wrap gap-2">
              {[
                ['Rebate saya berapa?', `Tier kamu ${data.user.membershipTier}. Ladder: Bronze 40%, Silver 50%, Gold 60%, Platinum 65%, Diamond 70% dari komisi partner.`],
                ['Cara jadi VIP?', 'VIP didapat lewat registrasi dan verifikasi akun Exness di bawah jaringan IB Juragan FX, tanpa bayar.'],
                ['Sinyal aktif?', 'Sinyal sedang dijeda (−56,5 pips/9 sinyal) sampai ada logic yang terbukti positif di luar sampel setelah spread.'],
              ].map(([q, a]) => (
                <button key={q} className={btnGhost} onClick={() => setAiAnswer(a)}>{q}</button>
              ))}
            </div>
            {aiAnswer && <p className="bg-white/8 rounded-2xl px-3 py-2">{aiAnswer}</p>}
          </div>
        ));
      case 'notif':
        return panel('Notifikasi Pintar Bot', true, (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Contoh notifikasi bot Telegram:</p>
            {['🔔 XAU menyentuh level alert kamu', '💰 Cashback masuk ke dompet', '🔥 Misi harian hampir selesai', '📰 Berita berdampak tinggi 15 menit lagi'].map((n) => (
              <div key={n} className="bg-white/8 rounded-2xl px-3 py-2">{n}</div>
            ))}
            <button className={btn} onClick={() => showToast('Notifikasi contoh terkirim (simulasi)')}>Kirim contoh</button>
            <button className={`${btnGhost} ml-2`} onClick={() => onNavigate('notifications')}>Notifikasi asli</button>
          </div>
        ));
      case 'gamify':
        return panel('Gamifikasi Penuh', false, (
          <div className="space-y-2 text-sm">
            <p>{points} JFX Points · Streak {streak} hari · {data.rewardPoints?.unlockedBadgesCount ?? 0} lencana terbuka</p>
            <div className="flex gap-2">
              <button className={btn} onClick={() => onNavigate('rewards')}>Pusat Reward</button>
              <button className={btnGhost} onClick={() => onNavigate('badges')}>Lencana</button>
              <button className={btnGhost} onClick={() => onNavigate('leaderboard')}>Leaderboard</button>
            </div>
          </div>
        ));
      case 'walletx':
        return panel('Dompet Transparan', false, (
          <div className="space-y-2 text-sm">
            <p>Saldo tersedia <b>${balance.toFixed(2)}</b> · Pending ${Number(data.wallet?.pendingBalance || 0).toFixed(2)} · Total ditarik ${Number(data.wallet?.totalWithdrawn || 0).toFixed(2)}</p>
            <p className="text-white/75 text-xs">Setiap cashback tercatat per transaksi di ledger dompet asli.</p>
            <button className={btn} onClick={() => onNavigate('wallet')}>Buka Dompet asli</button>
          </div>
        ));
      case 'onboarding': {
        const verified = Boolean(data.user.ibVerified);
        const steps = [
          { name: 'Daftar akun Exness via link IB', done: verified || Boolean(data.user.brokerConnected) },
          { name: 'Verifikasi akun di bawah jaringan IB', done: verified },
          { name: 'VIP aktif', done: Boolean(data.user.hasActiveMembership) },
        ];
        return panel('Onboarding 3 Langkah', false, (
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
        return panel('Tema & Personalisasi', false, (
          <div className="space-y-2 text-sm">
            <p className="text-white/80">Ganti gradasi tampilan:</p>
            <div className="flex flex-wrap gap-2">
              {THEMES.map((t) => (
                <button key={t.id} className={theme.id === t.id ? btn : btnGhost} onClick={() => setTheme(t)}>{t.name}</button>
              ))}
            </div>
          </div>
        ));
      case 'community':
        return panel('Komunitas di App', true, (
          <div className="space-y-2 text-sm">
            <p className="text-white/85">Polling contoh: arah XAU hari ini?</p>
            <div className="flex gap-2">
              <button className={poll === 'naik' ? btn : btnGhost} onClick={() => { setPoll('naik'); showToast('Suara tercatat (simulasi)'); }}>📈 Naik {poll === 'naik' ? '· 59%' : ''}</button>
              <button className={poll === 'turun' ? btn : btnGhost} onClick={() => { setPoll('turun'); showToast('Suara tercatat (simulasi)'); }}>📉 Turun {poll === 'turun' ? '· 41%' : ''}</button>
            </div>
            <button className={btnGhost} onClick={() => onNavigate('community')}>Komunitas VIP asli</button>
          </div>
        ));
      case 'premium':
        return panel('Rasa Premium', true, (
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

        <div style={glass} className="mt-4 p-3.5">
          <div className="flex items-end justify-between gap-3">
            <div>
              <p className="text-[11px] font-bold text-white/70">XAU/USD · HARGA LIVE{xau ? ` · ${xau.source}` : ''}</p>
              <p className="text-2xl font-black tabular-nums">{xau ? `$${price.toFixed(2)}` : xauError ? 'Tidak tersedia' : 'Memuat…'}</p>
              {xau && (
                <p className="text-[10px] text-white/70">
                  {xau.changePct24h !== null && <span className={xau.changePct24h >= 0 ? 'text-emerald-300' : 'text-rose-300'}>{xau.changePct24h >= 0 ? '+' : ''}{xau.changePct24h.toFixed(2)}% 24j · </span>}
                  {new Date(xau.timestamp).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', second: '2-digit' })} WIB
                </p>
              )}
            </div>
            <svg viewBox="0 0 100 36" className="w-32 h-10" preserveAspectRatio="none" aria-hidden="true">
              <polyline points={spark} fill="none" stroke="#fbbf24" strokeWidth="2" strokeLinejoin="round" />
            </svg>
          </div>
          <div className="grid grid-cols-3 gap-2 mt-3 text-center">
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
          {([
            ['Kalender Ekonomi', 'calendar', '#f43f5e', <CalendarDays className="w-5 h-5" />],
            ['Kalkulator Trading', 'calculators', '#14b8a6', <Calculator className="w-5 h-5" />],
            ['Promosi & VIP Club', 'promotions', '#a855f7', <Zap className="w-5 h-5" />],
            ['VIP Club', 'vip', '#f59e0b', <Crown className="w-5 h-5" />],
            ['Pusat Reward', 'rewards', '#8b5cf6', <Gift className="w-5 h-5" />],
            ['Bantuan & Tiket', 'support', '#06b6d4', <HelpCircle className="w-5 h-5" />],
            ['Akun Trading', 'accounts', '#6366f1', <CreditCard className="w-5 h-5" />],
            ['Pusat Cashback', 'cashback', '#22c55e', <DollarSign className="w-5 h-5" />],
            ['Notifikasi', 'notifications', '#3b82f6', <Bell className="w-5 h-5" />],
            ['Market Scanner', 'scanner', '#8b5cf6', <Target className="w-5 h-5" />],
            ['AI Outlook & News', 'ai_outlook', '#ec4899', <Sun className="w-5 h-5" />],
            ['Komunitas VIP', 'community', '#14b8a6', <Users className="w-5 h-5" />],
            ['Lencana VIP', 'badges', '#f59e0b', <Award className="w-5 h-5" />],
            ['Aktivasi IB', 'onboarding', '#10b981', <ShieldCheck className="w-5 h-5" />],
            ['Buka Akun', 'brokers', '#ec4899', <PlusCircle className="w-5 h-5" />],
            ['Sinyal XAU', 'signals', '#f97316', <TrendingUp className="w-5 h-5" />],
            ['Jurnal Trading', 'journal', '#0ea5e9', <BookOpen className="w-5 h-5" />],
            ['Leaderboard', 'leaderboard', '#eab308', <Trophy className="w-5 h-5" />],
            ['Akademi', 'academy', '#a855f7', <GraduationCap className="w-5 h-5" />],
          ] as Array<[string, MiniAppView, string, React.ReactNode]>).map(([label, target, color, icon], i) => (
            <button
              key={label}
              onClick={() => onNavigate(target)}
              className="jfx-beta-menu flex flex-col items-center justify-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
              style={{ ...glass, animationDelay: `${i * 30}ms` }}
            >
              <span className="w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-lg" style={{ background: color }}>
                {icon}
              </span>
              <span className="text-[10px] font-bold leading-tight">{label}</span>
            </button>
          ))}
        </div>

        <p className="mt-4 mb-2 text-xs font-extrabold tracking-widest text-white/75">FITUR BARU + MODERN · 20 FITUR</p>
        <div className="grid grid-cols-4 gap-2">
          {FEATURES.map((f, i) => (
            <button
              key={f.id}
              onClick={() => setOpen(open === f.id ? null : f.id)}
              className="jfx-beta-menu flex flex-col items-center gap-1.5 rounded-3xl px-1 py-3 text-center active:scale-95 transition-transform"
              style={{ ...glass, animationDelay: `${i * 35}ms`, outline: open === f.id ? '2px solid rgba(255,255,255,0.8)' : 'none' }}
            >
              <span className="w-10 h-10 rounded-2xl flex items-center justify-center text-white shadow-lg" style={{ background: f.color }}>
                {f.icon}
              </span>
              <span className="text-[10px] font-bold leading-tight">{f.name}</span>
            </button>
          ))}
        </div>

        {renderPanel()}

        <p className="mt-3 text-[11px] text-white/65 flex items-center gap-1.5">
          <MessageCircle className="w-3.5 h-3.5" />
          Data saldo/poin asli dari akunmu; angka berlabel Simulasi bukan data asli.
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
