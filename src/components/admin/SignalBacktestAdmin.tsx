import React, { useEffect, useState } from 'react';
import { Activity, BarChart3, CheckCircle2, Play, RefreshCw, ShieldAlert, Sliders, XCircle } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';

interface MarketInstrument {
  id: number;
  symbol: string;
  name: string;
  category: string;
  providerSymbol: string | null;
  providerSupported: boolean;
  isEnabled: boolean;
  spreadTypicalPips: string;
  lastPrice: string | null;
  source: string;
}

interface SignalStrategy {
  id: number;
  code: string;
  name: string;
  description: string;
  category: string;
  isEnabled: boolean;
  minConfluenceScore: number;
  minRiskReward: string;
  backtestPassed: boolean;
  forwardTestPassed: boolean;
}

interface AdminSignalRow {
  id: number;
  instrument: string;
  direction: string;
  timeframe: string;
  strategyCode: string | null;
  entryRange: string;
  stopLoss: string;
  tp1: string;
  confluenceScore: number;
  minMembershipTier: string;
  approvalStatus: string;
  status: string;
  realizedR: string | null;
  publishedAt: string;
}

interface BacktestSummary {
  totalTrades: number;
  wins: number;
  losses: number;
  winRatePct: number;
  profitFactor: number;
  expectancyR: number;
  netPnlUsd: number;
}

interface BacktestRunRow {
  id: number;
  strategyCode: string;
  symbol: string;
  timeframe: string;
  startDate: string;
  endDate: string;
  initialCapital: string;
  spreadPips: string;
  commissionPerLot: string;
  slippagePips: string;
  inSampleRatioPct: number;
  metricsJson: BacktestSummary & {
    finalBalance?: number;
    netReturnPct?: number;
    maxDrawdownPct?: number;
    inSample?: BacktestSummary;
    outOfSample?: BacktestSummary;
    disclaimer?: string;
  };
  createdAt: string;
}

interface BacktestTradeRow {
  tradeIndex: number;
  direction: string;
  entryTime: string;
  exitTime: string;
  entryPrice: string | number;
  stopLoss: string | number;
  takeProfit: string | number;
  exitPrice: string | number;
  outcome: string;
  rMultiple: string | number;
  pnlUsd: string | number;
  balanceAfter: string | number;
  sampleSplit: string;
}

