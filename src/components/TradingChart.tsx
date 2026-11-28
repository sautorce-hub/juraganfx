import React, { useEffect, useRef } from 'react';
import { AreaSeries, ColorType, createChart } from 'lightweight-charts';

interface Props {
  symbol: string;
  series: Array<{ time: string; value: number }>;
  available: boolean;
  source: string;
  reason?: string;
}

export function TradingChart({ symbol, series, available, source, reason }: Props) {
  const containerRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!available || series.length === 0 || !containerRef.current) return;

    const el = containerRef.current;
    const chart = createChart(el, {
      width: el.clientWidth,
      height: 240,
      layout: {
        background: { type: ColorType.Solid, color: '#111827' },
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
      },
    });

    const areaSeries = chart.addSeries(AreaSeries, {
      lineColor: '#D4AF37',
      topColor: 'rgba(212, 175, 55, 0.28)',
      bottomColor: 'rgba(212, 175, 55, 0.01)',
      lineWidth: 2,
    });

    areaSeries.setData(series);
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
  }, [available, series]);

  if (!available || series.length === 0) {
    return (
      <div className="h-[240px] rounded-xl bg-[#111827] border border-slate-800 flex flex-col items-center justify-center p-6 text-center">
        <p className="text-sm font-semibold text-[#F8FAFC]">{symbol} Chart Unavailable</p>
        <p className="text-xs text-[#94A3B8] mt-1 max-w-sm">
          {reason || 'Verified market chart feed is not configured or temporarily unreachable.'}
        </p>
      </div>
    );
  }

  return (
    <div className="rounded-xl bg-[#111827] border border-slate-800 overflow-hidden">
      <div className="flex items-center justify-between px-4 py-2.5 border-b border-slate-800/80 text-xs">
        <span className="font-semibold text-[#F8FAFC]">{symbol}</span>
        <span className="text-[#94A3B8]">{source}</span>
      </div>
      <div ref={containerRef} className="w-full h-[240px]" />
    </div>
  );
}
