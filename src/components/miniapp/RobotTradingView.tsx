import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Bot,
  Clock,
  Lock,
  Play,
  Plus,
  ShieldAlert,
  Square,
  Trash2,
  Upload,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import { ROBOT_STRATEGIES, type RobotStrategyCode } from '../../lib/robotEngine.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';
import type { DashboardPayload, MiniAppView } from './types.ts';

/**
 * Robot Trading XAU (VIP Gold+) — tema hitam-oranye.
 * Posisi PAPER/latihan di harga XAUUSD asli; bukan order broker,
 * eksekusi asli butuh MT5 member. Strategi belum terbukti.
 */
export interface RobotTradingViewProps {
  data: DashboardPayload;
  onNavigate: (view: MiniAppView) => void;
}

interface RobotPositionDto {
  id: number;
  botId: number;
  side: string;
  lotSize: number;
  entryPrice: number;
  stopLossPrice: number;
  takeProfitPrice: number;
  exitPrice: number | null;
  status: string;
  closeReason: string | null;
  resultPips: number | null;
  floatingPips: number | null;
  openedAt: string;
  closedAt: string | null;
}

interface RobotBotDto {
  id: number;
  name: string;
  strategy: RobotStrategyCode;
  strategyName: string;
  symbol: string;
  timeframe: string;
  lotSize: number;
  riskPct: number;
  tpPips: number;
  slPips: number;
  activeStartWib: string;
  activeEndWib: string;
  isActive: boolean;
  status: string;
  customFileName: string | null;
  customFileSize: number | null;
  customStatus: string | null;
  lastEvaluatedAt: string | null;
  lastReason: string | null;
  openPosition: RobotPositionDto | null;
  stats: { totalTrades: number; wins: number; losses: number; winRatePct: number | null; totalPips: number };
}

interface RobotStatsDto {
  overall: { totalTrades: number; openTrades: number; wins: number; losses: number; winRatePct: number | null; totalPips: number };
  perBot: Array<{ botId: number; name: string; strategyName: string; isActive: boolean; totalTrades: number; winRatePct: number | null; totalPips: number }>;
  recentPositions: RobotPositionDto[];
  currentPrice: number | null;
}

type RobotTab = 'bots' | 'create' | 'stats' | 'guide';

const card = 'rounded-2xl border border-orange-500/30 bg-zinc-950 p-4 shadow-[0_0_24px_rgba(249,115,22,0.08)]';
const inputCls =
  'w-full rounded-xl border border-orange-500/25 bg-black px-3 py-2.5 text-sm text-zinc-100 outline-none focus:border-orange-400';
const labelCls = 'mb-1 block text-[11px] font-semibold uppercase tracking-wide text-orange-300/80';

function fmtPips(v: number | null | undefined): string {
  if (v === null || v === undefined) return '-';
  return `${v > 0 ? '+' : ''}${v.toFixed(1)} pips`;
}

function pipsColor(v: number | null | undefined): string {
  if (v === null || v === undefined || v === 0) return 'text-zinc-300';
  return v > 0 ? 'text-emerald-400' : 'text-red-400';
}

