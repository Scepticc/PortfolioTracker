// Strategy backtester (long-only, daily bars, runs in the browser).
// Signals are decided on the close of day k and held from day k+1, so there is no look-ahead.
import { bollinger, macd, rsi, sma } from "../indicators";
import { buildInd, factors, rollingMaxMin } from "./core";
import { perfMetrics, type PerfMetrics } from "./stats";

export interface Bars { t: number[]; c: number[]; h?: number[]; l?: number[] }
export interface Param { key: string; label: string; min: number; max: number; step: number; value: number }
export interface Strategy {
  id: string; name: string; blurb: string; params: Param[];
  /** Desired position (0 = cash, 1 = invested) decided at each bar's close. */
  positions: (b: Bars, p: Record<string, number>) => number[];
}

const stateful = (n: number, enter: (k: number) => boolean, exit: (k: number) => boolean) => {
  const out: number[] = [];
  let pos = 0;
  for (let k = 0; k < n; k++) {
    if (pos === 0 && enter(k)) pos = 1;
    else if (pos === 1 && exit(k)) pos = 0;
    out.push(pos);
  }
  return out;
};

export const STRATEGIES: Strategy[] = [
  {
    id: "buyhold", name: "Buy & hold", blurb: "Invested the whole time. The benchmark every strategy must beat.",
    params: [], positions: (b) => b.c.map(() => 1),
  },
  {
    id: "sma", name: "Moving-average crossover", blurb: "In the market while the fast average is above the slow one (trend following).",
    params: [
      { key: "fast", label: "Fast SMA", min: 5, max: 60, step: 5, value: 20 },
      { key: "slow", label: "Slow SMA", min: 50, max: 250, step: 25, value: 100 },
    ],
    positions: (b, p) => {
      const f = sma(b.c, p.fast), s = sma(b.c, p.slow);
      return b.c.map((_, k) => (f[k] !== null && s[k] !== null && f[k]! > s[k]! ? 1 : 0));
    },
  },
  {
    id: "momentum", name: "Time-series momentum", blurb: "In the market when the price is higher than it was N days ago (classic quant momentum).",
    params: [
      { key: "look", label: "Look-back days", min: 20, max: 260, step: 20, value: 120 },
      { key: "thresh", label: "Min. return %", min: 0, max: 20, step: 2.5, value: 0 },
    ],
    positions: (b, p) => b.c.map((c, k) => (k >= p.look && c / b.c[k - p.look] - 1 > p.thresh / 100 ? 1 : 0)),
  },
  {
    id: "rsi", name: "RSI mean reversion", blurb: "Buy when RSI is oversold, sell when it's overbought (buy the dip).",
    params: [
      { key: "low", label: "Buy below RSI", min: 15, max: 45, step: 5, value: 30 },
      { key: "high", label: "Sell above RSI", min: 55, max: 85, step: 5, value: 70 },
    ],
    positions: (b, p) => {
      const r = rsi(b.c, 14);
      return stateful(b.c.length, (k) => r[k] !== null && r[k]! < p.low, (k) => r[k] !== null && r[k]! > p.high);
    },
  },
  {
    id: "macd", name: "MACD crossover", blurb: "In the market while MACD is above its signal line (momentum).",
    params: [
      { key: "fast", label: "Fast EMA", min: 6, max: 20, step: 2, value: 12 },
      { key: "slow", label: "Slow EMA", min: 20, max: 40, step: 2, value: 26 },
    ],
    positions: (b, p) => {
      const m = macd(b.c, p.fast, Math.max(p.slow, p.fast + 2), 9);
      return b.c.map((_, k) => (m.line[k] !== null && m.signal[k] !== null && m.line[k]! > m.signal[k]! ? 1 : 0));
    },
  },
  {
    id: "bollinger", name: "Bollinger reversion", blurb: "Buy below the lower band, sell back at the middle (mean reversion).",
    params: [
      { key: "n", label: "Period", min: 10, max: 50, step: 5, value: 20 },
      { key: "k", label: "Band width (σ)", min: 1, max: 3, step: 0.25, value: 2 },
    ],
    positions: (b, p) => {
      const bb = bollinger(b.c, p.n, p.k);
      return stateful(b.c.length, (k) => bb.lower[k] !== null && b.c[k] < bb.lower[k]!, (k) => bb.mid[k] !== null && b.c[k] > bb.mid[k]!);
    },
  },
  {
    id: "donchian", name: "Donchian breakout", blurb: "Buy a new N-day high, sell a new M-day low (turtle-style trend following).",
    params: [
      { key: "entry", label: "Breakout days", min: 10, max: 100, step: 10, value: 55 },
      { key: "exit", label: "Exit days", min: 5, max: 50, step: 5, value: 20 },
    ],
    positions: (b, p) => {
      const hi = rollingMaxMin(b.c, p.entry).hi, lo = rollingMaxMin(b.c, p.exit).lo;
      return stateful(b.c.length, (k) => k > p.entry && b.c[k] > hi[k - 1], (k) => k > p.exit && b.c[k] < lo[k - 1]);
    },
  },
  {
    id: "quant", name: "Quant score", blurb: "The Quant desk's 5-factor score: buy above one score, sell below another.",
    params: [
      { key: "enter", label: "Buy at score ≥", min: 0, max: 60, step: 10, value: 20 },
      { key: "exit", label: "Sell at score ≤", min: -60, max: 0, step: 10, value: -20 },
    ],
    positions: (b, p) => {
      const x = buildInd(b.c, b.h, b.l, b.c.map(() => null));
      const score = b.c.map((_, k) => (k >= 60 ? factors(x, k).score : null));
      return stateful(b.c.length, (k) => score[k] !== null && score[k]! >= p.enter, (k) => score[k] !== null && score[k]! <= p.exit);
    },
  },
];

