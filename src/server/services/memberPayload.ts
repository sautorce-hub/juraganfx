// Member-facing payloads must not carry win-rate fields: the owner asked
// for pips-only statistics (total + daily). Internal/admin computations
// keep the full metrics; this strips them at the member API boundary.
const WIN_RATE_KEY = /win_?rate/i;

export function stripWinRateFields<T>(value: T): T {
  if (Array.isArray(value)) {
    return value.map((item) => stripWinRateFields(item)) as T;
  }
  if (value !== null && typeof value === 'object' && !(value instanceof Date)) {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (WIN_RATE_KEY.test(key)) continue;
      out[key] = stripWinRateFields(val);
    }
    return out as T;
  }
  return value;
}
