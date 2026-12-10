import React, { useEffect, useState } from 'react';
import { apiRequest } from '../../../lib/api.ts';

interface ChartCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume?: number;
}

interface Level {
  price: number;
  label: string;
  color: string;
}

interface Props {
  signalId: number;
  entry: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  decimals: number;
}

/** Compact price sparkline with entry/SL/TP level lines. Hides itself when no candles load. */
export function SignalSparkline({ signalId, entry, stopLoss, tp1, tp2, tp3, decimals }: Props) {
  const [closes, setCloses] = useState<number[] | null>(null);

  useEffect(() => {
    let cancelled = false;
    apiRequest<{ candles: ChartCandle[] }>(`/api/signals/${signalId}/chart`)
      .then((res) => {
        if (cancelled) return;
        const cs = (res.candles || []).map((c) => c.close).filter((v) => Number.isFinite(v)).slice(-48);
        setCloses(cs.length >= 5 ? cs : null);
      })
      .catch(() => {
        if (!cancelled) setCloses(null);
      });
    return () => {
      cancelled = true;
    };
  }, [signalId]);

  if (!closes) return null;

  const levels: Level[] = [];
  if (entry !== null) levels.push({ price: entry, label: 'ENTRY', color: '#D4AF37' });
  if (stopLoss !== null) levels.push({ price: stopLoss, label: 'SL', color: '#EF4444' });
  if (tp1 !== null) levels.push({ price: tp1, label: 'TP1', color: '#10B981' });
  if (tp2 !== null) levels.push({ price: tp2, label: 'TP2', color: '#34D399' });
  if (tp3 !== null) levels.push({ price: tp3, label: 'TP3', color: '#38BDF8' });

  const W = 320;
  const H = 56;
  const padL = 4;
  const padR = 40;
  const padT = 4;
  const padB = 4;
  const all = [...closes, ...levels.map((l) => l.price)];
  let min = Math.min(...all);
  let max = Math.max(...all);
  if (min === max) {
    max = min + 1;
  }
  const pad = (max - min) * 0.08 || 1;
  min -= pad;
  max += pad;
  const span = max - min || 1;
  const x = (i: number) => padL + (closes.length === 1 ? W / 2 : (i / (closes.length - 1)) * (W - padL - padR));
  const y = (v: number) => padT + (1 - (v - min) / span) * (H - padT - padB);
  const line = closes.map((c, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(c).toFixed(1)}`).join(' ');
  const last = closes[closes.length - 1];
  const first = closes[0];
  const stroke = last >= first ? '#10B981' : '#EF4444';

  return (
    <div className="rounded-xl bg-[#0B111C] border border-slate-800/70 px-2 pt-1.5 pb-1 overflow-hidden" aria-hidden="true">
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" className="w-full block" style={{ height: H }}>
        {levels.map((l) => (
          <g key={l.label}>
            <line
              x1={padL}
              x2={W - padR}
              y1={y(l.price)}
              y2={y(l.price)}
              stroke={l.color}
              strokeWidth="1"
              strokeDasharray="4 3"
              strokeOpacity="0.75"
              vectorEffect="non-scaling-stroke"
            />
            <text x={W - padR + 4} y={y(l.price) + 3} fontSize="8.5" fontWeight="700" fill={l.color} fontFamily="monospace">
              {l.label}
            </text>
          </g>
        ))}
        <path d={line} fill="none" stroke={stroke} strokeWidth="1.5" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
        <circle cx={x(closes.length - 1)} cy={y(last)} r="3" fill={stroke} stroke="#0B111C" strokeWidth="1.25" />
      </svg>
      <div className="flex justify-between text-[9px] font-mono-num text-slate-500 px-0.5 pb-0.5">
        <span>
          {levels.map((l) => `${l.label} ${l.price.toFixed(decimals)}`).join(' · ')}
        </span>
      </div>
    </div>
  );
}
