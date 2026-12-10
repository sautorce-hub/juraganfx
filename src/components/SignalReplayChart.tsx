import React from 'react';

export interface ReplaySignalData {
  id: number;
  instrument: string;
  direction: string;
  timeframe: string;
  status: string;
  realizedPips: number | null;
  publishedAt: string;
  closedAt: string;
  entryMin: number | null;
  entryMax: number | null;
  stopLoss: number | null;
  tp1: number | null;
  tp2: number | null;
  tp3: number | null;
  exitPrice: number | null;
}

export interface ReplayCandle {
  time: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

const W = 320;
const H = 170;
const PAD_L = 6;
const PAD_R = 44;
const PAD_T = 10;
const PAD_B = 18;

export function SignalReplayChart({
  signal,
  candles,
  decimals = 2,
}: {
  signal: ReplaySignalData;
  candles: ReplayCandle[];
  decimals?: number;
}) {
  if (candles.length < 5) {
    return (
      <div className="rounded-xl bg-[#0B111C] border border-slate-800/70 px-3 py-6 text-center text-[11px] text-slate-400">
        Data candle untuk replay belum cukup.
      </div>
    );
  }
  const levels: Array<{ price: number; label: string; color: string; dashed?: boolean }> = [];
  if (signal.entryMin !== null && signal.entryMax !== null) {
    levels.push({ price: (signal.entryMin + signal.entryMax) / 2, label: 'ENTRY', color: '#D4AF37' });
  } else if (signal.entryMin !== null) {
    levels.push({ price: signal.entryMin, label: 'ENTRY', color: '#D4AF37' });
  }
  if (signal.stopLoss !== null) levels.push({ price: signal.stopLoss, label: 'SL', color: '#EF4444' });
  if (signal.tp1 !== null) levels.push({ price: signal.tp1, label: 'TP1', color: '#10B981' });
  if (signal.tp2 !== null) levels.push({ price: signal.tp2, label: 'TP2', color: '#34D399', dashed: true });
  if (signal.tp3 !== null) levels.push({ price: signal.tp3, label: 'TP3', color: '#38BDF8', dashed: true });

  const allPrices = [
    ...candles.flatMap((c) => [c.high, c.low]),
    ...levels.map((l) => l.price),
    ...(signal.exitPrice !== null ? [signal.exitPrice] : []),
  ];
  let lo = Math.min(...allPrices);
  let hi = Math.max(...allPrices);
  const span = hi - lo || 1;
  lo -= span * 0.06;
  hi += span * 0.06;
  const plotW = W - PAD_L - PAD_R;
  const plotH = H - PAD_T - PAD_B;
  const y = (p: number) => PAD_T + ((hi - p) / (hi - lo)) * plotH;
  const slot = plotW / candles.length;
  const bodyW = Math.max(1.5, slot * 0.6);
  const x = (i: number) => PAD_L + i * slot + slot / 2;

  const publishedMs = new Date(signal.publishedAt).getTime();
  const closedMs = new Date(signal.closedAt).getTime();
  const publishedIdx = candles.findIndex((c) => c.time * 1000 >= publishedMs);
  const closedIdx = candles.findIndex((c) => c.time * 1000 >= closedMs);
  const exitIdx = closedIdx >= 0 ? closedIdx : candles.length - 1;

  const fmtDate = (ms: number) =>
    new Date(ms).toLocaleDateString('id-ID', { day: 'numeric', month: 'short' }) +
    ' ' +
    new Date(ms).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' });

  return (
    <div className="space-y-1.5">
      <svg viewBox={'0 0 ' + W + ' ' + H} className="w-full" role="img" aria-label={'Replay ' + signal.instrument + ' ' + signal.direction}>
        {levels.map((l) => (
          <g key={l.label}>
            <line
              x1={PAD_L}
              x2={W - PAD_R}
              y1={y(l.price)}
              y2={y(l.price)}
              stroke={l.color}
              strokeWidth="1"
              strokeDasharray={l.dashed ? '3 3' : undefined}
              opacity="0.85"
            />
            <text x={W - PAD_R + 4} y={y(l.price) + 3} fontSize="8" fill={l.color} fontFamily="monospace">
              {l.label} {l.price.toFixed(decimals)}
            </text>
          </g>
        ))}
        {publishedIdx >= 0 && (
          <line x1={x(publishedIdx)} x2={x(publishedIdx)} y1={PAD_T} y2={H - PAD_B} stroke="#F8FAFC" strokeWidth="1" strokeDasharray="2 3" opacity="0.5" />
        )}
        {candles.map((c, i) => {
          const up = c.close >= c.open;
          const color = up ? '#10B981' : '#EF4444';
          const top = Math.min(c.open, c.close);
          const hgt = Math.max(1, Math.abs(c.close - c.open) * (plotH / (hi - lo)));
          return (
            <g key={c.time}>
              <line x1={x(i)} x2={x(i)} y1={y(c.high)} y2={y(c.low)} stroke={color} strokeWidth="1" opacity="0.9" />
              <rect x={x(i) - bodyW / 2} y={y(top)} width={bodyW} height={hgt} fill={color} />
            </g>
          );
        })}
        <circle
          cx={x(exitIdx)}
          cy={y(signal.exitPrice ?? candles[exitIdx].close)}
          r="4"
          fill="#F8FAFC"
          stroke="#D4AF37"
          strokeWidth="2"
        />
        <text x={PAD_L} y={H - 5} fontSize="8" fill="#64748B" fontFamily="monospace">
          {fmtDate(candles[0].time * 1000)}
        </text>
        <text x={W - PAD_R} y={H - 5} fontSize="8" fill="#64748B" fontFamily="monospace" textAnchor="end">
          {fmtDate(candles[candles.length - 1].time * 1000)}
        </text>
      </svg>
      <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] font-mono-num tabular-nums text-slate-400">
        {levels.map((l) => (
          <span key={l.label}>
            <span style={{ color: l.color }}>{l.label}</span> {l.price.toFixed(decimals)}
          </span>
        ))}
        <span>
          <span className="text-slate-200">Exit</span>{' '}
          {(signal.exitPrice ?? candles[exitIdx].close).toFixed(decimals)}
        </span>
      </div>
    </div>
  );
}