export function RobotTradingView({ data, onNavigate }: RobotTradingViewProps) {
  const [tab, setTab] = useState<RobotTab>('bots');
  const [bots, setBots] = useState<RobotBotDto[]>([]);
  const [stats, setStats] = useState<RobotStatsDto | null>(null);
  const [loading, setLoading] = useState(true);
  const [locked, setLocked] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busyId, setBusyId] = useState<number | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Form buat bot
  const [strategy, setStrategy] = useState<RobotStrategyCode>('breakout_momentum');
  const [name, setName] = useState('');
  const [timeframe, setTimeframe] = useState<'M5' | 'M15'>('M5');
  const [lotSize, setLotSize] = useState('0.01');
  const [riskPct, setRiskPct] = useState('1');
  const [tpPips, setTpPips] = useState('150');
  const [slPips, setSlPips] = useState('150');
  const [activeStart, setActiveStart] = useState('14:00');
  const [activeEnd, setActiveEnd] = useState('23:00');
  const [startOn, setStartOn] = useState(true);
  const [customFile, setCustomFile] = useState<File | null>(null);

  const gate = data.featureAccess?.gates?.robot_trading;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, st] = await Promise.all([
        apiRequest<{ bots: RobotBotDto[] }>('/api/member/robots'),
        apiRequest<RobotStatsDto>('/api/member/robots/stats'),
      ]);
      setBots(list.bots);
      setStats(st);
      setLocked(false);
    } catch (err) {
      if (err instanceof ApiError && err.status === 403) setLocked(true);
      else setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal memuat robot.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  const pickStrategy = (code: RobotStrategyCode) => {
    hapticTap();
    setStrategy(code);
    const meta = ROBOT_STRATEGIES.find((s) => s.code === code);
    if (meta) {
      setTpPips(String(meta.defaultTpPips));
      setSlPips(String(meta.defaultSlPips));
    }
  };

  const submitCreate = async () => {
    setSubmitting(true);
    setMsg(null);
    try {
      const payload = {
        name: name.trim() || ROBOT_STRATEGIES.find((s) => s.code === strategy)?.name || 'Bot XAU',
        timeframe,
        lotSize: Number(lotSize),
        riskPct: Number(riskPct),
        tpPips: Number(tpPips),
        slPips: Number(slPips),
        activeStartWib: activeStart,
        activeEndWib: activeEnd,
        isActive: startOn,
      };
      if (strategy === 'custom_premium') {
        if (!customFile) throw new Error('Pilih file .mq5/.mq4 dulu.');
        if (!/\.(mq5|mq4)$/i.test(customFile.name)) throw new Error('Hanya file .mq5 atau .mq4.');
        if (customFile.size > 2 * 1024 * 1024) throw new Error('File melebihi batas 2 MB.');
        const contentBase64 = await new Promise<string>((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result).split(',')[1] || '');
          reader.onerror = () => reject(new Error('File tidak terbaca.'));
          reader.readAsDataURL(customFile);
        });
        await apiRequest('/api/member/robots/custom-upload', {
          method: 'POST',
          body: JSON.stringify({ ...payload, fileName: customFile.name, contentBase64 }),
        });
        setMsg({ ok: true, text: 'File robot kustom diterima. Status: menunggu konversi, tidak dieksekusi otomatis.' });
      } else {
        await apiRequest('/api/member/robots', {
          method: 'POST',
          body: JSON.stringify({ ...payload, strategy }),
        });
        setMsg({ ok: true, text: startOn ? 'Bot dibuat dan berjalan (paper).' : 'Bot dibuat dalam keadaan berhenti.' });
      }
      hapticResult('success');
      setName('');
      setCustomFile(null);
      setTab('bots');
      await load();
    } catch (err) {
      hapticResult('error');
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal membuat bot.' });
    } finally {
      setSubmitting(false);
    }
  };

  const toggleBot = async (bot: RobotBotDto) => {
    setBusyId(bot.id);
    try {
      await apiRequest(`/api/member/robots/${bot.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !bot.isActive }),
      });
      hapticResult('success');
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal mengubah status bot.' });
    } finally {
      setBusyId(null);
    }
  };

  const deleteBot = async (bot: RobotBotDto) => {
    if (!window.confirm(`Hapus bot "${bot.name}" beserta riwayat posisi paper-nya?`)) return;
    setBusyId(bot.id);
    try {
      await apiRequest(`/api/member/robots/${bot.id}`, { method: 'DELETE' });
      hapticResult('success');
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal menghapus bot.' });
    } finally {
      setBusyId(null);
    }
  };

  if (locked || (gate && !gate.allowed)) {
    return (
      <div className="min-h-full bg-black px-4 py-6 text-zinc-100">
        <div className={`${card} text-center`}>
          <Lock className="mx-auto mb-3 h-10 w-10 text-orange-400" />
          <h2 className="text-lg font-bold">Robot Trading khusus VIP Gold+</h2>
          <p className="mt-2 text-sm text-zinc-400">
            Bot strategi XAUUSD paper di harga asli, termasuk upload robot kustom .mq5/.mq4,
            terbuka mulai tier Gold.
            {gate ? ` Tier kamu sekarang: ${gate.currentTier}.` : ''}
          </p>
          <button
            onClick={() => onNavigate('vip')}
            className="mt-4 w-full rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 py-3 text-sm font-bold text-black"
          >
            Lihat VIP &amp; Naik Tier
          </button>
        </div>
      </div>
    );
  }

  const tabs: Array<{ key: RobotTab; label: string; icon: React.ReactNode }> = [
    { key: 'bots', label: 'Bot Saya', icon: <Bot className="h-4 w-4" /> },
    { key: 'create', label: 'Buat Bot', icon: <Plus className="h-4 w-4" /> },
    { key: 'stats', label: 'Statistik', icon: <BarChart3 className="h-4 w-4" /> },
    { key: 'guide', label: 'Panduan', icon: <BookOpen className="h-4 w-4" /> },
  ];

  return (
    <div className="min-h-full bg-black px-4 py-5 text-zinc-100">
      <div className="mb-1 flex items-center gap-2">
        <Bot className="h-6 w-6 text-orange-400" />
        <h2 className="text-xl font-extrabold tracking-tight">
          Robot <span className="text-orange-400">Trading</span> XAU
        </h2>
        <span className="rounded-full border border-orange-500/40 bg-orange-500/10 px-2 py-0.5 text-[10px] font-bold text-orange-300">
          VIP GOLD+
        </span>
      </div>
      <p className="mb-4 flex items-start gap-1.5 text-xs leading-relaxed text-zinc-400">
        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0 text-amber-400" />
        Posisi robot adalah PAPER/latihan di harga XAUUSD asli, bukan order broker. Eksekusi asli
        butuh MT5 kamu sendiri. Strategi belum terbukti, tidak ada janji profit.
      </p>

      <div className="mb-4 grid grid-cols-4 gap-1 rounded-2xl border border-orange-500/25 bg-zinc-950 p-1">
        {tabs.map((t) => (
          <button
            key={t.key}
            onClick={() => { hapticTap(); setTab(t.key); }}
            className={`flex flex-col items-center gap-1 rounded-xl py-2 text-[11px] font-semibold ${
              tab === t.key ? 'bg-gradient-to-b from-orange-600 to-amber-500 text-black' : 'text-zinc-400'
            }`}
          >
            {t.icon}
            {t.label}
          </button>
        ))}
      </div>

      {msg && (
        <div className={`mb-4 rounded-xl border px-3 py-2.5 text-sm ${msg.ok ? 'border-emerald-500/40 bg-emerald-500/10 text-emerald-300' : 'border-red-500/40 bg-red-500/10 text-red-300'}`}>
          {msg.text}
        </div>
      )}

      {loading ? (
        <p className="py-10 text-center text-sm text-zinc-500">Memuat robot…</p>
      ) : tab === 'bots' ? (
        <div className="space-y-3">
          {bots.length === 0 ? (
            <div className={`${card} text-center`}>
              <Bot className="mx-auto mb-2 h-9 w-9 text-orange-400/70" />
              <p className="text-sm text-zinc-400">Belum ada bot. Buat bot pertamamu dari tab Buat Bot.</p>
              <button onClick={() => setTab('create')} className="mt-3 rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 px-5 py-2.5 text-sm font-bold text-black">
                Buat Bot
              </button>
            </div>
          ) : (
            bots.map((bot) => (
              <div key={bot.id} className={card}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-bold">{bot.name}</p>
                    <p className="text-xs text-orange-300">{bot.strategyName} · {bot.symbol} · {bot.timeframe}</p>
                  </div>
                  <span className={`rounded-full px-2 py-0.5 text-[10px] font-bold ${
                    bot.status === 'jalan'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : bot.status === 'menunggu_konversi'
                        ? 'bg-amber-500/15 text-amber-300'
                        : 'bg-zinc-800 text-zinc-400'
                  }`}>
                    {bot.status === 'jalan' ? '● JALAN' : bot.status === 'menunggu_konversi' ? 'MENUNGGU KONVERSI' : 'BERHENTI'}
                  </span>
                </div>
                <div className="mt-3 grid grid-cols-4 gap-2 text-center text-[11px]">
                  <div className="rounded-lg bg-black/60 py-2"><p className="text-zinc-500">Lot</p><p className="font-bold">{bot.lotSize}</p></div>
                  <div className="rounded-lg bg-black/60 py-2"><p className="text-zinc-500">Risiko</p><p className="font-bold">{bot.riskPct}%</p></div>
                  <div className="rounded-lg bg-black/60 py-2"><p className="text-zinc-500">TP/SL</p><p className="font-bold">{bot.tpPips}/{bot.slPips}</p></div>
                  <div className="rounded-lg bg-black/60 py-2"><p className="text-zinc-500">Total</p><p className={`font-bold ${pipsColor(bot.stats.totalPips)}`}>{fmtPips(bot.stats.totalPips)}</p></div>
                </div>
                <p className="mt-2 flex items-center gap-1 text-[11px] text-zinc-500">
                  <Clock className="h-3 w-3" /> Aktif {bot.activeStartWib}–{bot.activeEndWib} WIB · {bot.stats.totalTrades} trade paper
                  {bot.stats.winRatePct !== null ? ` · win ${bot.stats.winRatePct}%` : ''}
                </p>
                {bot.customFileName && (
                  <p className="mt-1 text-[11px] text-amber-300">
                    File: {bot.customFileName} — menunggu konversi, tidak dieksekusi otomatis.
                  </p>
                )}
                {bot.openPosition && (
                  <div className="mt-2 rounded-xl border border-orange-500/30 bg-orange-500/5 px-3 py-2 text-xs">
                    <span className={`font-bold ${bot.openPosition.side === 'BUY' ? 'text-emerald-400' : 'text-red-400'}`}>
                      {bot.openPosition.side}
                    </span>{' '}
                    paper @ {bot.openPosition.entryPrice.toFixed(2)} · TP {bot.openPosition.takeProfitPrice.toFixed(2)} · SL {bot.openPosition.stopLossPrice.toFixed(2)}
                    <span className={`float-right font-bold ${pipsColor(bot.openPosition.floatingPips)}`}>
                      {fmtPips(bot.openPosition.floatingPips)}
                    </span>
                  </div>
                )}
                {bot.lastReason && <p className="mt-2 text-[11px] leading-relaxed text-zinc-500">{bot.lastReason}</p>}
                <div className="mt-3 flex gap-2">
                  {bot.strategy !== 'custom_premium' && (
                    <button
                      disabled={busyId === bot.id}
                      onClick={() => void toggleBot(bot)}
                      className={`flex flex-1 items-center justify-center gap-1.5 rounded-xl py-2.5 text-sm font-bold disabled:opacity-50 ${
                        bot.isActive ? 'border border-orange-500/40 text-orange-300' : 'bg-gradient-to-r from-orange-600 to-amber-500 text-black'
                      }`}
                    >
                      {bot.isActive ? <><Square className="h-4 w-4" /> Stop</> : <><Play className="h-4 w-4" /> Jalankan</>}
                    </button>
                  )}
                  <button
                    disabled={busyId === bot.id}
                    onClick={() => void deleteBot(bot)}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-red-500/40 px-4 py-2.5 text-sm font-bold text-red-300 disabled:opacity-50"
                  >
                    <Trash2 className="h-4 w-4" /> Hapus
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      ) : tab === 'create' ? (
        <div className="space-y-3">
          <p className="text-sm font-bold text-orange-300">Pilih strategi</p>
          {ROBOT_STRATEGIES.map((s) => (
            <button
              key={s.code}
              onClick={() => pickStrategy(s.code)}
              className={`w-full rounded-2xl border p-4 text-left ${
                strategy === s.code ? 'border-orange-400 bg-orange-500/10' : 'border-orange-500/20 bg-zinc-950'
              }`}
            >
              <p className="flex items-center justify-between font-bold">
                {s.name}
                {strategy === s.code && <span className="text-[10px] font-bold text-orange-300">DIPILIH</span>}
              </p>
              <p className="mt-0.5 text-xs font-semibold text-orange-300/90">{s.tagline}</p>
              <p className="mt-1 text-xs leading-relaxed text-zinc-400">{s.description}</p>
            </button>
          ))}

          <div className={card}>
            <div className="space-y-3">
              <div>
                <label className={labelCls}>Nama bot</label>
                <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder="Mis. Breakout London" maxLength={60} />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className={labelCls}>Pair</label>
                  <input className={inputCls} value="XAU/USD" disabled />
                </div>
                <div>
                  <label className={labelCls}>Timeframe</label>
                  <select className={inputCls} value={timeframe} onChange={(e) => setTimeframe(e.target.value as 'M5' | 'M15')}>
                    <option value="M5">M5</option>
                    <option value="M15">M15</option>
                  </select>
                </div>
                <div>
                  <label className={labelCls}>Lot</label>
                  <input className={inputCls} type="number" step="0.01" min="0.01" max="5" value={lotSize} onChange={(e) => setLotSize(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls}>Risiko %</label>
                  <input className={inputCls} type="number" step="0.1" min="0.1" max="10" value={riskPct} onChange={(e) => setRiskPct(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls}>TP (pips)</label>
                  <input className={inputCls} type="number" min="10" max="3000" value={tpPips} onChange={(e) => setTpPips(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls}>SL (pips)</label>
                  <input className={inputCls} type="number" min="10" max="3000" value={slPips} onChange={(e) => setSlPips(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls}>Jam mulai (WIB)</label>
                  <input className={inputCls} type="time" value={activeStart} onChange={(e) => setActiveStart(e.target.value)} />
                </div>
                <div>
                  <label className={labelCls}>Jam selesai (WIB)</label>
                  <input className={inputCls} type="time" value={activeEnd} onChange={(e) => setActiveEnd(e.target.value)} />
                </div>
              </div>

              {strategy === 'custom_premium' && (
                <div>
                  <label className={labelCls}>File robot (.mq5/.mq4, maks 2 MB)</label>
                  <label className="flex cursor-pointer items-center gap-2 rounded-xl border border-dashed border-orange-500/40 bg-black px-3 py-3 text-sm text-zinc-300">
                    <Upload className="h-4 w-4 text-orange-400" />
                    {customFile ? customFile.name : 'Pilih file .mq5 / .mq4'}
                    <input
                      type="file"
                      accept=".mq5,.mq4"
                      className="hidden"
                      onChange={(e) => setCustomFile(e.target.files?.[0] ?? null)}
                    />
                  </label>
                  <p className="mt-1 text-[11px] text-amber-300">
                    File disimpan di server, status menunggu konversi, dan TIDAK dijalankan otomatis.
                  </p>
                </div>
              )}

              {strategy !== 'custom_premium' && (
                <button
                  onClick={() => setStartOn(!startOn)}
                  className="flex w-full items-center justify-between rounded-xl border border-orange-500/25 bg-black px-3 py-3 text-sm"
                >
                  <span>Jalankan langsung setelah dibuat</span>
                  <span className={`rounded-full px-3 py-1 text-xs font-bold ${startOn ? 'bg-emerald-500/20 text-emerald-300' : 'bg-zinc-800 text-zinc-400'}`}>
                    {startOn ? 'ON' : 'OFF'}
                  </span>
                </button>
              )}

              <button
                disabled={submitting}
                onClick={() => void submitCreate()}
                className="w-full rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 py-3.5 text-sm font-extrabold text-black disabled:opacity-50"
              >
                {submitting ? 'Menyimpan…' : strategy === 'custom_premium' ? 'Upload Robot Kustom' : 'Buat Bot'}
              </button>
              <p className="text-center text-[11px] text-zinc-500">
                10 pips = $1.00 pergerakan XAU. Lot &amp; risiko hanya catatan paper, tidak ada order ke broker.
              </p>
            </div>
          </div>
        </div>
      ) : tab === 'stats' ? (
        <div className="space-y-3">
          {!stats || stats.overall.totalTrades === 0 ? (
            <div className={`${card} text-center`}>
              <BarChart3 className="mx-auto mb-2 h-9 w-9 text-orange-400/70" />
              <p className="text-sm text-zinc-400">
                Belum ada posisi paper yang ditutup, jadi belum ada statistik. Jalankan bot dan tunggu
                posisi pertamanya selesai — angka di sini selalu dari hasil asli engine, bukan contoh.
              </p>
            </div>
          ) : (
            <>
              <div className="grid grid-cols-2 gap-3">
                <div className={card}><p className="text-[11px] uppercase text-zinc-500">Total pips</p><p className={`text-2xl font-extrabold ${pipsColor(stats.overall.totalPips)}`}>{fmtPips(stats.overall.totalPips)}</p></div>
                <div className={card}><p className="text-[11px] uppercase text-zinc-500">Win rate</p><p className="text-2xl font-extrabold text-orange-300">{stats.overall.winRatePct ?? '-'}%</p></div>
                <div className={card}><p className="text-[11px] uppercase text-zinc-500">Trade selesai</p><p className="text-2xl font-extrabold">{stats.overall.totalTrades}</p><p className="text-xs text-zinc-500">{stats.overall.wins} menang · {stats.overall.losses} kalah</p></div>
                <div className={card}><p className="text-[11px] uppercase text-zinc-500">Posisi terbuka</p><p className="text-2xl font-extrabold">{stats.overall.openTrades}</p>{stats.currentPrice ? <p className="text-xs text-zinc-500">XAU {stats.currentPrice.toFixed(2)}</p> : null}</div>
              </div>
              <div className={card}>
                <p className="mb-2 font-bold text-orange-300">Per bot</p>
                {stats.perBot.map((b) => (
                  <div key={b.botId} className="flex items-center justify-between border-b border-zinc-900 py-2 text-sm last:border-0">
                    <div><p className="font-semibold">{b.name}</p><p className="text-[11px] text-zinc-500">{b.strategyName} · {b.totalTrades} trade{b.winRatePct !== null ? ` · win ${b.winRatePct}%` : ''}</p></div>
                    <span className={`font-bold ${pipsColor(b.totalPips)}`}>{fmtPips(b.totalPips)}</span>
                  </div>
                ))}
              </div>
            </>
          )}
          {stats && stats.recentPositions.length > 0 && (
            <div className={card}>
              <p className="mb-2 font-bold text-orange-300">Riwayat posisi paper</p>
              {stats.recentPositions.slice(0, 20).map((p) => (
                <div key={p.id} className="flex items-center justify-between border-b border-zinc-900 py-2 text-xs last:border-0">
                  <div>
                    <span className={`font-bold ${p.side === 'BUY' ? 'text-emerald-400' : 'text-red-400'}`}>{p.side}</span>{' '}
                    {p.entryPrice.toFixed(2)}{p.exitPrice ? ` → ${p.exitPrice.toFixed(2)}` : ' (terbuka)'}
                    <p className="text-[10px] text-zinc-500">
                      {new Date(p.openedAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })}
                      {p.closeReason ? ` · ${p.closeReason === 'take_profit' ? 'TP' : p.closeReason === 'stop_loss' ? 'SL' : 'batas waktu'}` : ''}
                    </p>
                  </div>
                  <span className={`font-bold ${pipsColor(p.resultPips ?? p.floatingPips)}`}>{fmtPips(p.resultPips ?? p.floatingPips)}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className={card}>
            <p className="mb-2 font-bold text-orange-300">Cara kerja</p>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-zinc-300">
              <li>Pilih strategi di tab Buat Bot, atur lot, risiko, TP/SL pips, dan jam aktif (WIB).</li>
              <li>Engine server mengevaluasi candle XAUUSD asli (biquote MT5) tiap menit selama jam aktif bot.</li>
              <li>Saat setup terpenuhi, robot membuka satu posisi PAPER di harga asli saat itu. Maks satu posisi per bot.</li>
              <li>Posisi ditutup saat TP/SL tersentuh harga asli atau batas waktu strategi tercapai. Hasil pips dicatat apa adanya.</li>
              <li>Stop menghentikan entry baru; posisi terbuka tetap dikelola sampai selesai. Hapus menghapus bot + riwayatnya.</li>
            </ol>
          </div>
          <div className={card}>
            <p className="mb-2 flex items-center gap-2 font-bold text-orange-300"><ShieldAlert className="h-4 w-4" /> Risiko &amp; kejujuran</p>
            <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-zinc-300">
              <li>Ini paper/latihan: tidak ada order ke akun broker kamu. Eksekusi asli butuh MT5 dan EA di akunmu sendiri.</li>
              <li>Semua strategi belum terbukti menguntungkan; breakout adalah live-test yang riset out-of-sample-nya masih minus. Hasil paper bisa berbeda dari hasil asli (spread, slippage, eksekusi).</li>
              <li>Robot kustom .mq5/.mq4 hanya disimpan dan menunggu konversi — tidak dijalankan otomatis di server.</li>
              <li>Trading XAU berisiko tinggi. Jangan pakai lot/risiko yang tidak sanggup kamu tanggung.</li>
            </ul>
          </div>
        </div>
      )}
    </div>
  );
}
