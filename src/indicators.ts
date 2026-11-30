// Technical indicators. All return arrays aligned with the input (null until enough data).
export type Num = number | null;

export function sma(xs: number[], n: number): Num[] {
  const out: Num[] = [];
  let sum = 0;
  xs.forEach((x, i) => {
    sum += x;
    if (i >= n) sum -= xs[i - n];
    out.push(i >= n - 1 ? sum / n : null);
  });
  return out;
}

export function ema(xs: number[], n: number): Num[] {
  const k = 2 / (n + 1);
  const out: Num[] = [];
  let prev: number | null = null;
  xs.forEach((x, i) => {
    if (i < n - 1) return out.push(null);
    if (prev === null) prev = xs.slice(0, n).reduce((a, b) => a + b, 0) / n;
    else prev = x * k + prev * (1 - k);
    out.push(prev);
  });
  return out;
}

/** Bollinger bands: SMA(n) ± k standard deviations. */
export function bollinger(xs: number[], n = 20, k = 2) {
  const mid = sma(xs, n);
  const upper: Num[] = [], lower: Num[] = [];
  xs.forEach((_, i) => {
    const m = mid[i];
    if (m === null) { upper.push(null); lower.push(null); return; }
    const win = xs.slice(i - n + 1, i + 1);
    const sd = Math.sqrt(win.reduce((a, b) => a + (b - m) ** 2, 0) / n);
    upper.push(m + k * sd);
    lower.push(m - k * sd);
  });
  return { mid, upper, lower };
}

/** Wilder's RSI. */
export function rsi(xs: number[], n = 14): Num[] {
  const out: Num[] = [null];
  let gain = 0, loss = 0;
  for (let i = 1; i < xs.length; i++) {
    const d = xs[i] - xs[i - 1];
    const g = Math.max(d, 0), l = Math.max(-d, 0);
    if (i <= n) {
      gain += g / n; loss += l / n;
      out.push(i === n ? (loss === 0 ? 100 : 100 - 100 / (1 + gain / loss)) : null);
    } else {
      gain = (gain * (n - 1) + g) / n;
      loss = (loss * (n - 1) + l) / n;
      out.push(loss === 0 ? 100 : 100 - 100 / (1 + gain / loss));
    }
  }
  return out;
}

export function macd(xs: number[], fast = 12, slow = 26, signal = 9) {
  const f = ema(xs, fast), s = ema(xs, slow);
  const line: Num[] = xs.map((_, i) => (f[i] !== null && s[i] !== null ? f[i]! - s[i]! : null));
  const start = line.findIndex((x) => x !== null);
  const sig: Num[] = line.map(() => null);
  if (start >= 0) {
    const e = ema(line.slice(start) as number[], signal);
    e.forEach((x, i) => (sig[start + i] = x));
  }
  const hist: Num[] = line.map((x, i) => (x !== null && sig[i] !== null ? x - sig[i]! : null));
  return { line, signal: sig, hist };
}

/** Average True Range (Wilder), a volatility measure in price units. */
export function atr(h: number[], l: number[], c: number[], n = 14): Num[] {
  const out: Num[] = [];
  let prev: number | null = null;
  for (let i = 0; i < c.length; i++) {
    const tr = i === 0 ? h[i] - l[i] : Math.max(h[i] - l[i], Math.abs(h[i] - c[i - 1]), Math.abs(l[i] - c[i - 1]));
    if (i < n) {
      prev = (prev ?? 0) + tr / n;
      out.push(i === n - 1 ? prev : null);
    } else {
      prev = ((prev as number) * (n - 1) + tr) / n;
      out.push(prev);
    }
  }
  return out;
}
