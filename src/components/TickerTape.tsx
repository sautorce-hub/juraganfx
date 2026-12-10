import React from 'react';
import { TrendingDown, TrendingUp } from 'lucide-react';

export interface TickerTapeQuote {
  symbol: string;
  price: string | null;
  changePct24h: string | null;
}

function TapeItems({ quotes }: { quotes: TickerTapeQuote[] }) {
  return (
    <div className="flex shrink-0 items-center">
      {quotes.map((q) => {
        const change = q.changePct24h === null ? null : Number(q.changePct24h);
        const up = change !== null && change >= 0;
        return (
          <span key={q.symbol} className="inline-flex items-center gap-1.5 px-4 py-2 text-[11px] whitespace-nowrap">
            <span className="font-semibold text-slate-300 font-mono-num">{q.symbol}</span>
            <span className="font-mono-num tabular-nums text-[#F8FAFC]">
              {q.price === null ? '—' : Number(q.price).toLocaleString('en-US', { maximumFractionDigits: 5 })}
            </span>
            {change === null ? (
              <span className="text-slate-500 font-mono-num">—</span>
            ) : (
              <span className={`inline-flex items-center gap-0.5 font-mono-num tabular-nums ${up ? 'text-[#10B981]' : 'text-[#EF4444]'}`}>
                {up ? <TrendingUp className="w-3 h-3" /> : <TrendingDown className="w-3 h-3" />}
                {up ? '+' : ''}
                {change.toFixed(2)}%
              </span>
            )}
            <span className="ml-2 h-3 w-px bg-white/10" aria-hidden="true" />
          </span>
        );
      })}
    </div>
  );
}

export function TickerTape({ quotes }: { quotes: TickerTapeQuote[] }) {
  if (quotes.length === 0) return null;
  return (
    <div className="overflow-hidden border-y border-white/[0.06] bg-[#0A0E14]/80" aria-label="Live market prices">
      <div className="jfx-ticker-track">
        <TapeItems quotes={quotes} />
        <TapeItems quotes={quotes} />
      </div>
    </div>
  );
}