export function SignalBacktestAdmin({ onNotify }: { onNotify: (msg: string) => void }) {
  const [loading, setLoading] = useState(true);
  const [instruments, setInstruments] = useState<MarketInstrument[]>([]);
  const [strategies, setStrategies] = useState<SignalStrategy[]>([]);
  const [signals, setSignals] = useState<AdminSignalRow[]>([]);
  const [backtests, setBacktests] = useState<BacktestRunRow[]>([]);
  const [providerStatus, setProviderStatus] = useState<{ provider: string; marketDataApiConfigured: boolean }>({
    provider: 'none',
    marketDataApiConfigured: false,
  });

  // Backtest runner state
  const [btStrategy, setBtStrategy] = useState('trend_following');
  const [btSymbol, setBtSymbol] = useState('XAU/USD');
  const [btTimeframe, setBtTimeframe] = useState<'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1'>('H1');
  const [btCapital, setBtCapital] = useState('10000');
  const [btRiskPct, setBtRiskPct] = useState('1');
  const [btSpread, setBtSpread] = useState('1.5');
  const [btComm, setBtComm] = useState('7');
  const [btSlippage, setBtSlippage] = useState('0.3');
  const [btInSample, setBtInSample] = useState('70');
  const [btRunning, setBtRunning] = useState(false);

  const [selectedRun, setSelectedRun] = useState<BacktestRunRow | null>(null);
  const [selectedTrades, setSelectedTrades] = useState<BacktestTradeRow[]>([]);
  const [scanning, setScanning] = useState(false);
  const [monitoring, setMonitoring] = useState(false);

  const loadOverview = async () => {
    setLoading(true);
    try {
      const res = await apiRequest<{
        instruments: MarketInstrument[];
        strategies: SignalStrategy[];
        signals: AdminSignalRow[];
        backtests: BacktestRunRow[];
        providerStatus: { provider: string; marketDataApiConfigured: boolean };
      }>('/api/admin/signal-engine/overview', { authMode: 'admin' });
      setInstruments(res.instruments);
      setStrategies(res.strategies);
      setSignals(res.signals);
      setBacktests(res.backtests);
      setProviderStatus(res.providerStatus);
      if (res.strategies.length > 0 && !res.strategies.some((s) => s.code === btStrategy)) {
        setBtStrategy(res.strategies[0].code);
      }
      if (res.backtests.length > 0 && !selectedRun) {
        await loadBacktestDetail(res.backtests[0].id);
      }
    } finally {
      setLoading(false);
    }
  };

  const loadBacktestDetail = async (id: number) => {
    const res = await apiRequest<{ run: BacktestRunRow; trades: BacktestTradeRow[] }>(
      `/api/admin/backtests/${id}`,
      { authMode: 'admin' }
    );
    setSelectedRun(res.run);
    setSelectedTrades(res.trades);
  };

  useEffect(() => {
    loadOverview().catch((e) => onNotify(e.message));
  }, []);

  const handleRunBacktest = async (e: React.FormEvent) => {
    e.preventDefault();
    setBtRunning(true);
    try {
      const res = await apiRequest<{ run: BacktestRunRow; trades: BacktestTradeRow[] }>('/api/admin/backtests/run', {
        method: 'POST',
        authMode: 'admin',
        body: JSON.stringify({
          strategyCode: btStrategy,
          symbol: btSymbol,
          timeframe: btTimeframe,
          initialCapital: Number(btCapital),
          riskPerTradePct: Number(btRiskPct),
          spreadPips: Number(btSpread),
          commissionPerLot: Number(btComm),
          slippagePips: Number(btSlippage),
          inSampleRatioPct: Number(btInSample),
        }),
      });
      setSelectedRun(res.run);
      setSelectedTrades(res.trades);
      onNotify(`Backtest #${res.run.id} completed (${res.trades.length} simulated trades)`);
      await loadOverview();
    } catch (err) {
      onNotify(err instanceof Error ? err.message : 'Backtest failed');
    } finally {
      setBtRunning(false);
    }
  };

  if (loading && instruments.length === 0) {
    return (
      <div className="rounded-xl bg-[#17212F] border border-slate-800 p-6 text-xs text-[#94A3B8]">
        Loading signal engine & backtesting telemetry...
      </div>
    );
  }

  return (
    <div className="space-y-6 text-xs">
      {/* Provider Status & Manual Triggers */}
      <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="space-y-1">
          <div className="flex items-center gap-2">
            <Activity className="w-4 h-4 text-[#D4AF37]" />
            <h3 className="text-sm font-bold text-[#F8FAFC]">Juragan Quant Signal Engine Control</h3>
          </div>
          <p className="text-[#94A3B8]">
            Market Data Provider:{' '}
            <span className="font-mono-num text-[#F8FAFC] uppercase">{providerStatus.provider}</span> ·{' '}
            <span className={providerStatus.marketDataApiConfigured ? 'text-[#10B981] font-bold' : 'text-[#F59E0B] font-bold'}>
              {providerStatus.marketDataApiConfigured ? 'API Key Configured' : 'API Key Unconfigured (Requires MARKET_DATA_API_KEY env)'}
            </span>
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            disabled={scanning}
            onClick={async () => {
              setScanning(true);
              try {
                await apiRequest('/api/admin/signal-engine/scan', { method: 'POST', authMode: 'admin' });
                onNotify('OHLCV sync & automated signal engine scan finished');
                await loadOverview();
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'Scan failed');
              } finally {
                setScanning(false);
              }
            }}
            className="px-3 py-2 rounded-lg bg-[#D4AF37] text-[#080D15] font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${scanning ? 'animate-spin' : ''}`} />
            <span>{scanning ? 'Scanning...' : 'Sync OHLCV & Run Scan'}</span>
          </button>

          <button
            disabled={monitoring}
            onClick={async () => {
              setMonitoring(true);
              try {
                await apiRequest('/api/admin/signal-engine/monitor', { method: 'POST', authMode: 'admin' });
                onNotify('Active signal lifecycle monitor evaluation complete');
                await loadOverview();
              } catch (err) {
                onNotify(err instanceof Error ? err.message : 'Monitor failed');
              } finally {
                setMonitoring(false);
              }
            }}
            className="px-3 py-2 rounded-lg bg-[#080D15] border border-slate-700 text-[#F8FAFC] font-semibold inline-flex items-center gap-1.5 disabled:opacity-50"
          >
            <Play className="w-3.5 h-3.5 text-[#10B981]" />
            <span>{monitoring ? 'Evaluating...' : 'Evaluate Active Signals'}</span>
          </button>
        </div>
      </div>

      {/* Instruments Configuration */}
      <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <Sliders className="w-4 h-4 text-[#D4AF37]" />
          <h3 className="text-sm font-bold text-[#F8FAFC]">Configurable Market Instruments (14 Symbols)</h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-2.5">
          {instruments.map((inst) => (
            <div key={inst.id} className="rounded-lg bg-[#080D15] border border-slate-800 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <span className="font-bold text-[#F8FAFC]">{inst.symbol}</span>
                  <span className="ml-2 text-[10px] uppercase text-[#94A3B8]">{inst.category}</span>
                </div>
                <span className={`text-[10px] font-mono-num ${inst.providerSupported ? 'text-[#10B981]' : 'text-[#94A3B8]'}`}>
                  {inst.providerSupported ? 'SUPPORTED' : 'PROVIDER UNSET'}
                </span>
              </div>
              <div className="flex items-center gap-2">
                <input
                  id={`inst-spread-${inst.id}`}
                  defaultValue={inst.spreadTypicalPips}
                  className="w-20 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                  title="Typical Spread (pips)"
                />
                <label className="inline-flex items-center gap-1.5 flex-1">
                  <input id={`inst-en-${inst.id}`} type="checkbox" defaultChecked={inst.isEnabled} className="accent-[#D4AF37]" />
                  <span>Enabled</span>
                </label>
                <button
                  onClick={async () => {
                    const spreadTypicalPips = (document.getElementById(`inst-spread-${inst.id}`) as HTMLInputElement).value;
                    const isEnabled = (document.getElementById(`inst-en-${inst.id}`) as HTMLInputElement).checked;
                    await apiRequest(`/api/admin/signal-engine/instruments/${inst.id}`, {
                      method: 'PATCH',
                      authMode: 'admin',
                      body: JSON.stringify({ spreadTypicalPips, isEnabled }),
                    });
                    onNotify(`Saved ${inst.symbol}`);
                    await loadOverview();
                  }}
                  className="px-2.5 py-1 rounded bg-[#D4AF37] text-[#080D15] font-bold"
                >
                  Save
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Strategy Modules Configuration */}
      <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
        <div className="flex items-center gap-2">
          <BarChart3 className="w-4 h-4 text-[#D4AF37]" />
          <h3 className="text-sm font-bold text-[#F8FAFC]">Quantitative Strategy Modules (8 Modules)</h3>
        </div>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {strategies.map((st) => (
            <div key={st.id} className="rounded-lg bg-[#080D15] border border-slate-800 p-3 space-y-2">
              <div className="flex items-center justify-between">
                <div>
                  <div className="font-bold text-[#F8FAFC]">{st.name}</div>
                  <div className="text-[11px] text-[#94A3B8]">{st.code} · {st.category}</div>
                </div>
                <label className="inline-flex items-center gap-1.5">
                  <input id={`strat-en-${st.id}`} type="checkbox" defaultChecked={st.isEnabled} className="accent-[#D4AF37]" />
                  <span>Enabled</span>
                </label>
              </div>
              <p className="text-[11px] text-[#94A3B8]">{st.description}</p>
              <div className="flex items-center gap-2 pt-1">
                <div>
                  <label className="block text-[10px] text-[#94A3B8]">Min Confluence</label>
                  <input
                    id={`strat-conf-${st.id}`}
                    type="number"
                    defaultValue={st.minConfluenceScore}
                    className="w-20 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                  />
                </div>
                <div>
                  <label className="block text-[10px] text-[#94A3B8]">Min R:R</label>
                  <input
                    id={`strat-rr-${st.id}`}
                    defaultValue={st.minRiskReward}
                    className="w-20 rounded bg-[#111827] border border-slate-700 px-2 py-1 font-mono-num"
                  />
                </div>
                <button
                  onClick={async () => {
                    const isEnabled = (document.getElementById(`strat-en-${st.id}`) as HTMLInputElement).checked;
                    const minConfluenceScore = Number((document.getElementById(`strat-conf-${st.id}`) as HTMLInputElement).value);
                    const minRiskReward = (document.getElementById(`strat-rr-${st.id}`) as HTMLInputElement).value;
                    await apiRequest(`/api/admin/signal-engine/strategies/${st.id}`, {
                      method: 'PATCH',
                      authMode: 'admin',
                      body: JSON.stringify({ isEnabled, minConfluenceScore, minRiskReward }),
                    });
                    onNotify(`Strategy ${st.code} updated`);
                    await loadOverview();
                  }}
                  className="ml-auto mt-3 px-3 py-1.5 rounded bg-[#D4AF37] text-[#080D15] font-bold"
                >
                  Save
                </button>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Signal Approval Queue & Monitoring Feed */}
      <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-3">
        <h3 className="text-sm font-bold text-[#F8FAFC]">Signal Approval Queue & Lifecycle Monitor</h3>
        {signals.length === 0 ? (
          <p className="text-[#94A3B8]">No automated or manual signals logged yet.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left">
              <thead className="border-b border-slate-800 text-[#94A3B8]">
                <tr>
                  <th className="p-2">Signal</th>
                  <th className="p-2">TF / Strategy</th>
                  <th className="p-2">Entry / SL / TP1</th>
                  <th className="p-2">Score / Tier</th>
                  <th className="p-2">Approval / Status</th>
                  <th className="p-2">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {signals.slice(0, 30).map((s) => (
                  <tr key={s.id}>
                    <td className="p-2 font-bold">
                      {s.instrument}{' '}
                      <span className={s.direction === 'BUY' ? 'text-[#10B981]' : 'text-[#EF4444]'}>{s.direction}</span>
                    </td>
                    <td className="p-2 text-[#94A3B8]">
                      {s.timeframe} · {s.strategyCode || 'manual'}
                    </td>
                    <td className="p-2 font-mono-num">
                      {s.entryRange} / {s.stopLoss} / {s.tp1}
                    </td>
                    <td className="p-2 font-mono-num">
                      {s.confluenceScore}% · <span className="uppercase text-[#D4AF37]">{s.minMembershipTier}</span>
                    </td>
                    <td className="p-2">
                      <span className="uppercase font-semibold">{s.approvalStatus}</span> ·{' '}
                      <span className="text-[#94A3B8]">{s.status}</span>
                      {s.realizedR ? <span className="ml-1 font-mono-num text-[#D4AF37]">({s.realizedR}R)</span> : null}
                    </td>
                    <td className="p-2 flex gap-1.5">
                      {s.approvalStatus !== 'approved' && (
                        <button
                          onClick={async () => {
                            await apiRequest(`/api/admin/signal-engine/signals/${s.id}/approve`, {
                              method: 'POST',
                              authMode: 'admin',
                            });
                            onNotify(`Approved signal #${s.id}`);
                            await loadOverview();
                          }}
                          className="px-2 py-1 rounded bg-[#10B981]/20 text-[#10B981] font-semibold inline-flex items-center gap-1"
                        >
                          <CheckCircle2 className="w-3 h-3" /> Approve
                        </button>
                      )}
                      {s.approvalStatus !== 'rejected' && s.status === 'active' && (
                        <button
                          onClick={async () => {
                            await apiRequest(`/api/admin/signal-engine/signals/${s.id}/reject`, {
                              method: 'POST',
                              authMode: 'admin',
                              body: JSON.stringify({ note: 'Cancelled by admin review' }),
                            });
                            onNotify(`Rejected signal #${s.id}`);
                            await loadOverview();
                          }}
                          className="px-2 py-1 rounded bg-[#EF4444]/20 text-[#EF4444] font-semibold inline-flex items-center gap-1"
                        >
                          <XCircle className="w-3 h-3" /> Reject
                        </button>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Strategy Backtesting & Walk-Forward Engine */}
      <div className="rounded-xl bg-[#17212F] border border-slate-800 p-4 space-y-4">
        <div className="flex items-center gap-2">
          <ShieldAlert className="w-4 h-4 text-[#D4AF37]" />
          <h3 className="text-sm font-bold text-[#F8FAFC]">Zero-Lookahead Backtester & Walk-Forward Validation</h3>
        </div>

        <form onSubmit={handleRunBacktest} className="grid grid-cols-2 sm:grid-cols-5 gap-2.5 bg-[#080D15] border border-slate-800 p-3 rounded-lg">
          <div>
            <label className="text-[10px] text-[#94A3B8]">Strategy</label>
            <select value={btStrategy} onChange={(e) => setBtStrategy(e.target.value)} className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5">
              <option value="multi_indicator">Multi-Indicator Confluence (M5–H1)</option>
              {strategies
                .filter((s) => s.code !== 'multi_indicator')
                .map((s) => (
                  <option key={s.code} value={s.code}>{s.name}</option>
                ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Instrument</label>
            <select value={btSymbol} onChange={(e) => setBtSymbol(e.target.value)} className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5">
              {instruments.map((i) => (
                <option key={i.symbol} value={i.symbol}>{i.symbol}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Timeframe</label>
            <select value={btTimeframe} onChange={(e) => setBtTimeframe(e.target.value as typeof btTimeframe)} className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5">
              {(['M5', 'M15', 'M30', 'H1', 'H4', 'D1'] as const).map((tf) => (
                <option key={tf} value={tf}>{tf}</option>
              ))}
            </select>
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Initial Capital ($)</label>
            <input value={btCapital} onChange={(e) => setBtCapital(e.target.value)} type="number" className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num" />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Risk / Trade (%)</label>
            <input value={btRiskPct} onChange={(e) => setBtRiskPct(e.target.value)} type="number" step="0.1" className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num" />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Spread (pips)</label>
            <input value={btSpread} onChange={(e) => setBtSpread(e.target.value)} type="number" step="0.1" className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num" />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Commission ($/lot)</label>
            <input value={btComm} onChange={(e) => setBtComm(e.target.value)} type="number" step="0.5" className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num" />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">Slippage (pips)</label>
            <input value={btSlippage} onChange={(e) => setBtSlippage(e.target.value)} type="number" step="0.1" className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num" />
          </div>
          <div>
            <label className="text-[10px] text-[#94A3B8]">In-Sample Split (%)</label>
            <input value={btInSample} onChange={(e) => setBtInSample(e.target.value)} type="number" min={40} max={90} className="w-full mt-0.5 rounded bg-[#111827] border border-slate-700 px-2 py-1.5 font-mono-num" />
          </div>
          <div className="flex items-end">
            <button type="submit" disabled={btRunning} className="w-full py-2 rounded bg-[#D4AF37] text-[#080D15] font-bold disabled:opacity-50">
              {btRunning ? 'Running...' : 'Run Backtest'}
            </button>
          </div>
        </form>

        {/* Recent Backtest Runs Selector */}
        {backtests.length > 0 && (
          <div className="flex flex-wrap gap-2">
            {backtests.slice(0, 8).map((r) => (
              <button
                key={r.id}
                onClick={() => loadBacktestDetail(r.id)}
                className={`px-3 py-1.5 rounded-lg border text-left ${
                  selectedRun?.id === r.id
                    ? 'bg-[#D4AF37]/15 border-[#D4AF37] text-[#D4AF37]'
                    : 'bg-[#080D15] border-slate-800 text-[#94A3B8]'
                }`}
              >
                <span className="font-bold">#{r.id}</span> · {r.symbol} {r.timeframe} · {r.strategyCode}
              </button>
            ))}
          </div>
        )}

        {/* Selected Backtest Results */}
        {selectedRun && (
          <div className="space-y-3 rounded-lg bg-[#080D15] border border-slate-800 p-4">
            <div className="grid grid-cols-2 sm:grid-cols-6 gap-2.5">
              <div>
                <div className="text-[10px] text-[#94A3B8]">Total Trades</div>
                <div className="text-sm font-bold font-mono-num">{selectedRun.metricsJson.totalTrades ?? 0}</div>
              </div>
              <div>
                <div className="text-[10px] text-[#94A3B8]">Win Rate</div>
                <div className="text-sm font-bold font-mono-num text-[#10B981]">{selectedRun.metricsJson.winRatePct ?? 0}%</div>
              </div>
              <div>
                <div className="text-[10px] text-[#94A3B8]">Profit Factor</div>
                <div className="text-sm font-bold font-mono-num text-[#D4AF37]">{(selectedRun.metricsJson.profitFactor ?? 0) >= 99 ? '∞' : (selectedRun.metricsJson.profitFactor ?? 0)}</div>
              </div>
              <div>
                <div className="text-[10px] text-[#94A3B8]">Expectancy (R)</div>
                <div className="text-sm font-bold font-mono-num">{selectedRun.metricsJson.expectancyR ?? 0}R</div>
              </div>
              <div>
                <div className="text-[10px] text-[#94A3B8]">Max Drawdown</div>
                <div className="text-sm font-bold font-mono-num text-[#EF4444]">{selectedRun.metricsJson.maxDrawdownPct ?? 0}%</div>
              </div>
              <div>
                <div className="text-[10px] text-[#94A3B8]">Net Return</div>
                <div className="text-sm font-bold font-mono-num">${selectedRun.metricsJson.netPnlUsd ?? 0} ({selectedRun.metricsJson.netReturnPct ?? 0}%)</div>
              </div>
            </div>

            {selectedRun.metricsJson.inSample && selectedRun.metricsJson.outOfSample && (
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-2 border-t border-slate-800">
                <div className="rounded bg-[#111827] p-2.5">
                  <div className="font-bold text-[#F8FAFC] mb-1">Walk-Forward: In-Sample ({selectedRun.inSampleRatioPct}%)</div>
                  <div className="text-[#94A3B8] font-mono-num">
                    Trades: {selectedRun.metricsJson.inSample.totalTrades} · Win Rate: {selectedRun.metricsJson.inSample.winRatePct}% · PF: {(selectedRun.metricsJson.inSample.profitFactor ?? 0) >= 99 ? '∞' : selectedRun.metricsJson.inSample.profitFactor} · Exp: {selectedRun.metricsJson.inSample.expectancyR}R
                  </div>
                </div>
                <div className="rounded bg-[#111827] p-2.5">
                  <div className="font-bold text-[#38BDF8] mb-1">Walk-Forward: Out-of-Sample ({100 - selectedRun.inSampleRatioPct}%)</div>
                  <div className="text-[#94A3B8] font-mono-num">
                    Trades: {selectedRun.metricsJson.outOfSample.totalTrades} · Win Rate: {selectedRun.metricsJson.outOfSample.winRatePct}% · PF: {(selectedRun.metricsJson.outOfSample.profitFactor ?? 0) >= 99 ? '∞' : selectedRun.metricsJson.outOfSample.profitFactor} · Exp: {selectedRun.metricsJson.outOfSample.expectancyR}R
                  </div>
                </div>
              </div>
            )}

            {selectedRun.metricsJson.disclaimer && (
              <p className="text-[11px] text-[#94A3B8] italic">{selectedRun.metricsJson.disclaimer}</p>
            )}

            {selectedTrades.length > 0 && (
              <div className="max-h-56 overflow-y-auto border-t border-slate-800 pt-2">
                <table className="w-full text-left font-mono-num text-[11px]">
                  <thead className="text-[#94A3B8]">
                    <tr>
                      <th className="p-1.5">#</th>
                      <th className="p-1.5">Split</th>
                      <th className="p-1.5">Dir</th>
                      <th className="p-1.5">Entry / Exit</th>
                      <th className="p-1.5">Outcome</th>
                      <th className="p-1.5">R</th>
                      <th className="p-1.5">PnL ($)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-800/70">
                    {selectedTrades.slice(0, 40).map((t) => (
                      <tr key={t.tradeIndex}>
                        <td className="p-1.5">{t.tradeIndex}</td>
                        <td className="p-1.5">{t.sampleSplit}</td>
                        <td className="p-1.5">{t.direction}</td>
                        <td className="p-1.5">{t.entryPrice} → {t.exitPrice}</td>
                        <td className="p-1.5 uppercase">{t.outcome}</td>
                        <td className="p-1.5">{t.rMultiple}</td>
                        <td className={`p-1.5 ${Number(t.pnlUsd) >= 0 ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
                          ${t.pnlUsd}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
