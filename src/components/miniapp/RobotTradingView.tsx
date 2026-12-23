import React, { useCallback, useEffect, useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  BookOpen,
  Bot,
  Clock,
  Link2,
  Lock,
  OctagonAlert,
  Play,
  PlugZap,
  Plus,
  ShieldAlert,
  Square,
  Trash2,
  Unplug,
  Upload,
} from 'lucide-react';
import { apiRequest, ApiError } from '../../lib/api.ts';
import { ROBOT_STRATEGIES, type RobotStrategyCode } from '../../lib/robotEngine.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';
import type { DashboardPayload, MiniAppView } from './types.ts';

/**
 * Robot Trading XAU (VIP Gold+) — tema hitam-oranye.
 * Mode Paper (latihan), Demo, Live (order asli akun MT5 Exness via
 * EA Bridge di MT5 member, MetaApi fallback). Strategi belum terbukti,
 * tidak ada janji profit.
 */
export interface RobotTradingViewProps {
  data: DashboardPayload;
  onNavigate: (view: MiniAppView) => void;
  initialTab?: 'bots' | 'create' | 'stats' | 'guide' | 'accounts';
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
  executionMode?: string;
  brokerSymbol?: string | null;
  brokerTicket?: string | null;
  profitUsd?: number | null;
}

interface Mt5AccountDto {
  id: number;
  mode: 'demo' | 'live';
  server: string;
  loginMasked: string;
  status: string;
  statusLabel: string;
  xauSymbol: string | null;
  balance: number | null;
  equity: number | null;
  currency: string | null;
  investorMode: boolean | null;
  lastError: string | null;
}

interface EaAccountDto {
  id: number;
  mode: 'demo' | 'live';
  server: string;
  loginMasked: string;
  online: boolean;
  revoked: boolean;
  balance: number | null;
  equity: number | null;
  currency: string | null;
  xauSymbol: string | null;
  algoTrading: boolean | null;
  lastHeartbeatAt: string | null;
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
  executionMode?: string;
  mt5AccountId?: number | null;
  eaAccountId?: number | null;
  maxDailyLossUsd?: number;
  openPosition: RobotPositionDto | null;
  stats: { totalTrades: number; wins: number; losses: number; winRatePct: number | null; totalPips: number };
}

interface RobotStatsDto {
  overall: { totalTrades: number; openTrades: number; wins: number; losses: number; winRatePct: number | null; totalPips: number };
  perBot: Array<{ botId: number; name: string; strategyName: string; isActive: boolean; totalTrades: number; winRatePct: number | null; totalPips: number }>;
  recentPositions: RobotPositionDto[];
  currentPrice: number | null;
}

type RobotTab = 'bots' | 'create' | 'stats' | 'guide' | 'accounts';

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

