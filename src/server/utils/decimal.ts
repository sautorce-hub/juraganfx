// Exact 6-decimal fixed-point arithmetic using BigInt.
// Never uses IEEE-754 floating-point math for financial balances.

const SCALE = 6n;
const FACTOR = 1_000_000n;

export function parseDec(value: string | number | bigint): bigint {
  if (typeof value === 'bigint') return value;
  const raw = String(value).trim();
  if (!/^[-+]?\d+(\.\d+)?$/.test(raw)) {
    throw new Error(`Invalid decimal string: ${raw}`);
  }
  const negative = raw.startsWith('-');
  const unsigned = raw.replace(/^[-+]/, '');
  const [intPart, fracPart = ''] = unsigned.split('.');
  const paddedFrac = (fracPart + '000000').slice(0, Number(SCALE));
  const combined = BigInt(intPart) * FACTOR + BigInt(paddedFrac);
  return negative ? -combined : combined;
}

export function formatDec(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  const intPart = abs / FACTOR;
  const fracPart = (abs % FACTOR).toString().padStart(Number(SCALE), '0');
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

export function formatDec2(units: bigint): string {
  const negative = units < 0n;
  const abs = negative ? -units : units;
  // Round half up to 2 decimal places (10_000 units = 0.01)
  const rounded = (abs + 5_000n) / 10_000n;
  const intPart = rounded / 100n;
  const fracPart = (rounded % 100n).toString().padStart(2, '0');
  return `${negative ? '-' : ''}${intPart}.${fracPart}`;
}

export function addDec(a: string | bigint, b: string | bigint): string {
  const ua = typeof a === 'bigint' ? a : parseDec(a);
  const ub = typeof b === 'bigint' ? b : parseDec(b);
  return formatDec(ua + ub);
}

export function subDec(a: string | bigint, b: string | bigint): string {
  const ua = typeof a === 'bigint' ? a : parseDec(a);
  const ub = typeof b === 'bigint' ? b : parseDec(b);
  return formatDec(ua - ub);
}

export function mulDec(a: string | bigint, b: string | bigint): string {
  const ua = typeof a === 'bigint' ? a : parseDec(a);
  const ub = typeof b === 'bigint' ? b : parseDec(b);
  // Half-up rounding
  const prod = ua * ub;
  const sign = prod < 0n ? -1n : 1n;
  const abs = prod < 0n ? -prod : prod;
  const scaled = ((abs + FACTOR / 2n) / FACTOR) * sign;
  return formatDec(scaled);
}

export function pctDec(amount: string | bigint, percentage: string | bigint): string {
  const ua = typeof amount === 'bigint' ? amount : parseDec(amount);
  const up = typeof percentage === 'bigint' ? percentage : parseDec(percentage);
  // (ua * up) / (100 * FACTOR)
  const denom = 100n * FACTOR;
  const prod = ua * up;
  const sign = prod < 0n ? -1n : 1n;
  const abs = prod < 0n ? -prod : prod;
  const scaled = ((abs + denom / 2n) / denom) * sign;
  return formatDec(scaled);
}

export function cmpDec(a: string | bigint, b: string | bigint): number {
  const ua = typeof a === 'bigint' ? a : parseDec(a);
  const ub = typeof b === 'bigint' ? b : parseDec(b);
  if (ua > ub) return 1;
  if (ua < ub) return -1;
  return 0;
}
