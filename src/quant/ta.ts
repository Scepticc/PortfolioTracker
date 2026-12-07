// Chart indicators for the Quant chart, on top of indicators.ts and the ADX/stochastic/OBV
// helpers in deep.ts. Every function returns arrays aligned with the input bars.
import { atr, bollinger, ema, macd, rsi, sma, type Num } from "../indicators";
import { adx, obv, stochastic, type Bars } from "./deep";

export { adx, atr, bollinger, ema, macd, obv, rsi, sma, stochastic };
export type { Bars, Num };

const DAY = 86_400_000;

/** Group daily bars into n-day bars (3D candles), aligned to whole UTC days. */
export function resample(b: Bars, days: number): Bars {
  return resampleMs(b, days * DAY);
}

/** Merge bars into buckets of `ms` (e.g. 4 hours from hourly candles), aligned to UTC. */
export function resampleMs(b: Bars, ms: number): Bars {
  const out: Bars = { t: [], o: [], h: [], l: [], c: [], v: [] };
  let key = -1;
  for (let i = 0; i < b.c.length; i++) {
    const k = Math.floor(b.t[i] / ms);
    if (k !== key) {
      key = k;
      out.t.push(b.t[i]); out.o.push(b.o[i]); out.h.push(b.h[i]); out.l.push(b.l[i]); out.c.push(b.c[i]); out.v.push(b.v[i]);
    } else {
      const j = out.c.length - 1;
      out.h[j] = Math.max(out.h[j], b.h[i]); out.l[j] = Math.min(out.l[j], b.l[i]); out.c[j] = b.c[i]; out.v[j] += b.v[i];
    }
  }
  return out;
}

const midRange = (b: Bars, i: number, n: number): Num => {
  if (i < n - 1) return null;
  let hi = -Infinity, lo = Infinity;
  for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, b.h[j]); lo = Math.min(lo, b.l[j]); }
  return (hi + lo) / 2;
};

/**
 * Ichimoku cloud (9/26/52). Span A and B are shifted 26 bars forward, so they are returned
 * with `shift` extra slots that belong to the future.
 */
export function ichimoku(b: Bars, conv = 9, base = 26, spanB = 52, shift = 26) {
  const n = b.c.length;
  const tenkan = b.c.map((_, i) => midRange(b, i, conv));
  const kijun = b.c.map((_, i) => midRange(b, i, base));
  const a: Num[] = new Array(n + shift).fill(null), bb: Num[] = new Array(n + shift).fill(null);
  for (let i = 0; i < n; i++) {
    if (tenkan[i] !== null && kijun[i] !== null) a[i + shift] = (tenkan[i]! + kijun[i]!) / 2;
    bb[i + shift] = midRange(b, i, spanB);
  }
  return { tenkan, kijun, spanA: a, spanB: bb, shift };
}

/** Volume-weighted average price anchored at bar `from`. */
export function vwap(b: Bars, from: number): Num[] {
  let pv = 0, vv = 0;
  return b.c.map((_, i) => {
    if (i < from) return null;
    const tp = (b.h[i] + b.l[i] + b.c[i]) / 3;
    pv += tp * b.v[i]; vv += b.v[i];
    return vv > 0 ? pv / vv : tp;
  });
}

/** Supertrend (ATR 10, factor 3): a trailing line below price in uptrends, above in downtrends. */
export function supertrend(b: Bars, n = 10, mult = 3) {
  const a = atr(b.h, b.l, b.c, n);
  const line: Num[] = [], up: boolean[] = [];
  let fu = 0, fl = 0, dirUp = true;
  for (let i = 0; i < b.c.length; i++) {
    if (a[i] === null) { line.push(null); up.push(true); continue; }
    const mid = (b.h[i] + b.l[i]) / 2, bu = mid + mult * a[i]!, bl = mid - mult * a[i]!;
    const prevC = b.c[i - 1] ?? b.c[i];
    fu = line[i - 1] === null || line[i - 1] === undefined ? bu : bu < fu || prevC > fu ? bu : fu;
    fl = line[i - 1] === null || line[i - 1] === undefined ? bl : bl > fl || prevC < fl ? bl : fl;
    if (dirUp && b.c[i] < fl) dirUp = false;
    else if (!dirUp && b.c[i] > fu) dirUp = true;
    line.push(dirUp ? fl : fu); up.push(dirUp);
  }
  return { line, up };
}

/** Fibonacci retracement levels of the largest swing inside [from, to]. */
export function fibLevels(b: Bars, from: number, to: number) {
  let hiI = from, loI = from;
  for (let i = from; i <= to; i++) { if (b.h[i] > b.h[hiI]) hiI = i; if (b.l[i] < b.l[loI]) loI = i; }
  const H = b.h[hiI], L = b.l[loI], upSwing = loI < hiI;
  return [0, 0.236, 0.382, 0.5, 0.618, 0.786, 1].map((r) => ({ ratio: r, price: upSwing ? H - r * (H - L) : L + r * (H - L) }));
}

/** Simple moving average of volume, for the volume pane. */
export const volMa = (v: number[], n = 20) => sma(v, n);
