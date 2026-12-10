import React, { useId } from 'react';

export interface EquityPoint {
  at: string;
  value: number;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) return '';
  return d.toLocaleDateString('id-ID', { day: 'numeric', month: 'short' });
}

/** Compact cumulative-pips area chart. No data (fewer than 2 points) renders nothing. */
export function EquityCurveChart({ points, height = 120 }: { points: EquityPoint[]; height?: number }) {
  const gid = useId().replace(/[^a-zA-Z0-9]/g, '');
  if (points.length < 2) return null;
  const W = 320;
  const H = 100;
  const padL = 6;
  const padR = 6;
  const padT = 12;
  const padB = 18;
  const values = points.map((p) => p.value);
  const min = Math.min(0, ...values);
  const max = Math.max(0, ...values);
  const span = max - min || 1;
  const x = (i: number) => padL + (i / (points.length - 1)) * (W - padL - padR);
  const y = (v: number) => padT + (1 - (v - min) / span) * (H - padT - padB);
  const line = points.map((p, i) => `${i === 0 ? 'M' : 'L'}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(' ');
  const area = `${line} L${x(points.length - 1).toFixed(1)},${y(0).toFixed(1)} L${x(0).toFixed(1)},${y(0).toFixed(1)} Z`;
  const last = points[points.length - 1];
  const positive = last.value >= 0;
  return (
    <svg
      viewBox={`0 0 ${W} ${H}`}
      preserveAspectRatio="none"
      className="w-full block"
      style={{ height }}
      role="img"
      aria-label="Kurva pips kumulatif"
    >
      <defs>
        <linearGradient id={`eq-${gid}`} x1="0" y1="0" x2="0" y2="1">
          <stop offset="0%" stopColor="#E5B95C" stopOpacity="0.35" />
          <stop offset="100%" stopColor="#E5B95C" stopOpacity="0.02" />
        </linearGradient>
      </defs>
      <line x1={padL} x2={W - padR} y1={y(0)} y2={y(0)} stroke="#334155" strokeWidth="1" strokeDasharray="3 3" vectorEffect="non-scaling-stroke" />
      <path d={area} fill={`url(#eq-${gid})`} />
      <path d={line} fill="none" stroke="#E5B95C" strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      <circle cx={x(points.length - 1)} cy={y(last.value)} r="3.5" fill={positive ? '#10B981' : '#EF4444'} stroke="#07080B" strokeWidth="1.5" />
      <text x={padL} y={H - 4} fontSize="9" fill="#64748B" fontFamily="monospace">
        {fmtDate(points[0].at)}
      </text>
      <text x={W - padR} y={H - 4} fontSize="9" fill="#64748B" fontFamily="monospace" textAnchor="end">
        {fmtDate(last.at)}
      </text>
      <text x={W - padR} y={11} fontSize="10" fontWeight="700" fill={positive ? '#10B981' : '#EF4444'} fontFamily="monospace" textAnchor="end">
        {positive ? '+' : ''}
        {last.value.toFixed(0)} pips
      </text>
    </svg>
  );
}
