export type SignalDisplayUnit = 'points' | 'pips';

export interface SymbolMarketSpec {
  symbol: string;
  decimals: number;
  pointSize: number;
  tickSize: number;
  pipSize: number;
  contractSize: number;
  primaryUnit: SignalDisplayUnit;
}

export interface BrokerInstrumentSpecInput {
  symbol?: string | null;
  decimals?: number | null;
  pointSize?: string | number | null;
  tickSize?: string | number | null;
  pipSize?: string | number | null;
  contractSize?: string | number | null;
}

export interface PriceMovementResult {
  signedPriceDiff: number;
  points: number;
  pips: number;
  primaryValue: number;
  primaryUnit: SignalDisplayUnit;
  pipEquivalent: number | null;
  pnlPct: number;
}

const SYMBOL_SPECS: Record<string, Omit<SymbolMarketSpec, 'symbol'>> = {
  'XAU/USD': {
    decimals: 2,
    pointSize: 0.01,
    tickSize: 0.01,
    pipSize: 0.1,
    contractSize: 100,
    primaryUnit: 'pips',
  },
  'XAG/USD': {
    decimals: 3,
    pointSize: 0.001,
    tickSize: 0.001,
    pipSize: 0.01,
    contractSize: 5000,
    primaryUnit: 'pips',
  },
  'BTC/USD': {
    decimals: 2,
    pointSize: 1,
    tickSize: 0.01,
    pipSize: 1,
    contractSize: 1,
    primaryUnit: 'pips',
  },
  'ETH/USD': {
    decimals: 2,
    pointSize: 0.1,
    tickSize: 0.01,
    pipSize: 0.1,
    contractSize: 10,
    primaryUnit: 'pips',
  },
  NAS100: {
    decimals: 2,
    pointSize: 1,
    tickSize: 0.01,
    pipSize: 1,
    contractSize: 1,
    primaryUnit: 'pips',
  },
  US30: {
    decimals: 2,
    pointSize: 1,
    tickSize: 0.01,
    pipSize: 1,
    contractSize: 1,
    primaryUnit: 'pips',
  },
  SPX500: {
    decimals: 2,
    pointSize: 0.1,
    tickSize: 0.01,
    pipSize: 0.1,
    contractSize: 1,
    primaryUnit: 'pips',
  },
};

export const SIGNAL_TIMEFRAME_ORDER = ['M5', 'M15', 'M30', 'H1'] as const;
export type CanonicalSignalTimeframe = (typeof SIGNAL_TIMEFRAME_ORDER)[number];

export function isCanonicalSignalTimeframe(tf: string | null | undefined): tf is CanonicalSignalTimeframe {
  const norm = (tf || '').trim().toUpperCase();
  return SIGNAL_TIMEFRAME_ORDER.includes(norm as CanonicalSignalTimeframe);
}

export function sortSignalTimeframes<T extends { timeframe: string }>(rows: T[]): T[] {
  const orderMap = new Map<string, number>(SIGNAL_TIMEFRAME_ORDER.map((tf, idx) => [tf, idx]));
  return [...rows]
    .filter((r) => orderMap.has((r.timeframe || '').trim().toUpperCase()))
    .sort((a, b) => {
      const ia = orderMap.get((a.timeframe || '').trim().toUpperCase()) ?? 99;
      const ib = orderMap.get((b.timeframe || '').trim().toUpperCase()) ?? 99;
      return ia - ib;
    });
}

export function normalizeSignalUnit(
  unit?: string | null,
  symbol?: string | null
): SignalDisplayUnit {
  const raw = (unit || '').trim().toLowerCase();
  if (raw === 'points' || raw === 'pts' || raw === 'point') return 'points';
  if (raw === 'pips' || raw === 'pip') return 'pips';
  return getPrimarySignalUnit(symbol || '');
}

export function getPrimarySignalUnit(_symbol: string): SignalDisplayUnit {
  return 'pips';
}

