import React, { useEffect, useState } from 'react';
import {
  AlertTriangle,
  Bot,
  CheckCircle2,
  FileSpreadsheet,
  Lock,
  Plus,
  ShieldAlert,
  ShieldCheck,
  Trash2,
  Upload,
} from 'lucide-react';
import { Area, AreaChart, ResponsiveContainer, Tooltip, XAxis, YAxis } from 'recharts';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { hapticResult, hapticTap } from '../../lib/telegram.ts';
import { MiniAppView } from './types.ts';

interface JournalEntryItem {
  id: number;
  externalTicket: string | null;
  symbol: string;
  direction: 'BUY' | 'SELL';
  lotSize: string;
  entryPrice: string;
  exitPrice: string | null;
  stopLoss: string | null;
  takeProfit: string | null;
  pnlUsd: string;
  rMultiple: string | null;
  strategyTag: string;
  sessionTag: string;
  emotionsTag: string;
  notes: string;
  followedPlan: boolean;
  openTime: string;
  closeTime: string | null;
  source: string;
}

interface JournalDashboardPayload {
  entries: JournalEntryItem[];
  imports: Array<{
    id: number;
    fileName: string;
    format: string;
    totalRows: number;
    importedRows: number;
    skippedDuplicates: number;
    createdAt: string;
  }>;
  analytics: {
    totalTrades: number;
    winningTrades: number;
    losingTrades: number;
    winRatePct: number;
    profitFactor: number;
    netPnlUsd: number;
    grossProfitUsd: number;
    grossLossUsd: number;
    avgWinUsd: number;
    avgLossUsd: number;
    avgRMultiple: number;
    maxDrawdownUsd: number;
    avgHoldMinutes: number;
    planAdherencePct: number;
    byInstrument: Array<{ key: string; trades: number; pnlUsd: number; winRatePct: number }>;
    bySession: Array<{ key: string; trades: number; pnlUsd: number; winRatePct: number }>;
    equityCurve: Array<{ date: string; equityUsd: number; drawdownUsd: number }>;
  };
}

