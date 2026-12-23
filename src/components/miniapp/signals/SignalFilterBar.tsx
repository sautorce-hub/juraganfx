import React from 'react';
import { Lang } from '../../../lib/i18n.ts';
import { SIGNAL_TIMEFRAME_ORDER, SignalFilterTab } from './signalTypes.ts';

interface Props {
  activeTab: SignalFilterTab;
  onTabChange: (tab: SignalFilterTab) => void;
  instrumentFilter: string;
  onInstrumentChange: (sym: string) => void;
  timeframeFilter: string;
  onTimeframeChange: (tf: string) => void;
  availableInstruments: string[];
  lang: Lang;
}

const FILTER_TABS: Array<{ id: SignalFilterTab; labelId: string; labelEn: string }> = [
  { id: 'all', labelId: 'Semua', labelEn: 'All' },
  { id: 'active', labelId: 'Active', labelEn: 'Active' },
  { id: 'history', labelId: 'History', labelEn: 'History' },
  { id: 'win', labelId: 'WIN', labelEn: 'WIN' },
  { id: 'loss', labelId: 'LOSS', labelEn: 'LOSS' },
  { id: 'be', labelId: 'BE', labelEn: 'BE' },
];

export function SignalFilterBar({
  activeTab,
  onTabChange,
  instrumentFilter,
  onInstrumentChange,
  timeframeFilter,
  onTimeframeChange,
  availableInstruments,
  lang,
}: Props) {
  return (
    <div className="space-y-2.5">
      <div className="flex items-center gap-1.5 overflow-x-auto pb-1 no-scrollbar">
        {FILTER_TABS.map((tab) => {
          const isActive = activeTab === tab.id;
          let activeCls = 'bg-[#F97316] text-[#0D0B09] border-[#F97316]';
          if (tab.id === 'win' && isActive) {
            activeCls = 'bg-[#10B981] text-[#0D0B09] border-[#10B981]';
          } else if (tab.id === 'loss' && isActive) {
            activeCls = 'bg-[#EF4444] text-white border-[#EF4444]';
          } else if (tab.id === 'be' && isActive) {
            activeCls = 'bg-orange-400 text-[#0D0B09] border-orange-400';
          }
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => onTabChange(tab.id)}
              className={`min-h-[44px] px-3.5 rounded-xl border text-xs font-semibold whitespace-nowrap transition-colors shrink-0 ${
                isActive
                  ? activeCls
                  : 'bg-[#14110E] text-[#D6C9BB] border-[#241C15] hover:border-[#3A2E22] hover:text-white'
              }`}
            >
              {lang === 'id' ? tab.labelId : tab.labelEn}
            </button>
          );
        })}
      </div>

      <div className="grid grid-cols-2 sm:flex sm:items-center gap-2">
        <select
          aria-label={lang === 'id' ? 'Filter Pair' : 'Filter Symbol'}
          value={instrumentFilter}
          onChange={(e) => onInstrumentChange(e.target.value)}
          className="min-h-[44px] w-full sm:w-44 rounded-xl bg-[#14110E] border border-[#241C15] px-3 text-xs font-medium text-[#FFF8F0] outline-none focus:border-[#F97316]/60"
        >
          <option value="">{lang === 'id' ? 'Semua Pair' : 'All Symbols'}</option>
          {availableInstruments.map((sym) => (
            <option key={sym} value={sym}>
              {sym}
            </option>
          ))}
        </select>

        <select
          aria-label="Filter Timeframe"
          value={timeframeFilter}
          onChange={(e) => onTimeframeChange(e.target.value)}
          className="min-h-[44px] w-full sm:w-36 rounded-xl bg-[#14110E] border border-[#241C15] px-3 text-xs font-medium text-[#FFF8F0] outline-none focus:border-[#F97316]/60"
        >
          <option value="">{lang === 'id' ? 'Semua TF (M5–M15)' : 'All TF (M5–M15)'}</option>
          {SIGNAL_TIMEFRAME_ORDER.map((tf) => (
            <option key={tf} value={tf}>
              {tf}
            </option>
          ))}
        </select>
      </div>
    </div>
  );
}