export function RobotTradingView({ data, onNavigate, initialTab }: RobotTradingViewProps) {
  const [tab, setTab] = useState<RobotTab>(initialTab ?? 'bots');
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
  const [executionMode, setExecutionMode] = useState<'paper' | 'demo' | 'live'>('paper');
  const [mt5AccountId, setMt5AccountId] = useState<number | null>(null);
  const [eaAccountId, setEaAccountId] = useState<number | null>(null);
  const [maxDailyLoss, setMaxDailyLoss] = useState('50');
  const [liveAgree, setLiveAgree] = useState(false);
  const [liveType, setLiveType] = useState('');

  // Akun Exness MT5
  const [mt5Accounts, setMt5Accounts] = useState<Mt5AccountDto[]>([]);
  const [metaApiConfigured, setMetaApiConfigured] = useState(false);
  const [mt5Mode, setMt5Mode] = useState<'demo' | 'live'>('demo');
  const [mt5Server, setMt5Server] = useState('');
  const [mt5Login, setMt5Login] = useState('');
  const [mt5Password, setMt5Password] = useState('');
  const [mt5Agree, setMt5Agree] = useState(false);
  const [mt5Busy, setMt5Busy] = useState<number | 'create' | null>(null);
  const [eaAccounts, setEaAccounts] = useState<EaAccountDto[]>([]);
  const [pairingCode, setPairingCode] = useState<string | null>(null);
  const [pairingBusy, setPairingBusy] = useState(false);
  const [copied, setCopied] = useState<string | null>(null);

  const gate = data.featureAccess?.gates?.robot_trading;

  const load = useCallback(async () => {
    setLoading(true);
    try {
      const [list, st, mt5, ea] = await Promise.all([
        apiRequest<{ bots: RobotBotDto[] }>('/api/member/robots'),
        apiRequest<RobotStatsDto>('/api/member/robots/stats'),
        apiRequest<{ accounts: Mt5AccountDto[]; metaApiConfigured: boolean }>('/api/member/mt5-accounts'),
        apiRequest<{ accounts: EaAccountDto[] }>('/api/member/ea-accounts'),
      ]);
      setBots(list.bots);
      setStats(st);
      setMt5Accounts(mt5.accounts);
      setEaAccounts(ea.accounts);
      setMetaApiConfigured(mt5.metaApiConfigured);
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
        executionMode,
        mt5AccountId: executionMode === 'paper' || eaAccountId ? null : mt5AccountId,
        eaAccountId: executionMode === 'paper' ? null : eaAccountId,
        maxDailyLossUsd: Number(maxDailyLoss),
        liveRiskConfirmed: executionMode === 'live' ? liveAgree && liveType.trim() === 'LIVE' : undefined,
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
        setMsg({ ok: true, text: startOn ? `Bot dibuat dan berjalan mode ${executionMode}.` : 'Bot dibuat dalam keadaan berhenti.' });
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
    let liveRiskConfirmed: boolean | undefined;
    if (!bot.isActive && bot.executionMode === 'live') {
      const typed = window.prompt(
        'Bot ini mode LIVE (uang asli). Ketik LIVE untuk mengaktifkan:'
      );
      if (typed?.trim() !== 'LIVE') return;
      liveRiskConfirmed = true;
    }
    setBusyId(bot.id);
    try {
      await apiRequest(`/api/member/robots/${bot.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !bot.isActive, liveRiskConfirmed }),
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

  const submitMt5Account = async () => {
    setMt5Busy('create');
    setMsg(null);
    try {
      if (!mt5Agree) throw new Error('Centang persetujuan risiko dulu.');
      const res = await apiRequest<{ account: Mt5AccountDto }>('/api/member/mt5-accounts', {
        method: 'POST',
        body: JSON.stringify({
          mode: mt5Mode,
          server: mt5Server.trim(),
          login: mt5Login.trim(),
          password: mt5Password,
          riskAgreed: true,
        }),
      });
      setMt5Password('');
      hapticResult('success');
      setMsg({
        ok: true,
        text: metaApiConfigured
          ? 'Akun tersimpan terenkripsi. Tekan Tes Koneksi untuk menghubungkan ke Exness.'
          : 'Akun tersimpan terenkripsi. Status: menunggu aktivasi MetaApi admin, tes koneksi menyusul setelah token dipasang.',
      });
      await load();
      void res;
    } catch (err) {
      hapticResult('error');
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal menyimpan akun MT5.' });
    } finally {
      setMt5Busy(null);
    }
  };

  const testMt5 = async (account: Mt5AccountDto) => {
    setMt5Busy(account.id);
    setMsg(null);
    try {
      const res = await apiRequest<{ connected: boolean; message: string }>(
        `/api/member/mt5-accounts/${account.id}/test`,
        { method: 'POST' }
      );
      setMsg({ ok: res.connected, text: res.message });
      if (res.connected) hapticResult('success');
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Tes koneksi gagal.' });
    } finally {
      setMt5Busy(null);
    }
  };

  const deleteMt5 = async (account: Mt5AccountDto) => {
    if (!window.confirm(`Putuskan akun ${account.mode} ${account.loginMasked} (${account.server})? Bot yang memakainya dimatikan dan kembali paper.`)) return;
    setMt5Busy(account.id);
    try {
      await apiRequest(`/api/member/mt5-accounts/${account.id}`, { method: 'DELETE' });
      hapticResult('success');
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal memutuskan akun.' });
    } finally {
      setMt5Busy(null);
    }
  };

  const copyText = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(id);
      hapticResult('success');
      setTimeout(() => setCopied(null), 2000);
    } catch {
      setMsg({ ok: false, text: 'Gagal menyalin. Salin manual teksnya.' });
    }
  };

  const createPairing = async () => {
    setPairingBusy(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ code: string; ttlMinutes: number }>(
        '/api/member/ea-accounts/pairing-code',
        { method: 'POST' }
      );
      setPairingCode(res.code);
      hapticResult('success');
      setMsg({
        ok: true,
        text: `Kode pairing dibuat, berlaku ${res.ttlMinutes} menit dan hanya bisa dipakai sekali. Isi kode ini di input EA JuraganFX_Bridge di MT5 kamu.`,
      });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal membuat kode pairing.' });
    } finally {
      setPairingBusy(false);
    }
  };

  const revokeEa = async (account: EaAccountDto) => {
    if (!window.confirm(`Cabut token EA akun ${account.mode} ${account.loginMasked} (${account.server})? Bot yang memakainya dimatikan dan EA langsung tidak bisa terhubung.`)) return;
    setMt5Busy(account.id);
    try {
      await apiRequest(`/api/member/ea-accounts/${account.id}`, { method: 'DELETE' });
      hapticResult('success');
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal mencabut token EA.' });
    } finally {
      setMt5Busy(null);
    }
  };

  const downloadEa = async () => {
    try {
      const text = await apiRequest<string>('/api/member/ea-accounts/download');
      const blob = new Blob([text], { type: 'text/plain;charset=utf-8' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'JuraganFX_Bridge.mq5';
      a.click();
      URL.revokeObjectURL(url);
      setMsg({ ok: true, text: 'File JuraganFX_Bridge.mq5 diunduh. Salin ke folder MQL5/Experts di MT5 kamu.' });
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Gagal mengunduh EA.' });
    }
  };

  const emergencyStop = async () => {
    const close = window.confirm(
      'STOP DARURAT: matikan SEMUA bot sekarang?\n\nOK = matikan + tutup posisi robot.\nBatal = tidak jadi.'
    );
    if (!close) return;
    try {
      const res = await apiRequest<{ closedPositions: number; closeErrors: number }>(
        '/api/member/robots/emergency-stop',
        { method: 'POST', body: JSON.stringify({ closePositions: true }) }
      );
      hapticResult('success');
      setMsg({
        ok: res.closeErrors === 0,
        text: `Semua bot dimatikan. Posisi robot ditutup: ${res.closedPositions}${res.closeErrors ? `, gagal tutup: ${res.closeErrors} (cek MT5 kamu)` : ''}.`,
      });
      await load();
    } catch (err) {
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Stop darurat gagal.' });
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
    { key: 'accounts', label: 'Akun Exness', icon: <Link2 className="h-4 w-4" /> },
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
        Mode Paper = latihan harga asli. Mode Demo/Live = order asli ke akun MT5 Exness kamu via
        EA Bridge di MT5 kamu sendiri (tanpa MetaApi, password MT5 tidak pernah diminta).
        Strategi belum terbukti, tidak ada janji profit. Mode Live memakai uang asli.
      </p>

      <div className="mb-4 grid grid-cols-5 gap-1 rounded-2xl border border-orange-500/25 bg-zinc-950 p-1">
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
          {bots.length > 0 && (
            <button
              onClick={() => void emergencyStop()}
              className="flex w-full items-center justify-center gap-2 rounded-2xl border border-red-500/60 bg-red-500/10 py-3 text-sm font-extrabold text-red-300 shadow-[0_0_24px_rgba(239,68,68,0.25)] transition active:scale-[0.99]"
            >
              <OctagonAlert className="h-5 w-5" /> STOP DARURAT — Matikan Semua Bot
            </button>
          )}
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
                    <span className={`mt-1 inline-block rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                      bot.executionMode === 'live'
                        ? 'bg-red-500/20 text-red-300'
                        : bot.executionMode === 'demo'
                          ? 'bg-sky-500/20 text-sky-300'
                          : 'bg-zinc-800 text-zinc-300'
                    }`}>
                      MODE {(bot.executionMode || 'paper').toUpperCase()}
                      {bot.executionMode !== 'paper' && bot.maxDailyLossUsd ? ` · maks rugi $${bot.maxDailyLossUsd}/hari` : ''}
                    </span>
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
                  <Clock className="h-3 w-3" /> Aktif {bot.activeStartWib}–{bot.activeEndWib} WIB · {bot.stats.totalTrades} trade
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
                    {(bot.openPosition.executionMode || 'paper')} @ {bot.openPosition.entryPrice.toFixed(2)} · TP {bot.openPosition.takeProfitPrice.toFixed(2)} · SL {bot.openPosition.stopLossPrice.toFixed(2)}
                    {bot.openPosition.brokerTicket ? ` · ticket ${bot.openPosition.brokerTicket}` : ''}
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
                <div className="space-y-3 rounded-2xl border border-orange-500/25 bg-black/60 p-3">
                  <div>
                    <label className={labelCls}>Mode eksekusi</label>
                    <div className="grid grid-cols-3 gap-2">
                      {(['paper', 'demo', 'live'] as const).map((m) => (
                        <button
                          key={m}
                          onClick={() => { hapticTap(); setExecutionMode(m); setMt5AccountId(null); }}
                          className={`rounded-xl py-2.5 text-sm font-extrabold transition active:scale-95 ${
                            executionMode === m
                              ? m === 'live'
                                ? 'bg-gradient-to-r from-red-600 to-orange-500 text-white shadow-[0_0_18px_rgba(239,68,68,0.45)]'
                                : 'bg-gradient-to-r from-orange-600 to-amber-500 text-black shadow-[0_0_18px_rgba(249,115,22,0.4)]'
                              : 'border border-zinc-700 text-zinc-400'
                          }`}
                        >
                          {m === 'paper' ? 'Paper' : m === 'demo' ? 'Demo' : 'LIVE'}
                        </button>
                      ))}
                    </div>
                    <p className="mt-1.5 text-[11px] leading-relaxed text-zinc-500">
                      {executionMode === 'paper'
                        ? 'Latihan di harga asli, tanpa order ke broker.'
                        : executionMode === 'demo'
                          ? 'Order asli ke akun demo MT5 Exness kamu via EA Bridge di MT5 kamu.'
                          : 'Order asli ke akun LIVE Exness — uang asli, risiko rugi nyata.'}
                    </p>
                  </div>
                  {executionMode !== 'paper' && (
                    <>
                      <div>
                        <label className={labelCls}>Akun EA Bridge {executionMode} (utama, tanpa MetaApi)</label>
                        <select
                          className={inputCls}
                          value={eaAccountId ?? ''}
                          onChange={(e) => { setEaAccountId(e.target.value ? Number(e.target.value) : null); if (e.target.value) setMt5AccountId(null); }}
                        >
                          <option value="">— pilih EA online —</option>
                          {eaAccounts
                            .filter((a) => a.mode === executionMode && !a.revoked)
                            .map((a) => (
                              <option key={a.id} value={a.id} disabled={!a.online}>
                                EA {a.loginMasked} · {a.server} · {a.online ? 'Online' : 'Offline'}
                                {a.balance !== null ? ` · $${a.balance}` : ''}
                              </option>
                            ))}
                        </select>
                        {eaAccounts.filter((a) => a.mode === executionMode && a.online).length === 0 && (
                          <button
                            onClick={() => setTab('accounts')}
                            className="mt-2 w-full rounded-xl border border-orange-500/50 py-2.5 text-sm font-bold text-orange-300"
                          >
                            Pasang EA Bridge dulu di tab Akun Exness
                          </button>
                        )}
                      </div>
                      {metaApiConfigured && (
                        <div>
                          <label className={labelCls}>Atau akun MetaApi {executionMode}</label>
                          <select
                            className={inputCls}
                            value={mt5AccountId ?? ''}
                            onChange={(e) => { setMt5AccountId(e.target.value ? Number(e.target.value) : null); if (e.target.value) setEaAccountId(null); }}
                          >
                            <option value="">— pilih akun MetaApi terhubung —</option>
                            {mt5Accounts
                              .filter((a) => a.mode === executionMode)
                              .map((a) => (
                                <option key={a.id} value={a.id} disabled={a.status !== 'terhubung'}>
                                  {a.loginMasked} · {a.server} · {a.statusLabel}
                                </option>
                              ))}
                          </select>
                        </div>
                      )}
                      <div>
                        <label className={labelCls}>Maks rugi per hari (USD)</label>
                        <input className={inputCls} type="number" min="1" max="100000" value={maxDailyLoss} onChange={(e) => setMaxDailyLoss(e.target.value)} />
                        <p className="mt-1 text-[11px] text-zinc-500">Bot mati otomatis bila rugi hari ini mencapai batas ini. Lot demo/live maks 1.</p>
                      </div>
                    </>
                  )}
                  {executionMode === 'live' && (
                    <div className="space-y-2 rounded-xl border border-red-500/50 bg-red-500/10 p-3">
                      <button
                        onClick={() => setLiveAgree(!liveAgree)}
                        className="flex w-full items-start gap-2 text-left text-xs leading-relaxed text-red-200"
                      >
                        <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${liveAgree ? 'border-red-400 bg-red-500 text-white' : 'border-zinc-600'}`}>
                          {liveAgree ? '✓' : ''}
                        </span>
                        Saya paham bot LIVE membuka order uang asli di akun Exness saya, strategi belum terbukti, dan saya bisa rugi.
                      </button>
                      <input
                        className={inputCls}
                        value={liveType}
                        onChange={(e) => setLiveType(e.target.value)}
                        placeholder='Ketik LIVE untuk konfirmasi'
                        autoCapitalize="characters"
                      />
                    </div>
                  )}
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
                10 pips = $1.00 pergerakan XAU. Mode demo/live mengirim order asli via EA Bridge di MT5 kamu.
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
      ) : tab === 'accounts' ? (
        <div className="space-y-3">
          <div className="rounded-2xl border border-emerald-500/40 bg-emerald-500/5 p-4">
            <p className="font-extrabold text-emerald-300">EA Bridge MT5 (tanpa MetaApi) — jalur utama</p>
            <p className="mt-1 text-xs leading-relaxed text-zinc-300">
              Pasang EA <b>JuraganFX_Bridge</b> di MT5 Exness kamu sendiri (demo atau live).
              EA menerima perintah bot dari server Juragan FX dan membuka order langsung di akunmu.
              <b className="text-emerald-300"> Password MT5 tidak pernah diminta dan tidak pernah disimpan di server.</b>
            </p>
            <ol className="mt-3 list-decimal space-y-1.5 pl-5 text-xs leading-relaxed text-zinc-300">
              <li>Unduh file EA di bawah, salin ke folder <b>MQL5/Experts</b> di MT5, compile di MetaEditor (F7) bila perlu.</li>
              <li>Di MT5: <b>Tools &gt; Options &gt; Expert Advisors</b>, centang <b>Allow WebRequest for listed URL</b>, tambahkan <b>https://app.spudgo.fun</b>.</li>
              <li>Nyalakan tombol <b>Algo Trading</b> di MT5.</li>
              <li>Tekan <b>Buat Kode Pairing</b> di bawah, lalu pasang EA di chart <b>XAUUSD</b> Exness (demo dulu) dan isi kode pairing di input EA.</li>
              <li>Status akun di bawah harus berubah jadi <b>Online</b>. Setelah itu buat bot mode Demo dan pilih akun EA ini.</li>
            </ol>
            <p className="mt-2 text-[11px] leading-relaxed text-amber-300">
              MT5 harus tetap menyala agar EA online. Uji di akun demo dulu; mode live memakai uang asli dan risiko sendiri.
            </p>
            <div className="mt-3 grid grid-cols-2 gap-2">
              <button
                onClick={() => void downloadEa()}
                className="rounded-xl bg-gradient-to-r from-emerald-600 to-teal-500 py-3 text-sm font-extrabold text-white transition active:scale-[0.99]"
              >
                Unduh EA (.mq5)
              </button>
              <button
                disabled={pairingBusy}
                onClick={() => void createPairing()}
                className="rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 py-3 text-sm font-extrabold text-black transition active:scale-[0.99] disabled:opacity-50"
              >
                {pairingBusy ? 'Membuat…' : 'Buat Kode Pairing'}
              </button>
            </div>
            {pairingCode && (
              <div className="mt-3 rounded-xl border border-orange-500/50 bg-black px-3 py-3 text-center">
                <p className="text-[11px] uppercase tracking-wide text-zinc-500">Kode pairing (sekali pakai, 15 menit)</p>
                <p className="mt-1 font-mono text-2xl font-extrabold tracking-widest text-orange-300">{pairingCode}</p>
                <button
                  onClick={() => void copyText('pairing', pairingCode)}
                  className="mt-2 rounded-lg border border-orange-500/50 px-4 py-1.5 text-xs font-bold text-orange-300"
                >
                  {copied === 'pairing' ? 'Tersalin ✓' : 'Salin Kode'}
                </button>
              </div>
            )}
          </div>

          {eaAccounts.filter((a) => !a.revoked).length === 0 ? (
            <div className={`${card} text-center`}>
              <PlugZap className="mx-auto mb-2 h-9 w-9 text-emerald-400/70" />
              <p className="text-sm text-zinc-400">Belum ada EA terhubung. Ikuti langkah EA Bridge di atas, mulai dari akun demo.</p>
              <button onClick={() => void load()} className="mt-3 rounded-xl border border-emerald-500/50 px-4 py-2 text-sm font-bold text-emerald-300">
                Cek Lagi Status EA
              </button>
            </div>
          ) : (
            eaAccounts.filter((a) => !a.revoked).map((a) => (
              <div key={a.id} className={card}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-bold">
                      EA {a.loginMasked}{' '}
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${a.mode === 'live' ? 'bg-red-500/20 text-red-300' : 'bg-sky-500/20 text-sky-300'}`}>
                        {a.mode.toUpperCase()}
                      </span>
                    </p>
                    <p className="text-xs text-zinc-500">{a.server}{a.xauSymbol ? ` · ${a.xauSymbol}` : ''}</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${a.online ? 'bg-emerald-500/15 text-emerald-300' : 'bg-zinc-800 text-zinc-400'}`}>
                    {a.online ? '● ONLINE' : 'OFFLINE'}
                  </span>
                </div>
                {(a.balance !== null || a.equity !== null) && (
                  <div className="mt-3 grid grid-cols-2 gap-2 text-center text-[11px]">
                    <div className="rounded-lg bg-black/60 py-2"><p className="text-zinc-500">Balance</p><p className="font-bold">{a.balance !== null ? `$${a.balance.toFixed(2)}` : '-'}</p></div>
                    <div className="rounded-lg bg-black/60 py-2"><p className="text-zinc-500">Equity</p><p className="font-bold">{a.equity !== null ? `$${a.equity.toFixed(2)}` : '-'}</p></div>
                  </div>
                )}
                {a.algoTrading === false && (
                  <p className="mt-2 text-[11px] text-amber-300">Algo Trading di MT5 mati — nyalakan tombol Algo Trading agar EA bisa order.</p>
                )}
                {a.lastHeartbeatAt && (
                  <p className="mt-2 text-[11px] text-zinc-500">
                    Heartbeat terakhir: {new Date(a.lastHeartbeatAt).toLocaleString('id-ID', { timeZone: 'Asia/Jakarta' })} WIB
                  </p>
                )}
                <div className="mt-3 flex gap-2">
                  <button
                    onClick={() => void load()}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl border border-emerald-500/50 py-2.5 text-sm font-bold text-emerald-300"
                  >
                    <PlugZap className="h-4 w-4" /> Cek Status
                  </button>
                  <button
                    disabled={mt5Busy === a.id}
                    onClick={() => void revokeEa(a)}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-red-500/40 px-4 py-2.5 text-sm font-bold text-red-300 disabled:opacity-50"
                  >
                    <Unplug className="h-4 w-4" /> Cabut Token
                  </button>
                </div>
              </div>
            ))
          )}

          {!metaApiConfigured ? (
            <div className="rounded-2xl border border-zinc-700 bg-zinc-950 p-4 text-sm leading-relaxed text-zinc-400">
              <p className="font-extrabold text-zinc-300">MetaApi (opsional, belum aktif)</p>
              <p className="mt-1 text-xs">
                Kamu tidak perlu MetaApi: pakai EA Bridge di atas. Form login MetaApi di bawah hanya
                alternatif bila admin mengaktifkannya nanti.
              </p>
            </div>
          ) : null}
          <div className={card}>
            <p className="mb-1 font-bold text-orange-300">Hubungkan Akun MT5 via MetaApi (opsional)</p>
            <p className="mb-3 text-[11px] leading-relaxed text-zinc-500">
              Pakai nomor akun, server, dan <b className="text-zinc-300">password trading MT5</b> —
              bukan password investor (read-only, tidak bisa order) dan bukan password web Exness.
              Password tersimpan terenkripsi, tidak pernah ditampilkan lagi. Jangan kirim password
              lewat chat.
            </p>
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-2">
                {(['demo', 'live'] as const).map((m) => (
                  <button
                    key={m}
                    onClick={() => { hapticTap(); setMt5Mode(m); }}
                    className={`rounded-xl py-2.5 text-sm font-extrabold transition active:scale-95 ${
                      mt5Mode === m
                        ? m === 'live'
                          ? 'bg-gradient-to-r from-red-600 to-orange-500 text-white'
                          : 'bg-gradient-to-r from-orange-600 to-amber-500 text-black'
                        : 'border border-zinc-700 text-zinc-400'
                    }`}
                  >
                    {m === 'demo' ? 'Demo' : 'LIVE'}
                  </button>
                ))}
              </div>
              <div>
                <label className={labelCls}>Server MT5</label>
                <input
                  className={inputCls}
                  value={mt5Server}
                  onChange={(e) => setMt5Server(e.target.value)}
                  placeholder={mt5Mode === 'demo' ? 'Exness-MT5Trial9' : 'Exness-MT5Real8'}
                  autoCapitalize="none"
                  maxLength={80}
                />
              </div>
              <div>
                <label className={labelCls}>Nomor akun MT5</label>
                <input
                  className={inputCls}
                  inputMode="numeric"
                  value={mt5Login}
                  onChange={(e) => setMt5Login(e.target.value.replace(/[^\d]/g, ''))}
                  placeholder="Contoh 123456789"
                  maxLength={20}
                />
              </div>
              <div>
                <label className={labelCls}>Password trading MT5</label>
                <input
                  className={inputCls}
                  type="password"
                  value={mt5Password}
                  onChange={(e) => setMt5Password(e.target.value)}
                  placeholder="Password trading (bukan investor)"
                  autoComplete="off"
                  maxLength={128}
                />
              </div>
              <button
                onClick={() => setMt5Agree(!mt5Agree)}
                className="flex w-full items-start gap-2 rounded-xl border border-orange-500/25 bg-black px-3 py-3 text-left text-xs leading-relaxed text-zinc-300"
              >
                <span className={`mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-md border ${mt5Agree ? 'border-orange-400 bg-orange-500 text-black' : 'border-zinc-600'}`}>
                  {mt5Agree ? '✓' : ''}
                </span>
                Saya mengizinkan Juragan FX menghubungkan akun ini via MetaApi (alternatif EA Bridge)
                dan paham risikonya, terutama mode Live memakai uang asli.
              </button>
              <button
                disabled={mt5Busy === 'create' || !mt5Server.trim() || !mt5Login.trim() || !mt5Password || !mt5Agree}
                onClick={() => void submitMt5Account()}
                className="flex w-full items-center justify-center gap-2 rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 py-3.5 text-sm font-extrabold text-black shadow-[0_0_24px_rgba(249,115,22,0.35)] transition active:scale-[0.99] disabled:opacity-40"
              >
                <Link2 className="h-4 w-4" />
                {mt5Busy === 'create' ? 'Menyimpan terenkripsi…' : 'Hubungkan Akun'}
              </button>
            </div>
          </div>

          {mt5Accounts.length === 0 ? (
            <div className={`${card} text-center`}>
              <PlugZap className="mx-auto mb-2 h-9 w-9 text-orange-400/70" />
              <p className="text-sm text-zinc-400">Belum ada akun Exness terhubung.</p>
            </div>
          ) : (
            mt5Accounts.map((a) => (
              <div key={a.id} className={card}>
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-bold">
                      {a.loginMasked}{' '}
                      <span className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${a.mode === 'live' ? 'bg-red-500/20 text-red-300' : 'bg-sky-500/20 text-sky-300'}`}>
                        {a.mode.toUpperCase()}
                      </span>
                    </p>
                    <p className="text-xs text-zinc-500">{a.server}{a.xauSymbol ? ` · ${a.xauSymbol}` : ''}</p>
                  </div>
                  <span className={`rounded-full px-2.5 py-0.5 text-[10px] font-extrabold ${
                    a.status === 'terhubung'
                      ? 'bg-emerald-500/15 text-emerald-300'
                      : a.status === 'gagal'
                        ? 'bg-red-500/15 text-red-300'
                        : 'bg-amber-500/15 text-amber-300'
                  }`}>
                    {a.statusLabel}
                  </span>
                </div>
                {(a.balance !== null || a.equity !== null) && (
                  <div className="mt-3 grid grid-cols-2 gap-2 text-center text-[11px]">
                    <div className="rounded-lg bg-black/60 py-2"><p className="text-zinc-500">Balance</p><p className="font-bold">{a.balance !== null ? `$${a.balance.toFixed(2)}` : '-'}</p></div>
                    <div className="rounded-lg bg-black/60 py-2"><p className="text-zinc-500">Equity</p><p className="font-bold">{a.equity !== null ? `$${a.equity.toFixed(2)}` : '-'}</p></div>
                  </div>
                )}
                {a.lastError && <p className="mt-2 text-[11px] leading-relaxed text-amber-300">{a.lastError}</p>}
                <div className="mt-3 flex gap-2">
                  <button
                    disabled={mt5Busy === a.id}
                    onClick={() => void testMt5(a)}
                    className="flex flex-1 items-center justify-center gap-1.5 rounded-xl bg-gradient-to-r from-orange-600 to-amber-500 py-2.5 text-sm font-extrabold text-black transition active:scale-[0.99] disabled:opacity-50"
                  >
                    <PlugZap className="h-4 w-4" /> {mt5Busy === a.id ? 'Menguji…' : 'Tes Koneksi'}
                  </button>
                  <button
                    disabled={mt5Busy === a.id}
                    onClick={() => void deleteMt5(a)}
                    className="flex items-center justify-center gap-1.5 rounded-xl border border-red-500/40 px-4 py-2.5 text-sm font-bold text-red-300 disabled:opacity-50"
                  >
                    <Unplug className="h-4 w-4" /> Putuskan
                  </button>
                </div>
              </div>
            ))
          )}
        </div>
      ) : (
        <div className="space-y-3">
          <div className={card}>
            <p className="mb-2 font-bold text-orange-300">Cara kerja</p>
            <ol className="list-decimal space-y-2 pl-5 text-sm leading-relaxed text-zinc-300">
              <li>Pilih strategi di tab Buat Bot, atur lot, risiko, TP/SL pips, dan jam aktif (WIB).</li>
              <li>Engine server mengevaluasi candle XAUUSD asli (biquote MT5) tiap menit selama jam aktif bot.</li>
              <li>Saat setup terpenuhi, robot membuka satu posisi sesuai mode bot (Paper/Demo/Live). Maks satu posisi per bot, ada batas rugi harian dan tombol Stop Darurat.</li>
              <li>Posisi ditutup saat TP/SL tersentuh harga asli atau batas waktu strategi tercapai. Hasil pips dicatat apa adanya.</li>
              <li>Stop menghentikan entry baru; posisi terbuka tetap dikelola sampai selesai. Hapus menghapus bot + riwayatnya.</li>
            </ol>
          </div>
          <div className={card}>
            <p className="mb-2 flex items-center gap-2 font-bold text-orange-300"><ShieldAlert className="h-4 w-4" /> Risiko &amp; kejujuran</p>
            <ul className="list-disc space-y-2 pl-5 text-sm leading-relaxed text-zinc-300">
              <li>Paper = latihan tanpa order. Demo/Live = order asli ke akun MT5 Exness kamu via EA Bridge di MT5 kamu (password tidak pernah diminta) atau MetaApi bila aktif; Live memakai uang asli. MT5 harus tetap menyala agar EA online.</li>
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
