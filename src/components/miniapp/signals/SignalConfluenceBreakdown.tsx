import React from 'react';
import { Lang } from '../../../lib/i18n.ts';
import { TradingSignalItem } from '../types.ts';

function asRecord(v: unknown): Record<string, unknown> | null {
  return v !== null && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : null;
}
function asNum(v: unknown): number | null {
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}
function asStr(v: unknown): string | null {
  return typeof v === 'string' && v.trim() ? v : null;
}
function asStrArr(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.filter((x): x is string => typeof x === 'string' && x.trim().length > 0);
}
function asNumArr(v: unknown): number[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => Number(x)).filter((n) => Number.isFinite(n));
}

/** "Why this signal was published": confluence score, structure, reasons, nearest S/R. */
export function SignalConfluenceBreakdown({ signal, lang }: { signal: TradingSignalItem; lang: Lang }) {
  const threshold = signal.timeframe === 'M5' ? 75 : 70;
  const score = signal.confluenceScore ?? null;
  const trend = asRecord(signal.trendStrengthJson);
  const structure = asRecord(signal.marketStructureJson);
  const levels = asRecord(signal.supportingLevelsJson);
  const reasons = asStrArr(signal.confidenceReasonsJson).slice(0, 5);
  const ai = signal.aiMeta || null;
  const factors = ai ? ai.supportingFactors.slice(0, 3) : [];
  const risks = ai ? ai.mainRisks.slice(0, 3) : [];

  const refPrice = signal.entryPriceUsed ?? (signal.currentPrice ? Number(signal.currentPrice) : NaN);
  const supports = asNumArr(levels?.supports);
  const resistances = asNumArr(levels?.resistances);
  const nearestSupport =
    Number.isFinite(refPrice) && supports.length > 0
      ? supports.filter((s) => s < refPrice).sort((a, b) => b - a)[0] ?? null
      : null;
  const nearestResistance =
    Number.isFinite(refPrice) && resistances.length > 0
      ? resistances.filter((r) => r > refPrice).sort((a, b) => a - b)[0] ?? null
      : null;
  const dec = signal.decimals ?? 2;

  const chips: Array<{ label: string; tone: 'gold' | 'green' | 'red' | 'slate' }> = [];
  const dominant = trend ? asStr(trend.dominant) : null;
  if (dominant) {
    chips.push({
      label: `${lang === 'id' ? 'Arah dominan' : 'Dominant bias'}: ${dominant}`,
      tone: dominant === 'bullish' ? 'green' : dominant === 'bearish' ? 'red' : 'slate',
    });
  }
  const trendLabel = trend ? asStr(trend.trendLabel) : null;
  if (trendLabel) chips.push({ label: trendLabel, tone: 'slate' });
  const emaAlignment = trend ? asStr(trend.emaAlignment) : null;
  if (emaAlignment) chips.push({ label: `EMA: ${emaAlignment}`, tone: 'slate' });
  const structTrend = structure ? asStr(structure.trend) : null;
  if (structTrend) {
    chips.push({
      label: `${lang === 'id' ? 'Struktur' : 'Structure'}: ${structTrend}`,
      tone: structTrend === 'bullish' ? 'green' : structTrend === 'bearish' ? 'red' : 'slate',
    });
  }
  const structLabel = structure ? asStr(structure.structureLabel) : null;
  if (structLabel && structLabel !== structTrend) chips.push({ label: structLabel, tone: 'gold' });
  if (nearestSupport !== null) {
    chips.push({ label: `Support ${nearestSupport.toFixed(dec)}`, tone: 'green' });
  }
  if (nearestResistance !== null) {
    chips.push({ label: `Resistance ${nearestResistance.toFixed(dec)}`, tone: 'red' });
  }

  const toneCls: Record<string, string> = {
    gold: 'border-[#D4AF37]/40 bg-[#D4AF37]/10 text-[#F3D97E]',
    green: 'border-[#10B981]/40 bg-[#10B981]/10 text-[#10B981]',
    red: 'border-[#EF4444]/40 bg-[#EF4444]/10 text-[#EF4444]',
    slate: 'border-slate-700 bg-[#0B111C] text-slate-300',
  };

  return (
    <div className="rounded-2xl bg-[#111927] border border-slate-800/80 p-3.5 space-y-3">
      <div className="flex items-center justify-between gap-3">
        <div className="text-xs font-semibold text-[#F8FAFC]">
          {lang === 'id' ? 'Kenapa Sinyal Ini Terbit' : 'Why This Signal Was Published'}
        </div>
        {score !== null && (
          <span className="text-[11px] font-mono-num font-bold text-[#F3D97E] shrink-0">
            Confluence {score}/100
          </span>
        )}
      </div>

      {score !== null && (
        <div>
          <div className="relative h-2 rounded-full bg-[#0B111C] border border-slate-800 overflow-visible">
            <div
              className="absolute inset-y-0 left-0 rounded-full bg-gradient-to-r from-[#B89B5E] to-[#F3D97E]"
              style={{ width: `${Math.max(0, Math.min(100, score))}%` }}
            />
            <span
              className="absolute -top-0.5 w-px h-3 bg-[#EF4444]"
              style={{ left: `${threshold}%` }}
              title={`Threshold ${threshold}`}
            />
          </div>
          <div className="flex justify-between text-[10px] text-slate-500 mt-1 font-mono-num">
            <span>0</span>
            <span>
              {lang === 'id' ? 'Ambang lolos' : 'Pass threshold'} {threshold}
            </span>
            <span>100</span>
          </div>
        </div>
      )}

      {chips.length > 0 && (
        <div className="flex flex-wrap gap-1.5">
          {chips.map((chip) => (
            <span key={chip.label} className={`px-2 py-1 rounded-lg border text-[11px] font-medium ${toneCls[chip.tone]}`}>
              {chip.label}
            </span>
          ))}
        </div>
      )}

      {reasons.length > 0 && (
        <ul className="space-y-1 text-xs text-slate-300 leading-relaxed list-none">
          {reasons.map((reason) => (
            <li key={reason} className="flex gap-1.5">
              <span className="text-[#D4AF37] shrink-0">•</span>
              <span>{reason}</span>
            </li>
          ))}
        </ul>
      )}

      {factors.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-[#10B981]">{lang === 'id' ? 'Faktor pendukung AI' : 'AI supporting factors'}</div>
          <ul className="space-y-1 text-xs text-slate-300 leading-relaxed list-none">
            {factors.map((factor) => (
              <li key={factor} className="flex gap-1.5">
                <span className="text-[#10B981] shrink-0">+</span>
                <span>{factor}</span>
              </li>
            ))}
          </ul>
        </div>
      )}

      {risks.length > 0 && (
        <div className="space-y-1">
          <div className="text-[11px] font-semibold text-[#EF4444]">{lang === 'id' ? 'Risiko utama' : 'Main risks'}</div>
          <ul className="space-y-1 text-xs text-slate-300 leading-relaxed list-none">
            {risks.map((risk) => (
              <li key={risk} className="flex gap-1.5">
                <span className="text-[#EF4444] shrink-0">!</span>
                <span>{risk}</span>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
