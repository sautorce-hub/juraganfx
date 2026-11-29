import React, { useCallback, useEffect, useState } from 'react';
import { ArrowRight, RefreshCw, TrendingDown, TrendingUp } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { TradingChart } from '../TradingChart.tsx';

type XauTimeframe = 'M5' | 'M15' | 'M30' | 'H1' | 'H4' | 'D1';

interface XauChartResponse {
  symbol: string;
  timeframe: XauTimeframe;
  available: boolean;
  source: string;
  reason?: string;
  price: string | null;
  changePct24h: string | null;
  high24h: string | null;
  low24h: string | null;
  updatedAt: string;
  candles: Array<{
    time: number;
    open: number;
    high: number;
    low: number;
    close: number;
  }>;
}

const TIMEFRAMES: XauTimeframe[] = ['M5', 'M15', 'M30', 'H1', 'H4', 'D1'];

export function XauRealtimeChartSection({
  onLaunchWebApp,
  lang = 'id',
}: {
  onLaunchWebApp: () => void;
  lang?: Lang;
}) {
  const isEn = lang === 'en';
  const [timeframe, setTimeframe] = useState<XauTimeframe>('M15');
  const [chartData, setChartData] = useState<XauChartResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [refreshing, setRefreshing] = useState<boolean>(false);

  const loadChart = useCallback(
    async (tf: XauTimeframe, isManual = false) => {
      if (isManual) setRefreshing(true);
      try {
        const res = await apiRequest<XauChartResponse>(
          `/api/public/xau-chart?timeframe=${tf}`,
          { authMode: 'none' }
        );
        setChartData(res);
      } catch {
        // Keep last valid snapshot if transient network glitch
      } finally {
        setLoading(false);
        setRefreshing(false);
      }
    },
    []
  );

  useEffect(() => {
    setLoading(true);
    loadChart(timeframe);
    const id = window.setInterval(() => {
      loadChart(timeframe);
    }, 10_000);
    return () => window.clearInterval(id);
  }, [timeframe, loadChart]);

  const changeNum = chartData?.changePct24h ? Number(chartData.changePct24h) : null;
  const isPositive = changeNum !== null ? changeNum >= 0 : true;

  return (
    <section
      id="xau-chart"
      className="border-t border-white/[0.07] bg-[#07080B] py-14 sm:py-20"
    >
      <div className="max-w-6xl mx-auto px-4 sm:px-6 space-y-6">
        <div className="flex flex-col md:flex-row md:items-end justify-between gap-4">
          <div className="max-w-2xl space-y-2">
            <div className="inline-flex items-center gap-2 text-xs font-medium text-[#E5B95C]">
              <span
                aria-hidden="true"
                className="w-2 h-2 rounded-full bg-emerald-400 animate-pulse jfx-live-dot"
              />
              <span>Live Market Terminal · XAU/USD</span>
            </div>
            <h2
              className="text-2xl sm:text-3xl font-bold tracking-tight text-[#F8FAFC]"
              style={{ textWrap: 'balance' }}
            >
              {isEn ? 'Real-Time XAU/USD Chart' : 'Chart XAU/USD Real-Time'}
            </h2>
          </div>

          <p className="text-xs sm:text-sm text-slate-400 max-w-md">
            {isEn
              ? 'Monitor live spot gold price action across multiple timeframes with automatic 10-second candlestick updates.'
              : 'Pantau pergerakan harga emas spot secara langsung lintas timeframe dengan pembaruan candlestick otomatis setiap 10 detik.'}
          </p>
        </div>

        <div className="rounded-2xl bg-[#0D1017] border border-white/[0.07] p-4 sm:p-6 space-y-5">
          {/* Top Market Strip & Controls */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4 pb-4 border-b border-white/[0.07]">
            {/* Price & 24h Range */}
            <div className="flex flex-wrap items-center gap-x-6 gap-y-3">
              <div>
                <div className="text-[11px] text-slate-400">XAU/USD Spot</div>
                <div className="flex items-baseline gap-2.5 mt-0.5">
                  <span className="font-mono-num text-2xl sm:text-3xl font-extrabold text-[#F9ECC4]">
                    {chartData?.price ? `$${Number(chartData.price).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}` : '--'}
                  </span>
                  {changeNum !== null && (
                    <span
                      className={`inline-flex items-center gap-1 font-mono-num text-xs font-semibold ${
                        isPositive ? 'text-emerald-400' : 'text-rose-400'
                      }`}
                    >
                      {isPositive ? (
                        <TrendingUp className="w-3.5 h-3.5" />
                      ) : (
                        <TrendingDown className="w-3.5 h-3.5" />
                      )}
                      {isPositive ? '+' : ''}
                      {changeNum.toFixed(2)}%
                    </span>
                  )}
                </div>
              </div>

              <div className="flex items-center gap-5 text-xs border-l border-white/[0.07] pl-5">
                <div>
                  <div className="text-slate-400">24h High</div>
                  <div className="font-mono-num font-semibold text-[#F8FAFC] mt-0.5">
                    {chartData?.high24h ? `$${Number(chartData.high24h).toFixed(2)}` : '--'}
                  </div>
                </div>
                <div>
                  <div className="text-slate-400">24h Low</div>
                  <div className="font-mono-num font-semibold text-[#F8FAFC] mt-0.5">
                    {chartData?.low24h ? `$${Number(chartData.low24h).toFixed(2)}` : '--'}
                  </div>
                </div>
              </div>
            </div>

            {/* Timeframe Selector & Refresh */}
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex items-center gap-1 p-1 rounded-xl bg-[#07080B] border border-white/[0.07]">
                {TIMEFRAMES.map((tf) => (
                  <button
                    key={tf}
                    type="button"
                    onClick={() => setTimeframe(tf)}
                    className={`min-h-[34px] px-2.5 py-1 rounded-lg font-mono-num text-xs font-semibold transition-colors whitespace-nowrap ${
                      timeframe === tf
                        ? 'bg-[#E5B95C] text-[#07080B]'
                        : 'text-slate-400 hover:text-white'
                    }`}
                  >
                    {tf}
                  </button>
                ))}
              </div>

              <button
                type="button"
                onClick={() => loadChart(timeframe, true)}
                aria-label={isEn ? 'Reload XAU/USD chart' : 'Muat ulang chart XAU/USD'}
                className="min-h-[40px] px-3 py-2 rounded-xl bg-[#131722] border border-white/[0.08] text-xs font-medium text-slate-300 hover:text-white hover:border-[#E5B95C]/45 transition-colors inline-flex items-center gap-1.5 whitespace-nowrap"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin text-[#E5B95C]' : ''}`} />
                <span className="hidden sm:inline">Sync</span>
              </button>
            </div>
          </div>

          {/* Chart Viewport */}
          {loading && !chartData ? (
            <div className="h-[340px] rounded-xl bg-[#0B111C] border border-white/[0.06] jfx-skeleton flex items-center justify-center text-xs text-slate-400">
              {isEn ? 'Connecting XAU/USD candlestick feed...' : 'Menghubungkan feed candlestick XAU/USD...'}
            </div>
          ) : (
            <TradingChart
              symbol={`XAU/USD · ${timeframe}`}
              candles={chartData?.candles || []}
              available={Boolean(chartData?.available)}
              source={chartData?.source || 'Unavailable'}
              reason={chartData?.reason}
              height={340}
            />
          )}

          {/* Bottom Action Strip */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pt-1 text-xs text-slate-400">
            <span>
              {chartData?.updatedAt
                ? isEn
                  ? `Last updated: ${new Date(chartData.updatedAt).toLocaleTimeString('en-US')} · Auto-refresh 10s`
                  : `Pembaruan terakhir: ${new Date(chartData.updatedAt).toLocaleTimeString('id-ID')} WIB · Auto-refresh 10 detik`
                : isEn
                ? 'Auto-refreshes every 10 seconds'
                : 'Pembaruan otomatis setiap 10 detik'}
            </span>
            <button
              type="button"
              onClick={onLaunchWebApp}
              className="inline-flex items-center gap-1.5 text-xs font-semibold text-[#E5B95C] hover:text-[#F9ECC4] transition-colors whitespace-nowrap"
            >
              <span>
                {isEn
                  ? 'Open Full Scanner & Signals in Mini App'
                  : 'Buka Scanner & Sinyal Lengkap di Mini App'}
              </span>
              <ArrowRight className="w-3.5 h-3.5" />
            </button>
          </div>
        </div>
      </div>
    </section>
  );
}