export interface Trade { entryT: number; entryPx: number; exitT: number | null; exitPx: number; ret: number; bars: number; stopped: boolean }
export interface Result {
  equity: number[]; bh: number[]; pos: number[]; trades: Trade[];
  m: PerfMetrics; bhm: PerfMetrics;
  stats: { trades: number; winRate: number | null; avgWin: number | null; avgLoss: number | null; profitFactor: number | null; exposure: number };
}

/**
 * Simulate a position series. Costs (bps) are charged on every entry and exit; an optional
 * stop-loss exits at the close once price falls stopPct below the entry, until the strategy
 * signals out and back in again.
 */
export function simulate(b: Bars, rawPos: number[], opts: { feeBps?: number; stopPct?: number; from?: number; to?: number } = {}): Result {
  const fee = (opts.feeBps ?? 10) / 10_000;
  const from = opts.from ?? 0, to = opts.to ?? b.c.length - 1;
  let eq = 1, held = 0, entryPx = 0, entryT = 0, entryK = 0, stopped = false;
  const equity = [1], bh = [1], pos = [0], trades: Trade[] = [];
  const close = (k: number, isStop: boolean) => {
    eq *= 1 - fee;
    trades.push({ entryT, entryPx, exitT: b.t[k], exitPx: b.c[k], ret: (b.c[k] / entryPx) * (1 - fee) ** 2 - 1, bars: k - entryK, stopped: isStop });
    held = 0;
  };
  // A signal already "on" at the first bar enters at that bar's close.
  if (rawPos[from]) { held = 1; eq *= 1 - fee; entryPx = b.c[from]; entryT = b.t[from]; entryK = from; equity[0] = eq; pos[0] = 1; }
  for (let k = from + 1; k <= to; k++) {
    if (held) eq *= b.c[k] / b.c[k - 1];
    // Decision at the close of k for tomorrow.
    if (held && opts.stopPct && b.c[k] < entryPx * (1 - opts.stopPct / 100)) { close(k, true); stopped = true; }
    const want = rawPos[k] ? 1 : 0;
    if (!want) stopped = false;
    if (held && !want) close(k, false);
    else if (!held && want && !stopped) { held = 1; eq *= 1 - fee; entryPx = b.c[k]; entryT = b.t[k]; entryK = k; }
    equity.push(eq);
    bh.push(b.c[k] / b.c[from]);
    pos.push(held);
  }
  if (held) trades.push({ entryT, entryPx, exitT: null, exitPx: b.c[to], ret: b.c[to] / entryPx - 1, bars: to - entryK, stopped: false });
  const t = b.t.slice(from, to + 1);
  const wins = trades.filter((x) => x.ret > 0), losses = trades.filter((x) => x.ret <= 0);
  const sum = (xs: Trade[]) => xs.reduce((s, x) => s + x.ret, 0);
  return {
    equity, bh, pos, trades,
    m: perfMetrics(equity, t), bhm: perfMetrics(bh, t),
    stats: {
      trades: trades.length,
      winRate: trades.length ? wins.length / trades.length : null,
      avgWin: wins.length ? sum(wins) / wins.length : null,
      avgLoss: losses.length ? sum(losses) / losses.length : null,
      profitFactor: losses.length && sum(losses) !== 0 ? sum(wins) / -sum(losses) : null,
      exposure: pos.filter(Boolean).length / pos.length,
    },
  };
}

const range = (p: Param) => {
  const out: number[] = [];
  for (let v = p.min; v <= p.max + 1e-9; v += p.step) out.push(Math.round(v * 1000) / 1000);
  return out;
};

export interface Sweep {
  xs: number[]; ys: number[]; grid: (number | null)[][]; // Sharpe in-sample, grid[y][x]
  best: { x: number; y: number; sharpe: number } | null;
  oos: { result: Result; params: Record<string, number> } | null; split: number;
}

/**
 * Parameter sweep over the strategy's two parameters on the first 70% of history (in-sample),
 * then the best combination is tested once on the remaining 30% (out-of-sample).
 */
export function sweep(b: Bars, s: Strategy, base: Record<string, number>, opts: { feeBps?: number; stopPct?: number }): Sweep | null {
  if (s.params.length < 2) return null;
  const [px, py] = s.params;
  let xs = range(px), ys = range(py);
  // Keep the grid small enough to stay instant.
  while (xs.length * ys.length > 120) { xs = xs.filter((_, i) => i % 2 === 0); ys = ys.filter((_, i) => i % 2 === 0); }
  const split = Math.floor(b.c.length * 0.7);
  let best: Sweep["best"] = null;
  const grid = ys.map((y) => xs.map((x) => {
    const params = { ...base, [px.key]: x, [py.key]: y };
    const r = simulate(b, s.positions(b, params), { ...opts, to: split });
    const sh = r.m.sharpe;
    if (sh !== null && (!best || sh > best.sharpe)) best = { x, y, sharpe: sh };
    return sh;
  }));
  let oos: Sweep["oos"] = null;
  const chosen = best as Sweep["best"];
  if (chosen) {
    const params = { ...base, [px.key]: chosen.x, [py.key]: chosen.y };
    oos = { params, result: simulate(b, s.positions(b, params), { ...opts, from: split }) };
  }
  return { xs, ys, grid, best: chosen, oos, split };
}
