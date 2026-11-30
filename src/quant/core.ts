// Quant scoring core, shared by the Worker (daily signals) and the browser (Quant Lab).
// Pure functions only: no I/O.
import { atr, bollinger, macd, rsi, sma, type Num } from "../indicators";

export type Signal = "strong_buy" | "buy" | "hold" | "weak" | "avoid";
export const LABEL: Record<Signal, string> = { strong_buy: "Strong buy", buy: "Buy", hold: "Hold", weak: "Weak", avoid: "Avoid" };
export const W = { trend: 0.3, momentum: 0.25, entry: 0.2, rs: 0.15, range: 0.1 };
export const HORIZON = 20; // backtest: look 20 bars ahead

export const clamp = (x: number, lo = -1, hi = 1) => Math.max(lo, Math.min(hi, x));
export const signalOf = (score: number): Signal =>
  score >= 40 ? "strong_buy" : score >= 15 ? "buy" : score > -15 ? "hold" : score > -40 ? "weak" : "avoid";

export function lookup(s: { t: number[]; c: number[] }, t: number) {
  let lo = 0, hi = s.t.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (s.t[m] <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans < 0 ? null : s.c[ans];
}

export interface Ind {
  c: number[]; s20: Num[]; s50: Num[]; s200: Num[]; r: Num[]; hist: Num[]; up: Num[]; lo: Num[]; a: Num[];
  bench: (number | null)[]; hi52: number[]; lo52: number[];
}

/** Rolling max/min over the last `w` bars in O(n) (monotonic deques). */
export function rollingMaxMin(c: number[], w: number) {
  const hi: number[] = [], lo: number[] = [];
  const dq: number[] = [], dm: number[] = [];
  c.forEach((v, i) => {
    while (dq.length && c[dq[dq.length - 1]] <= v) dq.pop();
    while (dm.length && c[dm[dm.length - 1]] >= v) dm.pop();
    dq.push(i); dm.push(i);
    if (dq[0] <= i - w) dq.shift();
    if (dm[0] <= i - w) dm.shift();
    hi.push(c[dq[0]]); lo.push(c[dm[0]]);
  });
  return { hi, lo };
}

/** Factor values at bar k, each in [-1, 1] (null when not enough history). */
export function factors(x: Ind, k: number) {
  const c = x.c[k];
  // 1. Trend: price vs 200-day, 50 vs 200 (golden/death cross); falls back to 50-day early on.
  let trend: number | null = null;
  if (x.s200[k] != null && x.s50[k] != null) trend = (c > x.s200[k]! ? 0.5 : -0.5) + (x.s50[k]! > x.s200[k]! ? 0.5 : -0.5);
  else if (x.s50[k] != null) trend = c > x.s50[k]! ? 0.5 : -0.5;
  // 2. Momentum: MACD histogram sign and direction + RSI zone.
  let momentum: number | null = null;
  const h = x.hist[k], hp = x.hist[k - 1], r = x.r[k];
  if (h != null && hp != null && r != null) {
    let m = (h > 0 ? 0.5 : -0.5) + (h > hp ? 0.25 : -0.25);
    m += r > 70 ? -0.5 : r >= 55 ? 0.25 : r >= 45 ? 0 : r >= 30 ? -0.25 : 0.25;
    momentum = clamp(m);
  }
  // 3. Entry timing: position inside the Bollinger band (cheap near the lower band, stretched near the upper).
  let entry: number | null = null, pctB: number | null = null;
  if (x.up[k] != null && x.lo[k] != null && x.up[k]! > x.lo[k]!) {
    pctB = (c - x.lo[k]!) / (x.up[k]! - x.lo[k]!);
    entry = pctB < 0.1 ? 1 : pctB < 0.3 ? 0.5 : pctB > 0.95 ? -1 : pctB > 0.8 ? -0.5 : 0;
    if (trend !== null && trend < 0) entry = Math.min(entry, 0.5); // don't chase a falling knife
  }
  // 4. Relative strength: 3-month return vs the benchmark.
  let rs: number | null = null, ret3m: number | null = null, bench3m: number | null = null;
  if (k >= 63) {
    ret3m = c / x.c[k - 63] - 1;
    const b1 = x.bench[k], b0 = x.bench[k - 63];
    if (b1 != null && b0 != null && b0 > 0) { bench3m = b1 / b0 - 1; rs = clamp((ret3m - bench3m) / 0.15); }
  }
  // 5. 52-week range: breakouts in uptrends are good, new lows in downtrends are not.
  let range: number | null = null, pos: number | null = null, hi52 = NaN, lo52 = NaN;
  if (k >= 60) {
    hi52 = x.hi52[k]; lo52 = x.lo52[k];
    pos = hi52 > lo52 ? (c - lo52) / (hi52 - lo52) : 0.5;
    range = pos > 0.95 && (trend ?? 0) > 0 ? 1 : pos < 0.1 && (trend ?? 0) < 0 ? -1 : (pos - 0.5) * 0.6;
  }
  const parts = { trend, momentum, entry, rs, range };
  let wsum = 0, ssum = 0;
  for (const [k2, v] of Object.entries(parts)) if (v !== null) { wsum += W[k2 as keyof typeof W]; ssum += W[k2 as keyof typeof W] * v; }
  const score = wsum >= 0.5 ? Math.round((ssum / wsum) * 100) : null; // re-normalise when a factor is missing
  return { score, parts, pctB, ret3m, bench3m, pos, hi52, lo52 };
}


/** Build all indicator arrays needed by `factors` from OHLC closes and an aligned benchmark. */
export function buildInd(c: number[], h: number[] | undefined, l: number[] | undefined, bench: (number | null)[]): Ind {
  const bb = bollinger(c, 20, 2), m = macd(c), mm = rollingMaxMin(c, 252);
  return {
    c, s20: sma(c, 20), s50: sma(c, 50), s200: sma(c, 200), r: rsi(c, 14), hist: m.hist,
    up: bb.upper, lo: bb.lower, a: atr(h ?? c, l ?? c, c, 14), bench, hi52: mm.hi, lo52: mm.lo,
  };
}
