import React from 'react';

interface Props {
  status: string;
  displayStatus?: string | null;
  closedAt?: string | null;
  beActive?: boolean;
  realizedR?: string | null;
  compact?: boolean;
}

export function resolveSignalBadgeMeta(props: Props): {
  label: string;
  cls: string;
  dotCls: string;
} {
  const { status, displayStatus, closedAt, beActive, realizedR } = props;
  const explicit = (displayStatus || '').trim().toUpperCase();

  let label = explicit;
  if (!label) {
    if (closedAt && ['active', 'pending_entry', 'be_active'].includes(status)) {
      const r = realizedR !== null && realizedR !== undefined ? Number(realizedR) : null;
      if (r !== null && r > 0) label = 'TP HIT';
      else if (r !== null && r < 0) label = 'SL HIT';
      else if (r === 0) label = 'BE CLOSED';
      else label = 'CLOSED';
    } else {
      switch (status) {
        case 'tp3_reached':
          label = 'TP HIT';
          break;
        case 'tp2_reached':
          label = closedAt ? 'TP HIT' : 'TP2';
          break;
        case 'tp1_reached':
          label = closedAt ? 'TP HIT' : 'TP1';
          break;
        case 'sl_reached':
          label = 'SL HIT';
          break;
        case 'break_even':
          label = 'BE CLOSED';
          break;
        case 'be_active':
          label = 'BE ACTIVE';
          break;
        case 'expired':
          label = 'EXPIRED';
          break;
        case 'pending_entry':
          label = 'PENDING';
          break;
        case 'outcome_uncertain':
          label = 'UNCERTAIN';
          break;
        case 'cancelled':
        case 'invalidated':
          label = 'CANCELLED';
          break;
        case 'closed': {
          const r = realizedR !== null && realizedR !== undefined ? Number(realizedR) : null;
          if (r === 0) label = 'BE CLOSED';
          else if (r !== null && r > 0) label = 'TP HIT';
          else if (r !== null && r < 0) label = 'SL HIT';
          else label = 'CLOSED';
          break;
        }
        case 'active':
          label = beActive ? 'BE ACTIVE' : 'RUNNING';
          break;
        default:
          label = status.toUpperCase();
      }
    }
  }

  // Name the exact target that was hit: a closed tp3_reached signal closed
  // at TP3, not "TP" in general, so the history row states which level the
  // exit price belongs to. Server displayStatus stays 'TP HIT'.
  if (label === 'TP HIT') {
    if (status === 'tp3_reached') label = 'TP3 HIT';
    else if (status === 'tp2_reached') label = 'TP2 HIT';
    else if (status === 'tp1_reached') label = 'TP1 HIT';
  }

  if (
    label === 'TP HIT' ||
    label === 'TP1 HIT' ||
    label === 'TP1 PARSIAL' ||
    label === 'TP2 HIT' ||
    label === 'TP3 HIT' ||
    label === 'WIN' ||
    label === 'TP1' ||
    label === 'TP2'
  ) {
    return {
      label,
      cls: 'text-[#10B981] bg-[#10B981]/10 border-[#10B981]/25',
      dotCls: 'bg-[#10B981]',
    };
  }
  if (label === 'SL HIT' || label === 'LOSS') {
    return {
      label,
      cls: 'text-[#EF4444] bg-[#EF4444]/10 border-[#EF4444]/25',
      dotCls: 'bg-[#EF4444]',
    };
  }
  if (label === 'BE ACTIVE' || label === 'BE CLOSED' || label === 'BE') {
    return {
      label,
      cls: 'text-orange-300 bg-orange-500/10 border-orange-400/25',
      dotCls: 'bg-orange-400',
    };
  }
  if (label === 'RUNNING' || label === 'ACTIVE' || label === 'PENDING') {
    return {
      label,
      cls: 'text-[#FFB25E] bg-[#F97316]/10 border-[#F97316]/30',
      dotCls: 'bg-[#F97316]',
    };
  }
  return {
    label,
    cls: 'text-[#B8A99A] bg-[#241C15]/70 border-[#3A2E22]/80',
    dotCls: 'bg-[#B8A99A]',
  };
}

export function SignalStatusBadge({
  status,
  displayStatus,
  closedAt,
  beActive,
  realizedR,
  compact = false,
}: Props) {
  const { label, cls, dotCls } = resolveSignalBadgeMeta({
    status,
    displayStatus,
    closedAt,
    beActive,
    realizedR,
  });

  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-md border font-mono-num font-semibold tracking-wide whitespace-nowrap ${
        compact ? 'px-2 py-0.5 text-[10px]' : 'px-2.5 py-1 text-[11px]'
      } ${cls}`}
    >
      <span className={`w-1.5 h-1.5 rounded-full shrink-0 ${dotCls}`} />
      <span>{label}</span>
    </span>
  );
}
