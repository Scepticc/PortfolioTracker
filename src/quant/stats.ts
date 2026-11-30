// Small statistics library for the Quant Lab.
import { DAY } from "./data";

export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
export function std(xs: number[]) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}
export function quantile(xs: number[], q: number) {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  const pos = (s.length - 1) * q, lo = Math.floor(pos), hi = Math.ceil(pos);
  return s[lo] + (s[hi] - s[lo]) * (pos - lo);
}
export const returns = (px: number[]) => px.slice(1).map((p, i) => p / px[i] - 1);

/** Bars per year, inferred from timestamps (≈252 for stocks, ≈365 for crypto). */
export function periodsPerYear(t: number[]) {
  if (t.length < 2) return 252;
  const years = (t[t.length - 1] - t[0]) / (365.25 * DAY);
  return years > 0 ? (t.length - 1) / years : 252;
}

export function covMatrix(rets: number[][]) {
  const n = rets.length, m = rets.map(mean), len = rets[0]?.length ?? 0;
  const c = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let i = 0; i < n; i++) for (let j = i; j < n; j++) {
    let s = 0;
    for (let k = 0; k < len; k++) s += (rets[i][k] - m[i]) * (rets[j][k] - m[j]);
    c[i][j] = c[j][i] = len > 1 ? s / (len - 1) : 0;
  }
  return c;
}

export function drawdowns(equity: number[]) {
  let peak = -Infinity;
  return equity.map((v) => { peak = Math.max(peak, v); return v / peak - 1; });
}

export interface PerfMetrics {
  totalReturn: number; cagr: number; vol: number; sharpe: number | null; sortino: number | null;
  maxDD: number; calmar: number | null; years: number;
}

/** Standard performance metrics for an equity curve (rf = annual risk-free rate). */
export function perfMetrics(equity: number[], t: number[], rf = 0): PerfMetrics {
  const r = returns(equity);
  const ppy = periodsPerYear(t);
  const years = (t[t.length - 1] - t[0]) / (365.25 * DAY) || 1e-9;
  const total = equity[equity.length - 1] / equity[0] - 1;
  const cagr = (1 + total) ** (1 / years) - 1;
  const vol = std(r) * Math.sqrt(ppy);
  const ex = mean(r) * ppy - rf;
  const downside = Math.sqrt(mean(r.map((x) => Math.min(0, x) ** 2))) * Math.sqrt(ppy);
  const maxDD = Math.min(0, ...drawdowns(equity));
  return {
    totalReturn: total, cagr, vol, years,
    sharpe: vol > 0 ? ex / vol : null,
    sortino: downside > 0 ? ex / downside : null,
    maxDD,
    calmar: maxDD < 0 ? cagr / -maxDD : null,
  };
}
