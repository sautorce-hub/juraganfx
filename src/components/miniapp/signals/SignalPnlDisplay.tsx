import React from 'react';
import {
  formatSignalPnlText,
  formatSignedPctText,
  normalizeSignalUnit,
} from '../../../lib/signalMetrics.ts';

interface Props {
  value?: number | null;
  instrument?: string | null;
  pipUnit?: string | null;
  pct?: number | null;
  pipEquivalent?: number | null;
  size?: 'sm' | 'md' | 'lg';
  showPct?: boolean;
  showPipEquivalent?: boolean;
  unavailableLabel?: string;
}

export function getPnlSemanticColor(value?: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'text-slate-400';
  }
  if (value > 0.04) return 'text-[#10B981]';
  if (value < -0.04) return 'text-[#EF4444]';
  return 'text-sky-300';
}

export function SignalPnlDisplay({
  value,
  instrument,
  pipUnit,
  pct,
  pipEquivalent,
  size = 'md',
  showPct = true,
  showPipEquivalent = false,
  unavailableLabel = 'Unavailable',
}: Props) {
  const hasVal = value !== null && value !== undefined && Number.isFinite(value);
  const unit = normalizeSignalUnit(pipUnit, instrument);
  const text = hasVal ? formatSignalPnlText(value, instrument, unit) : unavailableLabel;
  const colorCls = getPnlSemanticColor(value);

  const sizeCls =
    size === 'lg'
      ? 'text-base sm:text-lg font-bold'
      : size === 'sm'
      ? 'text-xs font-semibold'
      : 'text-sm font-bold';

  return (
    <div className="inline-flex flex-col items-end font-mono-num tabular-nums leading-tight">
      <div className="inline-flex items-baseline gap-1.5 flex-wrap justify-end">
        <span className={`${sizeCls} ${colorCls}`}>{text}</span>
        {showPct && hasVal && pct !== null && pct !== undefined && Number.isFinite(pct) && (
          <span className="text-[11px] text-slate-400 font-medium">
            ({formatSignedPctText(pct)})
          </span>
        )}
      </div>
      {showPipEquivalent &&
        hasVal &&
        unit === 'points' &&
        pipEquivalent !== null &&
        pipEquivalent !== undefined &&
        Number.isFinite(pipEquivalent) && (
          <span className="text-[10px] text-slate-500 mt-0.5">
            {pipEquivalent > 0 ? '+' : ''}
            {pipEquivalent.toFixed(1)} pips
          </span>
        )}
    </div>
  );
}
