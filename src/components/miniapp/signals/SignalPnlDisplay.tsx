import React from 'react';
import { formatSignalPnlText, formatSignedPctText } from '../../../lib/signalMetrics.ts';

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
    return 'text-[#B8A99A]';
  }
  if (value > 0.04) return 'text-[#10B981]';
  if (value < -0.04) return 'text-[#EF4444]';
  return 'text-orange-300';
}

export function SignalPnlDisplay({
  value,
  instrument,
  pct,
  size = 'md',
  showPct = true,
  unavailableLabel = 'Unavailable',
}: Props) {
  const hasVal = value !== null && value !== undefined && Number.isFinite(value);
  const text = hasVal ? formatSignalPnlText(value, instrument, 'pips') : unavailableLabel;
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
          <span className="text-[11px] text-[#B8A99A] font-medium">
            ({formatSignedPctText(pct)})
          </span>
        )}
      </div>
    </div>
  );
}
