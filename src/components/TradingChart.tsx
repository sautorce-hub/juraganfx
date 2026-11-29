import React, { useEffect, useRef } from 'react';
import {
  AreaSeries,
  CandlestickSeries,
  ColorType,
  createChart,
  LineStyle,
  Time,
} from 'lightweight-charts';

interface PriceLineOverlay {
  price: number;
  color: string;
  title: string;
  dashed?: boolean;
}

interface Props {
  symbol: string;
  series?: Array<{ time: string; value: number }>;
  candles?: Array<{ time: number; open: number; high: number; low: number; close: number }>;
  priceLines?: PriceLineOverlay[];
  available: boolean;
  source: string;
  reason?: string;
  height?: number;
}

export function TradingChart({
  symbol,
  series = [],
  candles = [],
  priceLines = [],
  available,
  source,
  reason,
  height = 240,
}: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const hasData = candles.length > 0 || series.length > 0;

  useEffect(() => {
    if (!available || !hasData || !containerRef.current) return;

    const el = containerRef.current;
    const chart = createChart(el, {
      width: el.clientWidth,
      height,
      layout: {
        background: { type: ColorType.Solid, color: '#0B111C' },
        textColor: '#94A3B8',
      },
      grid: {
        vertLines: { color: 'rgba(148, 163, 184, 0.08)' },
        horzLines: { color: 'rgba(148, 163, 184, 0.08)' },
      },
      rightPriceScale: {
        borderColor: 'rgba(148, 163, 184, 0.15)',
      },
      timeScale: {
        borderColor: 'rgba(148, 163, 184, 0.15)',
        timeVisible: candles.length > 0,
      },
    });

    if (candles.length > 0) {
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
    } else if (series.length > 0) {
      const areaSeries = chart.addSeries(AreaSeries, {
        lineColor: '#D4AF37',
        topColor: 'rgba(212, 175, 55, 0.28)',
        bottomColor: 'rgba(212, 175, 55, 0.01)',
        lineWidth: 2,
      });
      areaSeries.setData(series);
    }

    chart.timeScale().fitContent();

    const ro = new ResizeObserver(() => {
      if (containerRef.current) {
        chart.applyOptions({ width: containerRef.current.clientWidth });
      }
    });
    ro.observe(el);

    return () => {
      ro.disconnect();
      chart.remove();
    };
  }, [available, hasData, series, candles, priceLines, height]);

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
    <div className="rounded-xl bg-[#0B111C] border border-slate-800 overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800/80 text-xs">
        <span className="font-semibold text-[#F8FAFC]">{symbol}</span>
        <span className="text-[#94A3B8]">{source}</span>
      </div>
      <div ref={containerRef} style={{ height }} className="w-full" />
    </div>
  );
}