export function SmartJournalView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [data, setData] = useState<JournalDashboardPayload | null>(null);
  const [lockedError, setLockedError] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [aiReview, setAiReview] = useState<{
    title: string;
    summary: string;
    provider: string;
    model: string;
    isAiGenerated: boolean;
    structuredJson?: {
      strengths?: string[];
      riskHabits?: string[];
      actionItems?: string[];
    };
    riskDisclosure: string;
  } | null>(null);

  // Manual trade form
  const [symbol, setSymbol] = useState('XAU/USD');
  const [direction, setDirection] = useState<'BUY' | 'SELL'>('BUY');
  const [lotSize, setLotSize] = useState('0.10');
  const [entryPrice, setEntryPrice] = useState('');
  const [exitPrice, setExitPrice] = useState('');
  const [stopLoss, setStopLoss] = useState('');
  const [takeProfit, setTakeProfit] = useState('');
  const [pnlUsd, setPnlUsd] = useState('');
  const [strategyTag, setStrategyTag] = useState('Trend Following');
  const [sessionTag, setSessionTag] = useState('London');
  const [emotionsTag, setEmotionsTag] = useState('Calm');
  const [followedPlan, setFollowedPlan] = useState(true);
  const [notes, setNotes] = useState('');

  const load = async () => {
    try {
      const res = await apiRequest<JournalDashboardPayload>('/api/journal');
      setData(res);
      setLockedError('');
    } catch (err) {
      setLockedError(err instanceof Error ? err.message : 'Smart Journal locked');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const submitTrade = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setMsg(null);
    try {
      await apiRequest('/api/journal', {
        method: 'POST',
        body: JSON.stringify({
          symbol,
          direction,
          lotSize: Number(lotSize),
          entryPrice: Number(entryPrice),
          exitPrice: exitPrice ? Number(exitPrice) : undefined,
          stopLoss: stopLoss ? Number(stopLoss) : undefined,
          takeProfit: takeProfit ? Number(takeProfit) : undefined,
          pnlUsd: Number(pnlUsd || 0),
          strategyTag,
          sessionTag,
          emotionsTag,
          followedPlan,
          notes,
        }),
      });
      hapticResult('success');
      setShowForm(false);
      setEntryPrice('');
      setExitPrice('');
      setStopLoss('');
      setTakeProfit('');
      setPnlUsd('');
      setNotes('');
      setMsg({ ok: true, text: lang === 'id' ? 'Catatan transaksi ditambahkan.' : 'Trade logged.' });
      await load();
    } catch (err) {
      hapticResult('error');
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'Failed to log trade' });
    } finally {
      setBusy(false);
    }
  };

  const handleImportFile = (file?: File) => {
    if (!file) return;
    if (file.size > 4 * 1024 * 1024) {
      setMsg({ ok: false, text: 'Max file size is 4 MB.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      const raw = String(reader.result || '');
      const base64 = raw.includes(',') ? raw.split(',')[1] : raw;
      setBusy(true);
      setMsg(null);
      try {
        const res = await apiRequest<{
          importRecord: { importedRows: number; skippedDuplicates: number; totalRows: number };
        }>('/api/journal/import', {
          method: 'POST',
          body: JSON.stringify({ fileName: file.name, fileBase64: base64 }),
        });
        hapticResult('success');
        setMsg({
          ok: true,
          text:
            lang === 'id'
              ? `Impor selesai: ${res.importRecord.importedRows} transaksi baru ditambahkan, ${res.importRecord.skippedDuplicates} duplikat dilewati.`
              : `Import done: ${res.importRecord.importedRows} trades imported, ${res.importRecord.skippedDuplicates} duplicates skipped.`,
        });
        await load();
      } catch (err) {
        hapticResult('error');
        setMsg({ ok: false, text: err instanceof Error ? err.message : 'Import failed' });
      } finally {
        setBusy(false);
      }
    };
    reader.readAsDataURL(file);
  };

  const requestAiReview = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const res = await apiRequest<{ review: NonNullable<typeof aiReview> }>('/api/journal/ai-review', {
        method: 'POST',
      });
      setAiReview(res.review);
      hapticResult('success');
    } catch (err) {
      hapticResult('error');
      setMsg({ ok: false, text: err instanceof Error ? err.message : 'AI Review failed' });
    } finally {
      setBusy(false);
    }
  };

  const deleteEntry = async (id: number) => {
    await apiRequest(`/api/journal/${id}`, { method: 'DELETE' });
    await load();
  };

  if (lockedError) {
    return (
      <div className="rounded-2xl jfx-glass p-6 text-center space-y-3">
        <Lock className="w-8 h-8 text-[#D4AF37] mx-auto" />
        <h3 className="text-sm font-bold text-[#F8FAFC]">
          {lang === 'id' ? 'Smart Trading Journal (Platinum VIP)' : 'Smart Trading Journal (Platinum VIP)'}
        </h3>
        <p className="text-xs text-[#94A3B8]">{lockedError}</p>
        {onNavigate && (
          <div className="flex justify-center gap-2">
            <button
              onClick={() => onNavigate('vip')}
              className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold"
            >
              {lang === 'id' ? 'Lihat VIP Center' : 'Open VIP Center'}
            </button>
            <button
              onClick={() => onNavigate('rewards')}
              className="px-4 py-2 rounded-xl bg-[#080D15] border border-[#D4AF37]/40 text-[#F3D97E] text-xs font-semibold"
            >
              {lang === 'id' ? 'Tukar Voucher Trial' : 'Redeem Trial Voucher'}
            </button>
          </div>
        )}
      </div>
    );
  }

  if (!data) {
    return (
      <div className="space-y-3">
        <div className="h-28 rounded-2xl jfx-skeleton" />
        <div className="h-44 rounded-2xl jfx-skeleton" />
      </div>
    );
  }

  const { analytics, entries } = data;

  return (
    <div className="space-y-4 text-xs">
      {msg && (
        <div
          className={`rounded-xl px-4 py-2.5 font-semibold border ${
            msg.ok
              ? 'bg-[#10B981]/15 border-[#10B981]/40 text-[#10B981]'
              : 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#EF4444]'
          }`}
        >
          {msg.text}
        </div>
      )}

      {/* Action Bar */}
      <div className="rounded-2xl jfx-glass p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-sm font-bold text-[#F8FAFC]">Smart Trading Journal</h3>
            <p className="text-[11px] text-[#94A3B8]">
              {lang === 'id'
                ? 'Catat transaksi manual atau unggah riwayat MT4/MT5 (HTML/CSV/XLSX). Jangan pernah mengirimkan kata sandi akun trading.'
                : 'Log trades manually or upload MT4/MT5 statement (HTML/CSV/XLSX). Never enter trading account passwords.'}
            </p>
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() => {
                hapticTap();
                setShowForm((s) => !s);
              }}
              className="px-3 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold inline-flex items-center gap-1.5"
            >
              <Plus className="w-3.5 h-3.5" />
              <span>{lang === 'id' ? 'Catat Trade' : 'Log Trade'}</span>
            </button>
            <label className="cursor-pointer px-3 py-2 rounded-xl bg-[#080D15] border border-slate-700 text-[#F8FAFC] font-semibold inline-flex items-center gap-1.5 hover:border-[#D4AF37]/50">
              <Upload className="w-3.5 h-3.5 text-[#D4AF37]" />
              <span>{lang === 'id' ? 'Impor MT4/MT5' : 'Import MT4/MT5'}</span>
              <input
                type="file"
                accept=".csv,.xlsx,.xls,.html,.htm"
                className="hidden"
                onChange={(e) => handleImportFile(e.target.files?.[0])}
              />
            </label>
            <button
              onClick={requestAiReview}
              disabled={busy || analytics.totalTrades === 0}
              className="px-3 py-2 rounded-xl bg-[#080D15] border border-[#D4AF37]/40 text-[#F3D97E] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
            >
              <Bot className="w-3.5 h-3.5" />
              <span>{lang === 'id' ? 'AI Review' : 'AI Review'}</span>
            </button>
          </div>
        </div>
      </div>

      {showForm && (
        <form onSubmit={submitTrade} className="rounded-2xl jfx-glass-gold p-4 space-y-3">
          <div className="font-bold text-sm text-[#F8FAFC]">
            {lang === 'id' ? 'Tambah Entri Jurnal Baru' : 'New Trade Journal Entry'}
          </div>
          <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
            <input
              required
              value={symbol}
              onChange={(e) => setSymbol(e.target.value)}
              placeholder="Symbol (XAU/USD)"
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-[#F8FAFC]"
            />
            <select
              value={direction}
              onChange={(e) => setDirection(e.target.value as 'BUY' | 'SELL')}
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-[#F8FAFC]"
            >
              <option value="BUY">BUY</option>
              <option value="SELL">SELL</option>
            </select>
            <input
              required
              type="number"
              step="0.01"
              value={lotSize}
              onChange={(e) => setLotSize(e.target.value)}
              placeholder="Lot Size"
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
            <input
              required
              type="number"
              step="0.00001"
              value={entryPrice}
              onChange={(e) => setEntryPrice(e.target.value)}
              placeholder="Entry Price *"
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
            <input
              type="number"
              step="0.00001"
              value={exitPrice}
              onChange={(e) => setExitPrice(e.target.value)}
              placeholder="Exit Price"
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
            <input
              type="number"
              step="0.00001"
              value={stopLoss}
              onChange={(e) => setStopLoss(e.target.value)}
              placeholder="Stop Loss"
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
            <input
              type="number"
              step="0.00001"
              value={takeProfit}
              onChange={(e) => setTakeProfit(e.target.value)}
              placeholder="Take Profit"
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
            <input
              required
              type="number"
              step="0.01"
              value={pnlUsd}
              onChange={(e) => setPnlUsd(e.target.value)}
              placeholder="Net P&L (USD) *"
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
            <input
              value={strategyTag}
              onChange={(e) => setStrategyTag(e.target.value)}
              placeholder="Setup / Strategy"
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-[#F8FAFC]"
            />
            <select
              value={sessionTag}
              onChange={(e) => setSessionTag(e.target.value)}
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-[#F8FAFC]"
            >
              <option value="Asia">Asia Session</option>
              <option value="London">London Session</option>
              <option value="New York">New York Session</option>
              <option value="Overlap">London/NY Overlap</option>
            </select>
            <select
              value={emotionsTag}
              onChange={(e) => setEmotionsTag(e.target.value)}
              className="rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-[#F8FAFC]"
            >
              <option value="Calm">Calm / Disciplined</option>
              <option value="FOMO">FOMO</option>
              <option value="Revenge">Revenge Trading</option>
              <option value="Hesitant">Hesitant</option>
            </select>
          </div>
          <textarea
            rows={2}
            value={notes}
            onChange={(e) => setNotes(e.target.value)}
            placeholder={lang === 'id' ? 'Catatan setup & pelajaran...' : 'Setup notes & lessons learned...'}
            className="w-full rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 text-[#F8FAFC]"
          />
          <div className="flex items-center justify-between">
            <label className="inline-flex items-center gap-2 text-[#F8FAFC]">
              <input
                type="checkbox"
                checked={followedPlan}
                onChange={(e) => setFollowedPlan(e.target.checked)}
                className="accent-[#D4AF37]"
              />
              <span>{lang === 'id' ? 'Sesuai Trading Plan' : 'Followed Trading Plan'}</span>
            </label>
            <button
              type="submit"
              disabled={busy}
              className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold"
            >
              {busy ? '...' : lang === 'id' ? 'Simpan Jurnal' : 'Save Entry'}
            </button>
          </div>
        </form>
      )}

      {/* Analytics KPI Strip */}
      <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Total Trades</div>
          <div className="text-base font-bold font-mono-num text-[#F8FAFC] tabular-nums">{analytics.totalTrades}</div>
        </div>
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Win Rate (jurnal, BE = bukan win)</div>
          <div className="text-base font-bold font-mono-num text-[#10B981] tabular-nums">{analytics.winRatePct}%</div>
        </div>
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Profit Factor</div>
          <div className="text-base font-bold font-mono-num text-[#D4AF37] tabular-nums">{analytics.profitFactor >= 99 ? '∞' : analytics.profitFactor}</div>
        </div>
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Net P&amp;L</div>
          <div
            className={`text-base font-bold font-mono-num tabular-nums ${
              analytics.netPnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'
            }`}
          >
            {analytics.netPnlUsd >= 0 ? '+' : ''}${analytics.netPnlUsd}
          </div>
        </div>
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Max Drawdown</div>
          <div className="text-base font-bold font-mono-num text-[#EF4444] tabular-nums">-${analytics.maxDrawdownUsd}</div>
        </div>
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Plan Adherence</div>
          <div className="text-base font-bold font-mono-num text-[#F3D97E] tabular-nums">{analytics.planAdherencePct}%</div>
        </div>
      </div>

      {/* Equity Curve */}
      {analytics.equityCurve.length > 0 && (
        <div className="rounded-2xl jfx-glass p-4 space-y-2">
          <div className="flex items-center justify-between">
            <h4 className="font-bold text-[#F8FAFC]">Cumulative Journal Equity Curve (USD)</h4>
            <span className="text-[11px] font-mono-num text-[#94A3B8]">Avg R: {analytics.avgRMultiple}R</span>
          </div>
          <div className="h-44 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={analytics.equityCurve}>
                <defs>
                  <linearGradient id="journalEqGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#10B981" stopOpacity={0.35} />
                    <stop offset="95%" stopColor="#10B981" stopOpacity={0} />
                  </linearGradient>
                </defs>
                <XAxis dataKey="date" tick={{ fill: '#94A3B8', fontSize: 10 }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fill: '#94A3B8', fontSize: 10 }} axisLine={false} tickLine={false} width={44} />
                <Tooltip
                  contentStyle={{
                    backgroundColor: '#080D15',
                    borderColor: '#334155',
                    borderRadius: '10px',
                    fontSize: '12px',
                  }}
                />
                <Area type="monotone" dataKey="equityUsd" stroke="#10B981" strokeWidth={2} fill="url(#journalEqGrad)" />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </div>
      )}

      {/* AI Review Output */}
      {aiReview && (
        <div className="rounded-2xl jfx-glass-gold p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <div className="font-bold text-[#F3D97E] flex items-center gap-1.5">
              <Bot className="w-4 h-4" />
              <span>{aiReview.title}</span>
            </div>
            <span className="text-[10px] font-mono-num text-[#94A3B8]">
              {aiReview.provider} / {aiReview.model}
            </span>
          </div>
          <p className="text-[#F8FAFC]/90 leading-relaxed">{aiReview.summary}</p>
          {aiReview.structuredJson?.actionItems && aiReview.structuredJson.actionItems.length > 0 && (
            <ul className="list-disc pl-4 text-[#94A3B8] space-y-1">
              {aiReview.structuredJson.actionItems.map((it, idx) => (
                <li key={idx}>{it}</li>
              ))}
            </ul>
          )}
          <div className="text-[10px] text-[#94A3B8] pt-1 border-t border-white/10">{aiReview.riskDisclosure}</div>
        </div>
      )}

      {/* Breakdown by Instrument / Session */}
      {analytics.byInstrument.length > 0 && (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          <div className="rounded-2xl jfx-glass p-4 space-y-2">
            <h4 className="font-bold text-[#F8FAFC]">By Instrument</h4>
            <div className="divide-y divide-slate-800">
              {analytics.byInstrument.map((b) => (
                <div key={b.key} className="py-1.5 flex items-center justify-between font-mono-num">
                  <span className="text-[#F8FAFC]">{b.key} ({b.trades})</span>
                  <span className={b.pnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                    {b.pnlUsd >= 0 ? '+' : ''}${b.pnlUsd} · {b.winRatePct}% WR
                  </span>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-2xl jfx-glass p-4 space-y-2">
            <h4 className="font-bold text-[#F8FAFC]">By Session</h4>
            <div className="divide-y divide-slate-800">
              {analytics.bySession.map((b) => (
                <div key={b.key} className="py-1.5 flex items-center justify-between font-mono-num">
                  <span className="text-[#F8FAFC]">{b.key} ({b.trades})</span>
                  <span className={b.pnlUsd >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                    {b.pnlUsd >= 0 ? '+' : ''}${b.pnlUsd} · {b.winRatePct}% WR
                  </span>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Entries Log */}
      <div className="rounded-2xl jfx-glass p-4 space-y-2.5">
        <div className="flex items-center justify-between">
          <h4 className="font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Riwayat Transaksi Jurnal' : 'Journal Trade Log'}
          </h4>
          <span className="text-[11px] text-[#94A3B8] font-mono-num">{entries.length} records</span>
        </div>
        {entries.length === 0 ? (
          <div className="py-6 text-center text-[#94A3B8]">
            {lang === 'id'
              ? 'Belum ada catatan trading. Klik "Catat Trade" atau impor file MT4/MT5.'
              : 'No journal entries yet. Click "Log Trade" or import an MT4/MT5 report.'}
          </div>
        ) : (
          <div className="divide-y divide-slate-800/80">
            {entries.map((e) => {
              const pnl = Number(e.pnlUsd || 0);
              return (
                <div key={e.id} className="py-2.5 flex items-center justify-between gap-3">
                  <div className="min-w-0 space-y-0.5">
                    <div className="font-bold text-[#F8FAFC] flex items-center gap-2">
                      <span>{e.symbol}</span>
                      <span className={e.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>{e.direction}</span>
                      <span className="text-[#94A3B8] font-mono-num">{Number(e.lotSize).toFixed(2)} lot</span>
                      {e.externalTicket && (
                        <span className="text-[10px] font-mono-num text-[#94A3B8]">#{e.externalTicket}</span>
                      )}
                    </div>
                    <div className="text-[11px] text-[#94A3B8] truncate">
                      {e.strategyTag} · {e.sessionTag} · {e.emotionsTag} · {new Date(e.openTime).toLocaleDateString()}
                    </div>
                  </div>
                  <div className="flex items-center gap-2.5 shrink-0">
                    <div className={`font-mono-num font-bold tabular-nums ${pnl >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
                      {pnl >= 0 ? '+' : ''}${pnl.toFixed(2)}
                    </div>
                    <button onClick={() => deleteEntry(e.id)} className="p-1 text-[#94A3B8] hover:text-[#EF4444]">
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {data.imports.length > 0 && (
        <div className="rounded-2xl jfx-glass p-4 space-y-2">
          <div className="flex items-center gap-1.5 font-bold text-[#F8FAFC]">
            <FileSpreadsheet className="w-4 h-4 text-[#D4AF37]" />
            <span>Recent MT4/MT5 File Imports</span>
          </div>
          <div className="space-y-1 text-[11px] text-[#94A3B8]">
            {data.imports.map((imp) => (
              <div key={imp.id} className="flex justify-between font-mono-num">
                <span className="truncate">{imp.fileName} ({imp.format})</span>
                <span>+{imp.importedRows} / {imp.skippedDuplicates} skipped</span>
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

interface RiskGuardianPayload {
  settings: {
    accountEquityUsd: string;
    maxRiskPerTradePct: string;
    maxDailyLossPct: string;
    maxWeeklyLossPct: string;
    maxDailyTrades: number;
    pauseOnLossStreak: number;
    avoidHighImpactNews: boolean;
  };
  metrics: {
    dailyTradesCount: number;
    dailyPnlUsd: number;
    dailyLossPct: number;
    weeklyPnlUsd: number;
    weeklyLossPct: number;
    consecutiveLosses: number;
  };
  activeWarnings: Array<{
    ruleCode: string;
    severity: 'info' | 'warning' | 'critical';
    title: string;
    message: string;
  }>;
  alertsHistory: Array<{
    id: number;
    ruleCode: string;
    severity: string;
    title: string;
    message: string;
    isAcknowledged: boolean;
    createdAt: string;
  }>;
  availableChecks: string[];
  unavailableChecks: string[];
}

export function RiskGuardianView({
  lang,
  onNavigate,
}: {
  lang: Lang;
  onNavigate?: (view: MiniAppView) => void;
}) {
  const [data, setData] = useState<RiskGuardianPayload | null>(null);
  const [lockedError, setLockedError] = useState('');
  const [saving, setSaving] = useState(false);
  const [statusMsg, setStatusMsg] = useState('');

  const [equity, setEquity] = useState('1000');
  const [riskPerTrade, setRiskPerTrade] = useState('2.0');
  const [dailyLoss, setDailyLoss] = useState('5.0');
  const [weeklyLoss, setWeeklyLoss] = useState('10.0');
  const [maxTrades, setMaxTrades] = useState('6');
  const [lossStreak, setLossStreak] = useState('3');
  const [avoidNews, setAvoidNews] = useState(true);

  const load = async () => {
    try {
      const res = await apiRequest<RiskGuardianPayload>('/api/risk-guardian');
      setData(res);
      setEquity(String(res.settings.accountEquityUsd));
      setRiskPerTrade(String(res.settings.maxRiskPerTradePct));
      setDailyLoss(String(res.settings.maxDailyLossPct));
      setWeeklyLoss(String(res.settings.maxWeeklyLossPct));
      setMaxTrades(String(res.settings.maxDailyTrades));
      setLossStreak(String(res.settings.pauseOnLossStreak));
      setAvoidNews(Boolean(res.settings.avoidHighImpactNews));
      setLockedError('');
    } catch (err) {
      setLockedError(err instanceof Error ? err.message : 'Risk Guardian requires Platinum+ VIP');
    }
  };

  useEffect(() => {
    load();
  }, []);

  const saveSettings = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setStatusMsg('');
    try {
      const res = await apiRequest<RiskGuardianPayload>('/api/risk-guardian', {
        method: 'PUT',
        body: JSON.stringify({
          accountEquityUsd: Number(equity),
          maxRiskPerTradePct: Number(riskPerTrade),
          maxDailyLossPct: Number(dailyLoss),
          maxWeeklyLossPct: Number(weeklyLoss),
          maxDailyTrades: Number(maxTrades),
          pauseOnLossStreak: Number(lossStreak),
          avoidHighImpactNews: avoidNews,
        }),
      });
      setData(res);
      hapticResult('success');
      setStatusMsg(lang === 'id' ? 'Aturan Risk Guardian diperbarui & dievaluasi.' : 'Risk rules saved & evaluated.');
    } catch (err) {
      hapticResult('error');
      setStatusMsg(err instanceof Error ? err.message : 'Update failed');
    } finally {
      setSaving(false);
    }
  };

  const ackAlert = async (id: number) => {
    await apiRequest(`/api/risk-guardian/alerts/${id}/ack`, { method: 'POST' });
    await load();
  };

  if (lockedError) {
    return (
      <div className="rounded-2xl jfx-glass p-6 text-center space-y-3">
        <Lock className="w-8 h-8 text-[#D4AF37] mx-auto" />
        <h3 className="text-sm font-bold text-[#F8FAFC]">Risk Guardian (Platinum VIP)</h3>
        <p className="text-xs text-[#94A3B8]">{lockedError}</p>
        {onNavigate && (
          <button
            onClick={() => onNavigate('vip')}
            className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] text-xs font-bold"
          >
            {lang === 'id' ? 'Lihat VIP Center' : 'Open VIP Center'}
          </button>
        )}
      </div>
    );
  }

  if (!data) {
    return <div className="h-48 rounded-2xl jfx-skeleton" />;
  }

  return (
    <div className="space-y-4 text-xs">
      {/* Live Risk Metrics */}
      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5">
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Daily Trades</div>
          <div className="text-base font-bold font-mono-num text-[#F8FAFC] tabular-nums">
            {data.metrics.dailyTradesCount} / {data.settings.maxDailyTrades}
          </div>
        </div>
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Daily Loss %</div>
          <div className="text-base font-bold font-mono-num text-[#EF4444] tabular-nums">
            {data.metrics.dailyLossPct}% / {data.settings.maxDailyLossPct}%
          </div>
        </div>
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Weekly Loss %</div>
          <div className="text-base font-bold font-mono-num text-[#F3D97E] tabular-nums">
            {data.metrics.weeklyLossPct}% / {data.settings.maxWeeklyLossPct}%
          </div>
        </div>
        <div className="rounded-xl jfx-glass p-3">
          <div className="text-[10px] text-[#94A3B8]">Loss Streak</div>
          <div className="text-base font-bold font-mono-num text-[#F8FAFC] tabular-nums">
            {data.metrics.consecutiveLosses} / {data.settings.pauseOnLossStreak}
          </div>
        </div>
      </div>

      {/* Active Warnings */}
      <div className="rounded-2xl jfx-glass p-4 space-y-2.5">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-[#D4AF37]" />
          <h3 className="text-sm font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Status Proteksi Risiko Aktif' : 'Active Risk Protection Alerts'}
          </h3>
        </div>
        {data.activeWarnings.length === 0 ? (
          <div className="flex items-center gap-2 text-[#10B981] py-2">
            <CheckCircle2 className="w-4 h-4" />
            <span>
              {lang === 'id'
                ? 'Semua parameter risiko jurnal dalam batas aman.'
                : 'All evaluated journal risk checks are within safe thresholds.'}
            </span>
          </div>
        ) : (
          <div className="space-y-2">
            {data.activeWarnings.map((w, i) => (
              <div
                key={i}
                className={`rounded-xl p-3 border ${
                  w.severity === 'critical'
                    ? 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#FCA5A5]'
                    : 'bg-[#D4AF37]/15 border-[#D4AF37]/40 text-[#F3D97E]'
                }`}
              >
                <div className="font-bold flex items-center gap-1.5">
                  <AlertTriangle className="w-3.5 h-3.5 shrink-0" />
                  <span>{w.title}</span>
                </div>
                <p className="mt-1 opacity-90">{w.message}</p>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* Risk Rules Editor */}
      <form onSubmit={saveSettings} className="rounded-2xl jfx-glass p-4 space-y-3">
        <div className="flex items-center justify-between">
          <h3 className="text-sm font-bold text-[#F8FAFC]">
            {lang === 'id' ? 'Konfigurasi Batas Risiko Pribadi' : 'Personal Risk Thresholds'}
          </h3>
          {statusMsg && <span className="text-[#10B981] font-semibold">{statusMsg}</span>}
        </div>
        <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
          <div>
            <label className="text-[10px] text-[#94A3B8]">Reference Equity ($)</label>
            <input
              type="number"
              step="10"
              value={equity}
              onChange={(e) => setEquity(e.target.value)}
              className="w-full mt-1 rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Max Risk / Trade (%)</label>
            <input
              type="number"
              step="0.1"
              value={riskPerTrade}
              onChange={(e) => setRiskPerTrade(e.target.value)}
              className="w-full mt-1 rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Max Daily Loss (%)</label>
            <input
              type="number"
              step="0.5"
              value={dailyLoss}
              onChange={(e) => setDailyLoss(e.target.value)}
              className="w-full mt-1 rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Max Weekly Loss (%)</label>
            <input
              type="number"
              step="0.5"
              value={weeklyLoss}
              onChange={(e) => setWeeklyLoss(e.target.value)}
              className="w-full mt-1 rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Max Daily Trades</label>
            <input
              type="number"
              value={maxTrades}
              onChange={(e) => setMaxTrades(e.target.value)}
              className="w-full mt-1 rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Pause Loss Streak</label>
            <input
              type="number"
              value={lossStreak}
              onChange={(e) => setLossStreak(e.target.value)}
              className="w-full mt-1 rounded-xl bg-[#080D15] border border-slate-700 px-3 py-2 font-mono-num text-[#F8FAFC]"
            />
          </div>
        </div>
        <div className="flex items-center justify-between pt-1">
          <label className="inline-flex items-center gap-2 text-[#F8FAFC]">
            <input
              type="checkbox"
              checked={avoidNews}
              onChange={(e) => setAvoidNews(e.target.checked)}
              className="accent-[#D4AF37]"
            />
            <span>{lang === 'id' ? 'Peringatan Berita High-Impact' : 'High-Impact News Proximity Alerts'}</span>
          </label>
          <button
            type="submit"
            disabled={saving}
            className="px-4 py-2 rounded-xl bg-[#D4AF37] text-[#080D15] font-bold"
          >
            {saving ? '...' : lang === 'id' ? 'Simpan Aturan' : 'Save Rules'}
          </button>
        </div>
      </form>

      {/* Transparent Evaluation Coverage */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
        <div className="rounded-2xl jfx-glass p-4 space-y-2">
          <div className="font-bold text-[#10B981] flex items-center gap-1.5">
            <ShieldCheck className="w-4 h-4" />
            <span>Evaluated Checks (Active)</span>
          </div>
          <ul className="list-disc pl-4 text-[#94A3B8] space-y-1">
            {data.availableChecks.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
        <div className="rounded-2xl jfx-glass p-4 space-y-2">
          <div className="font-bold text-[#94A3B8]">Telemetry Not Connected</div>
          <ul className="list-disc pl-4 text-[#94A3B8] space-y-1">
            {data.unavailableChecks.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      </div>

      {data.alertsHistory.length > 0 && (
        <div className="rounded-2xl jfx-glass p-4 space-y-2">
          <h4 className="font-bold text-[#F8FAFC]">Risk Alert History</h4>
          <div className="divide-y divide-slate-800">
            {data.alertsHistory.map((a) => (
              <div key={a.id} className="py-2 flex items-center justify-between gap-2">
                <div>
                  <div className="font-semibold text-[#F8FAFC]">{a.title}</div>
                  <div className="text-[11px] text-[#94A3B8]">{a.message}</div>
                </div>
                {!a.isAcknowledged ? (
                  <button
                    onClick={() => ackAlert(a.id)}
                    className="px-2.5 py-1 rounded-lg bg-[#D4AF37]/15 border border-[#D4AF37]/40 text-[#F3D97E] font-semibold shrink-0"
                  >
                    Acknowledge
                  </button>
                ) : (
                  <span className="text-[10px] text-[#10B981] shrink-0">Acknowledged</span>
                )}
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
