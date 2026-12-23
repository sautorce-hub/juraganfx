import React, { useEffect, useMemo, useState } from 'react';
import { BellRing, Bot, ChevronRight, Sparkles } from 'lucide-react';
import { apiRequest } from '../../lib/api.ts';
import { Lang } from '../../lib/i18n.ts';
import { formatSignalDateTimeWib } from '../../lib/signalMetrics.ts';
import { MiniAppView, PairAiMarketSummaryDto } from './types.ts';

function biasCls(bias: PairAiMarketSummaryDto['aiMarketBias']): string {
  if (bias === 'Bullish') return 'bg-[#10B981]/15 border-[#10B981]/40 text-[#10B981]';
  if (bias === 'Bearish') return 'bg-[#EF4444]/15 border-[#EF4444]/40 text-[#FCA5A5]';
  return 'bg-[#8A7B6B]/15 border-[#B8A99A]/40 text-[#EDE4D8]';
}

export function MarketBriefingCard({ lang, onNavigate }: { lang: Lang; onNavigate: (view: MiniAppView) => void }) {
  const [summaries, setSummaries] = useState<PairAiMarketSummaryDto[]>([]);
  const [nextNews, setNextNews] = useState<{ title: string; currency: string; eventTime: string } | null>(null);
  const [now, setNow] = useState(() => Date.now());

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      const [xauRes, btcRes, calRes] = await Promise.allSettled([
        apiRequest<PairAiMarketSummaryDto>(`/api/signals/ai-summary?instrument=XAU/USD&lang=${lang}`),
        apiRequest<PairAiMarketSummaryDto>(`/api/signals/ai-summary?instrument=BTC/USD&lang=${lang}`),
        apiRequest<{ events: Array<{ title: string; currency: string; impact: string; eventTime: string }> }>(
          '/api/economic-calendar'
        ).catch(() => null),
      ]);
      if (cancelled) return;
      const ok: PairAiMarketSummaryDto[] = [];
      if (xauRes.status === 'fulfilled') ok.push(xauRes.value);
      if (btcRes.status === 'fulfilled') ok.push(btcRes.value);
      setSummaries(ok);
      const cal = calRes.status === 'fulfilled' ? calRes.value : null;
      if (cal?.events) {
        const upcoming = cal.events
          .filter((e) => e.impact === 'high' && Number.isFinite(new Date(e.eventTime).getTime()) && new Date(e.eventTime).getTime() > Date.now())
          .sort((a, b) => new Date(a.eventTime).getTime() - new Date(b.eventTime).getTime());
        setNextNews(upcoming[0] ?? null);
      }
    };
    void load();
    return () => {
      cancelled = true;
    };
  }, [lang]);

  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, []);

  const countdown = useMemo(() => {
    if (!nextNews) return null;
    const remainMs = new Date(nextNews.eventTime).getTime() - now;
    const mins = Math.max(0, Math.round(remainMs / 60000));
    if (mins < 1) return lang === 'id' ? 'segera' : 'imminent';
    if (mins < 60) {
      const secs = Math.max(0, Math.floor(remainMs / 1000) % 60);
      return `${lang === 'id' ? 'dalam' : 'in'} ${mins}m ${String(secs).padStart(2, '0')}d`;
    }
    if (mins < 1440) return `${lang === 'id' ? 'dalam' : 'in'} ${Math.floor(mins / 60)}j ${mins % 60}m`;
    return formatSignalDateTimeWib(nextNews.eventTime);
  }, [nextNews, now, lang]);

  if (summaries.length === 0 && !nextNews) return null;

  return (
    <div className="rounded-2xl jfx-glass p-4 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2 min-w-0">
          <Sparkles className="w-4 h-4 text-[#F97316] shrink-0" />
          <span className="text-xs font-bold text-[#FFF8F0] truncate">
            {lang === 'id' ? 'Briefing Pasar Hari Ini' : 'Today Market Briefing'}
          </span>
          <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded-md border border-[#FB923C]/40 bg-[#FB923C]/10 text-[10px] font-bold text-orange-300 shrink-0">
            <Bot className="w-3 h-3" /> AI
          </span>
        </div>
        <button
          type="button"
          onClick={() => onNavigate('ai_outlook')}
          className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-[#F97316] shrink-0"
        >
          {lang === 'id' ? 'Analisis lengkap' : 'Full analysis'}
          <ChevronRight className="w-3.5 h-3.5" />
        </button>
      </div>

      {summaries.map((s) => (
        <div key={s.instrument} className="rounded-xl bg-[#0D0B09] border border-[#241C15]/70 p-3 space-y-1.5">
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs font-bold text-[#FFF8F0] font-mono-num">{s.instrument}</span>
            <span className={`px-2 py-0.5 rounded-md border text-[10px] font-bold ${biasCls(s.aiMarketBias)}`}>
              {s.aiMarketBias.toUpperCase()}
              {s.aiConfidenceScore !== null ? ` · ${s.aiConfidenceScore}` : ''}
            </span>
          </div>
          <p className="text-[11px] leading-relaxed text-[#B8A99A]">
            {s.summary.length > 150 ? `${s.summary.slice(0, 147)}…` : s.summary}
          </p>
          {(s.supportLevels[0] !== undefined || s.resistanceLevels[0] !== undefined) && (
            <div className="flex flex-wrap gap-x-3 gap-y-0.5 text-[10px] font-mono-num tabular-nums text-[#B8A99A]">
              {s.supportLevels[0] !== undefined && <span>Support {s.supportLevels[0].toLocaleString('en-US')}</span>}
              {s.resistanceLevels[0] !== undefined && <span>Resistance {s.resistanceLevels[0].toLocaleString('en-US')}</span>}
            </div>
          )}
        </div>
      ))}

      {nextNews && (
        <div className="flex items-center gap-2 text-[11px] text-[#D6C9BB] min-w-0">
          <BellRing className="w-3.5 h-3.5 text-amber-300 shrink-0" />
          <span className="truncate">
            {nextNews.title} ({nextNews.currency})
          </span>
          <span className="ml-auto font-mono-num tabular-nums text-amber-200 shrink-0">{countdown}</span>
        </div>
      )}
    </div>
  );
}