export function getDefaultSymbolMarketSpec(
  symbol: string,
  envXauPipOverride?: string | number | null
): SymbolMarketSpec {
  const s = symbol.trim().toUpperCase();
  const exact = SYMBOL_SPECS[s];
  if (exact) {
    if (s === 'XAU/USD') {
      const cfgPip = Number(envXauPipOverride);
      return {
        symbol: s,
        ...exact,
        pipSize: Number.isFinite(cfgPip) && cfgPip > 0 ? cfgPip : exact.pipSize,
      };
    }
    return { symbol: s, ...exact };
  }

  if (s.includes('XAU')) {
    const cfgPip = Number(envXauPipOverride);
    return {
      symbol: s,
      ...SYMBOL_SPECS['XAU/USD'],
      pipSize: Number.isFinite(cfgPip) && cfgPip > 0 ? cfgPip : SYMBOL_SPECS['XAU/USD'].pipSize,
    };
  }
  if (s.includes('XAG')) return { symbol: s, ...SYMBOL_SPECS['XAG/USD'] };
  if (s.includes('BTC')) return { symbol: s, ...SYMBOL_SPECS['BTC/USD'] };
  if (s.includes('ETH')) return { symbol: s, ...SYMBOL_SPECS['ETH/USD'] };
  if (s.includes('NAS100')) return { symbol: s, ...SYMBOL_SPECS.NAS100 };
  if (s.includes('US30')) return { symbol: s, ...SYMBOL_SPECS.US30 };
  if (s.includes('SPX')) return { symbol: s, ...SYMBOL_SPECS.SPX500 };

  if (s.includes('JPY')) {
    return {
      symbol: s,
      decimals: 3,
      pointSize: 0.001,
      tickSize: 0.001,
      pipSize: 0.01,
      contractSize: 100_000,
      primaryUnit: 'pips',
    };
  }

  return {
    symbol: s,
    decimals: 5,
    pointSize: 0.00001,
    tickSize: 0.00001,
    pipSize: 0.0001,
    contractSize: 100_000,
    primaryUnit: 'pips',
  };
}

