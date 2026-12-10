import React from 'react';
import { Check } from 'lucide-react';
import { Lang } from '../../../lib/i18n.ts';
import { TradingSignalItem } from '../types.ts';
import { formatSignalDateTimeWib } from './signalTypes.ts';

export interface TimelineHistoryItem {
  newStatus: string;
  createdAt: string;
}

interface Step {
  key: string;
  labelId: string;
  labelEn: string;
  time: string | null;
  state: 'done' | 'pending';
}

function historyTime(history: TimelineHistoryItem[], needle: string): string | null {
  const hit = history.find((h) => h.newStatus.toLowerCase().includes(needle));
  return hit ? hit.createdAt : null;
}

/** Vertical lifecycle timeline: published -> entry -> TP1 -> TP2 -> BE -> closed. */
export function SignalTimeline({
  signal,
  history,
  lang,
}: {
  signal: TradingSignalItem;
  history: TimelineHistoryItem[];
  lang: Lang;
}) {
  const ind = (signal.indicatorsJson || {}) as Record<string, unknown>;
  const beActivatedAt = typeof ind.beActivatedAt === 'string' ? ind.beActivatedAt : null;
  const isOpen = !signal.closedAt;
  const tp1Time = historyTime(history, 'tp1');
  const tp2Time = historyTime(history, 'tp2');
  const beTime = beActivatedAt || historyTime(history, 'be_active') || historyTime(history, 'break_even');

  const steps: Step[] = [
    {
      key: 'published',
      labelId: 'Sinyal diterbitkan',
      labelEn: 'Signal published',
      time: signal.publishedAt,
      state: 'done',
    },
    {
      key: 'entry',
      labelId: 'Entry terpicu',
      labelEn: 'Entry triggered',
      time: signal.entryTriggeredAt || null,
      state: 'done',
    },
  ];
  if (signal.tp1Hit || tp1Time || isOpen) {
    steps.push({
      key: 'tp1',
      labelId: 'TP1 tercapai',
      labelEn: 'TP1 reached',
      time: tp1Time,
      state: signal.tp1Hit || tp1Time ? 'done' : 'pending',
    });
  }
  if (signal.tp2Hit || tp2Time || isOpen) {
    steps.push({
      key: 'tp2',
      labelId: 'TP2 tercapai',
      labelEn: 'TP2 reached',
      time: tp2Time,
      state: signal.tp2Hit || tp2Time ? 'done' : 'pending',
    });
  }
  if (signal.beActive || beTime) {
    steps.push({
      key: 'be',
      labelId: 'Stop loss pindah ke break-even',
      labelEn: 'Stop moved to break-even',
      time: beTime,
      state: 'done',
    });
  }
  if (signal.closedAt) {
    steps.push({
      key: 'closed',
      labelId: `Selesai (${signal.displayStatus || signal.status})`,
      labelEn: `Closed (${signal.displayStatus || signal.status})`,
      time: signal.closedAt,
      state: 'done',
    });
  }

  return (
    <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 space-y-1">
      <div className="text-xs font-semibold text-[#F8FAFC] pb-1">
        {lang === 'id' ? 'Jejak Perjalanan Sinyal' : 'Signal Journey'}
      </div>
      {steps.map((step, idx) => {
        const last = idx === steps.length - 1;
        const done = step.state === 'done';
        return (
          <div key={step.key} className="flex gap-3">
            <div className="flex flex-col items-center">
              <span
                className={`w-5 h-5 rounded-full flex items-center justify-center shrink-0 border ${
                  done ? 'bg-[#10B981]/20 border-[#10B981]/50 text-[#10B981]' : 'bg-[#0B111C] border-slate-700 text-slate-500'
                }`}
              >
                {done ? <Check className="w-3 h-3" /> : <span className="w-1.5 h-1.5 rounded-full bg-slate-500" />}
              </span>
              {!last && <span className={`w-px flex-1 min-h-[14px] ${done ? 'bg-[#10B981]/40' : 'bg-slate-800'}`} />}
            </div>
            <div className="pb-3 min-w-0">
              <div className={`text-xs font-medium ${done ? 'text-[#F8FAFC]' : 'text-slate-400'}`}>
                {lang === 'id' ? step.labelId : step.labelEn}
              </div>
              <div className="text-[11px] font-mono-num tabular-nums text-slate-400">
                {step.time ? formatSignalDateTimeWib(step.time) : lang === 'id' ? 'Belum terjadi' : 'Not yet'}
              </div>
            </div>
          </div>
        );
      })}
    </div>
  );
}
