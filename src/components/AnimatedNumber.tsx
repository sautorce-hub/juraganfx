import React, { useEffect, useRef, useState } from 'react';
import { DisplayCurrency, formatMoney } from '../lib/i18n.ts';

/**
 * Money value that counts up from its previous value whenever it changes
 * (and from zero on first mount), formatted exactly like the static
 * formatMoney output. Falls back to the static rendering when balances
 * are hidden or the value is not a finite number.
 */
export function AnimatedMoney({
  value,
  currency,
  usdToIdrRate,
  hideBalances,
}: {
  value: string | number | null | undefined;
  currency: DisplayCurrency;
  usdToIdrRate: number | null;
  hideBalances: boolean;
}) {
  const target = Number(value ?? 0);
  const [display, setDisplay] = useState(0);
  const prevRef = useRef(0);
  const rafRef = useRef<number | null>(null);

  useEffect(() => {
    if (hideBalances || !Number.isFinite(target)) {
      setDisplay(target);
      return;
    }
    const from = prevRef.current;
    const start = performance.now();
    const duration = 900;
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - t, 3);
      const current = from + (target - from) * eased;
      setDisplay(current);
      if (t < 1) {
        rafRef.current = requestAnimationFrame(tick);
      } else {
        prevRef.current = target;
      }
    };
    rafRef.current = requestAnimationFrame(tick);
    return () => {
      if (rafRef.current !== null) cancelAnimationFrame(rafRef.current);
      prevRef.current = target;
    };
  }, [target, hideBalances]);

  if (hideBalances || !Number.isFinite(target)) {
    return <>{formatMoney(value ?? '0', currency, usdToIdrRate, hideBalances)}</>;
  }
  return <>{formatMoney(display.toFixed(2), currency, usdToIdrRate, false)}</>;
}
