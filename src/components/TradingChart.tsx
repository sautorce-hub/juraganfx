import React, { useEffect, useRef, useState } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  HistogramSeries,
  LineSeries,
  LineStyle,
  Time,
} from 'lightweight-charts';
import { formatSignalTimeWib } from '../lib/signalMetrics.ts';

export interface PriceLineOverlay {
  price: number;
  color: string;
  title: string;
  dashed?: boolean;
}

export interface LineSeriesOverlay {
  id: string;
  label: string;
  color: string;
  lineWidth?: number;
  dashed?: boolean;
  data: Array<{ time: number; value: number }>;
}

export interface CandlePoint {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

interface Props {
  symbol: string;
  decimals?: number;
  series?: Array<{ time: string; value: number }>;
  candles?: CandlePoint[];
  priceLines?: PriceLineOverlay[];
  lineOverlays?: LineSeriesOverlay[];
  showVolume?: boolean;
  available: boolean;
  source: string;
  reason?: string;
  lastUpdatedAt?: string | null;
  height?: number;
}

export function TradingChart({
  symbol,
  decimals = 2,
  series = [],
  candles = [],
  priceLines = [],
  lineOverlays = [],
  showVolume = true,
  available,
  source,
  reason,
  lastUpdatedAt,
  height = 290,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hasData = candles.length > 0 || series.length > 0;
  const [hoveredCandle, setHoveredCandle] = useState<CandlePoint | null>(null);

  const latestCandle = candles.length > 0 ? candles[candles.length - 1] : null;
  const activeCandle = hoveredCandle || latestCandle;

  useEffect(() => {
    setHoveredCandle(null);
  }, [symbol, candles]);

  useEffect(() => {
    if (!available || !hasData || !containerRef.current) return;

    const el = containerRef.current;
    let disposed = false;
    let lastWidth = Math.max(0, Math.round(el.clientWidth || el.getBoundingClientRect().width));
    const initialWidth =
      lastWidth > 0
        ? lastWidth
        : Math.max(280, Math.round(el.parentElement?.clientWidth || window.innerWidth - 32));

    const chart = createChart(el, {
      width: initialWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: '#0B111C' },
        textColor: '#94A3B8',
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.07)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.07)' },
      },
      crosshair: {
        vertLine: { color: 'rgba(212, 175, 55, 0.35)', labelBackgroundColor: '#1E293B' },
        horzLine: { color: 'rgba(212, 175, 55, 0.35)', labelBackgroundColor: '#1E293B' },
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.16)',
        scaleMargins: {
          top: 0.08,
          bottom: showVolume ? 0.22 : 0.08,
        },
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.16)',
        timeVisible: candles.length > 0,
      },
      localization: {
        priceFormatter: (p: number) => p.toFixed(Math.min(Math.max(decimals, 2), 5)),
      },
    });

    if (candles.length > 0) {
      const candleMap = new Map<number, CandlePoint>();
      for (const c of candles) candleMap.set(c.time, c);

      const candleSeries = chart.addSeries(CandlestickSeries, {
        upColor: '#10B981',
        downColor: '#EF4444',
        borderVisible: false,
        wickUpColor: '#10B981',
        wickDownColor: '#EF4444',
      });
      candleSeries.setData(
        candles.map((c) => ({
          time: c.time as Time,
          open: c.open,
          high: c.high,
          low: c.low,
          close: c.close,
        }))
      );

      if (showVolume && candles.some((c) => typeof c.volume === 'number' && c.volume > 0)) {
        const volSeries = chart.addSeries(HistogramSeries, {
          priceFormat: { type: 'volume' },
          priceScaleId: 'vol',
        });
        chart.priceScale('vol').applyOptions({
          scaleMargins: { top: 0.82, bottom: 0 },
          borderVisible: false,
        });
        volSeries.setData(
          candles.map((c) => ({
            time: c.time as Time,
            value: Number(c.volume || 0),
            color: c.close >= c.open ? 'rgba(16, 185, 129, 0.28)' : 'rgba(239, 68, 68, 0.28)',
          }))
        );
      }

      for (const overlay of lineOverlays) {
        if (!overlay.data || overlay.data.length === 0) continue;
        const line = chart.addSeries(LineSeries, {
          color: overlay.color,
          lineWidth: (overlay.lineWidth || 1) as 1 | 2 | 3 | 4,
          lineStyle: overlay.dashed ? LineStyle.Dashed : LineStyle.Solid,
          priceLineVisible: false,
          lastValueVisible: false,
          crosshairMarkerVisible: false,
        });
        line.setData(
          overlay.data.map((pt) => ({
            time: pt.time as Time,
            value: pt.value,
          }))
        );
      }

      for (const line of priceLines) {
        if (Number.isFinite(line.price) && line.price > 0) {
          candleSeries.createPriceLine({
            price: line.price,
            color: line.color,
            lineWidth: 1,
            lineStyle: line.dashed ? LineStyle.Dashed : LineStyle.Solid,
            axisLabelVisible: true,
            title: line.title,
          });
        }
      }

      chart.subscribeCrosshairMove((param) => {
        if (!param.time || typeof param.time !== 'number') {
          setHoveredCandle(null);
          return;
        }
        const match = candleMap.get(param.time);
        setHoveredCandle(match || null);
      });
    } else if (series.length > 0) {
      const areaSeries = chart.addSeries(AreaSeries, {
        lineColor: '#D4AF37',
        topColor: 'rgba(212, 175, 55, 0.28)',
        bottomColor: 'rgba(212, 175, 55, 0.01)',
        lineWidth: 2,
      });
      areaSeries.setData(series);
    }

    const syncChartLayout = (forceFit = false) => {
      if (disposed || !containerRef.current) return;
      const measured = Math.round(
        containerRef.current.clientWidth || containerRef.current.getBoundingClientRect().width
      );
      if (measured > 0) {
        const shouldFit = forceFit || lastWidth === 0 || Math.abs(measured - lastWidth) > 2;
        if (shouldFit || measured !== lastWidth) {
          lastWidth = measured;
          chart.resize(measured, height);
          if (shouldFit) {
            chart.timeScale().fitContent();
          }
        }
      }
    };

    const handleWindowResize = () => syncChartLayout(true);
    window.addEventListener('resize', handleWindowResize);

    chart.timeScale().fitContent();
    const rafId = window.requestAnimationFrame(() => syncChartLayout(true));
    const settleTimer1 = window.setTimeout(() => syncChartLayout(true), 60);
    const settleTimer2 = window.setTimeout(() => syncChartLayout(true), 220);

    const ro = new ResizeObserver(() => {
      syncChartLayout(false);
    });
    ro.observe(el);

    return () => {
      disposed = true;
      window.removeEventListener('resize', handleWindowResize);
      window.cancelAnimationFrame(rafId);
      window.clearTimeout(settleTimer1);
      window.clearTimeout(settleTimer2);
      ro.disconnect();
      chart.remove();
    };
  }, [available, hasData, series, candles, priceLines, lineOverlays, showVolume, decimals, height]);

  if (!available || !hasData) {
    return (
      <div
        style={{ height }}
        className="rounded-xl bg-[#0B111C] border border-slate-800 flex flex-col items-center justify-center p-6 text-center"
      >
        <p className="text-sm font-semibold text-[#F8FAFC]">{symbol} Chart Unavailable</p>
        <p className="text-xs text-[#94A3B8] mt-1 max-w-sm">
          {reason || 'Verified market chart feed is not configured or no historical candles synced yet.'}
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl bg-[#0B111C] border border-slate-800 overflow-hidden w-full min-w-0">
      <div className="flex flex-col gap-1.5 px-3.5 py-2.5 border-b border-slate-800/80 text-xs">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-3 flex-wrap">
            <span className="font-bold text-[#F8FAFC]">{symbol}</span>
            {lineOverlays.length > 0 && (
              <div className="flex items-center gap-2.5 flex-wrap text-[11px] font-mono-num">
                {lineOverlays.map((ov) => (
                  <span key={ov.id} className="inline-flex items-center gap-1 text-[#CBD5E1]">
                    <span className="w-2.5 h-0.5 inline-block" style={{ backgroundColor: ov.color }} />
                    <span>{ov.label}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
          <div className="text-[11px] text-[#94A3B8] font-mono-num tabular-nums">
            {source}
            {lastUpdatedAt ? ` · ${formatSignalTimeWib(lastUpdatedAt)}` : ''}
          </div>
        </div>
        {activeCandle && (
          <div className="grid grid-cols-5 gap-2 text-[11px] font-mono-num tabular-nums text-[#94A3B8]">
            <span>
              O <strong className="text-[#F8FAFC]">{activeCandle.open.toFixed(decimals)}</strong>
            </span>
            <span>
              H <strong className="text-[#10B981]">{activeCandle.high.toFixed(decimals)}</strong>
            </span>
            <span>
              L <strong className="text-[#EF4444]">{activeCandle.low.toFixed(decimals)}</strong>
            </span>
            <span>
              C{' '}
              <strong className={activeCandle.close >= activeCandle.open ? 'text-[#10B981]' : 'text-[#EF4444]'}>
                {activeCandle.close.toFixed(decimals)}
              </strong>
            </span>
            <span>
              Vol{' '}
              <strong className="text-[#CBD5E1]">
                {activeCandle.volume && activeCandle.volume > 0
                  ? Math.round(activeCandle.volume).toLocaleString()
                  : '—'}
              </strong>
            </span>
          </div>
        )}
      </div>
      <div ref={containerRef} style={{ height, minHeight: height }} className="w-full min-w-0 relative" />
    </div>
  );
}