function toPositiveNum(val: string | number | null | undefined): number | null {
  if (val === null || val === undefined) return null;
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function resolveSymbolMarketSpec(
  symbol: string,
  brokerRow?: BrokerInstrumentSpecInput | null,
  envXauPipOverride?: string | number | null
): SymbolMarketSpec {
  const def = getDefaultSymbolMarketSpec(symbol, envXauPipOverride);
  if (!brokerRow) return def;

  const decimals =
    brokerRow.decimals !== undefined &&
    brokerRow.decimals !== null &&
    Number.isInteger(brokerRow.decimals) &&
    brokerRow.decimals >= 0
      ? brokerRow.decimals
      : def.decimals;

  const rowPoint = toPositiveNum(brokerRow.pointSize);
  const rowTick = toPositiveNum(brokerRow.tickSize);
  const rowPip = toPositiveNum(brokerRow.pipSize);
  const rowContract = toPositiveNum(brokerRow.contractSize);

  const upper = def.symbol;
  // Guard against legacy XAU/USD DB rows where pipSize=0.01 was stored without pointSize
  let resolvedPoint = rowPoint ?? def.pointSize;
  let resolvedPip = rowPip ?? def.pipSize;

  if (upper.includes('XAU') && !rowPoint && rowPip !== null && Math.abs(rowPip - 0.01) < 1e-6) {
    resolvedPoint = 0.01;
    resolvedPip = def.pipSize; // 0.10
  }

  return {
    symbol: upper,
    decimals,
    pointSize: resolvedPoint,
    tickSize: rowTick ?? resolvedPoint,
    pipSize: resolvedPip,
    contractSize: rowContract ?? def.contractSize,
    primaryUnit: 'pips',
  };
}

export function isPriceAlignedToTick(price: number, tickSize: number): boolean {
  if (!Number.isFinite(price) || price <= 0 || !Number.isFinite(tickSize) || tickSize <= 0) {
    return false;
  }
  const ratio = price / tickSize;
  return Math.abs(ratio - Math.round(ratio)) < 1e-4;
}

export function alignPriceToTick(price: number, tickSize: number, decimals: number): number {
  if (!Number.isFinite(price) || !Number.isFinite(tickSize) || tickSize <= 0) return price;
  const steps = Math.round(price / tickSize);
  return Number((steps * tickSize).toFixed(Math.min(Math.max(decimals, 0), 6)));
}

export function roundMetricValue(val: number): number {
  if (Math.abs(val) < 0.05) return 0;
  return Number(val.toFixed(1));
}

export function convertPointsToPips(pointsValue: number, spec: SymbolMarketSpec): number {
  if (!Number.isFinite(pointsValue) || !Number.isFinite(spec.pointSize) || !Number.isFinite(spec.pipSize) || spec.pipSize <= 0) {
    return pointsValue;
  }
  return roundMetricValue(pointsValue * (spec.pointSize / spec.pipSize));
}

export function calculateSignalPriceMovement(params: {
  direction: 'BUY' | 'SELL' | string;
  entryPrice: number;
  exitPrice: number;
  spec: SymbolMarketSpec;
}): PriceMovementResult | null {
  const { direction, entryPrice, exitPrice, spec } = params;
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(exitPrice) ||
    exitPrice <= 0 ||
    !Number.isFinite(spec.pointSize) ||
    spec.pointSize <= 0 ||
    !Number.isFinite(spec.pipSize) ||
    spec.pipSize <= 0
  ) {
    return null;
  }

  const rawPriceDiff = exitPrice - entryPrice;
  const dirUpper = String(direction || 'BUY').toUpperCase();
  const signedPriceDiff = dirUpper === 'SELL' ? -rawPriceDiff : rawPriceDiff;

  const rawPoints = signedPriceDiff / spec.pointSize;
  const rawPips = signedPriceDiff / spec.pipSize;
  const points = roundMetricValue(rawPoints);
  const pips = roundMetricValue(rawPips);

  const primaryValue = pips;
  const pipEquivalent = null;

  const rawPct = (signedPriceDiff / entryPrice) * 100;
  const pnlPct = Math.abs(rawPct) < 0.005 ? 0 : Number(rawPct.toFixed(2));

  return {
    signedPriceDiff,
    points,
    pips,
    primaryValue,
    primaryUnit: 'pips',
    pipEquivalent,
    pnlPct,
  };
}

export function formatSignalPnlNumber(
  value: number | null | undefined,
  _unit: SignalDisplayUnit = 'pips'
): string {
  if (value === null || value === undefined || !Number.isFinite(value)) {
    return 'Unavailable';
  }
  if (Math.abs(value) < 0.05) {
    return '0.0 pips';
  }
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(1)} pips`;
}

export function formatSignalPnlText(
  value: number | null | undefined,
  _instrument?: string | null,
  _explicitUnit?: string | null
): string {
  return formatSignalPnlNumber(value, 'pips');
}

export function formatSignedPctText(value?: number | null): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  if (Math.abs(value) < 0.005) return '0.00%';
  const sign = value > 0 ? '+' : '';
  return `${sign}${value.toFixed(2)}%`;
}

export function formatSignalDateTimeWib(iso?: string | Date | null): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const getPart = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${getPart('day')} ${getPart('month')} ${getPart('year')} · ${getPart('hour')}:${getPart('minute')} WIB`;
}

export function formatSignalTimeWib(iso?: string | Date | null): string {
  if (!iso) return '—';
  const d = iso instanceof Date ? iso : new Date(iso);
  if (!Number.isFinite(d.getTime())) return '—';
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Asia/Jakarta',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(d);
  const getPart = (type: string) => parts.find((p) => p.type === type)?.value || '';
  return `${getPart('hour')}:${getPart('minute')} WIB`;
}

export function formatSignalDuration(minutes?: number | null): string {
  if (minutes === null || minutes === undefined || !Number.isFinite(minutes) || minutes < 0) return '—';
  const rounded = Math.round(minutes);
  if (rounded < 60) return `${rounded}m`;
  const hrs = Math.floor(rounded / 60);
  const mins = rounded % 60;
  return mins > 0 ? `${hrs}j ${mins}m` : `${hrs}j`;
}
