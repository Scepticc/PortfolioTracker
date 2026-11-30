// Portfolio risk: value-at-risk, expected shortfall, beta, historical stress replay.
import { mean, quantile, std } from "./stats";

export interface VaR { hist: number; param: number; es: number }

/** One-day VaR/ES as positive loss fractions at the given confidence (e.g. 0.95). */
export function valueAtRisk(r: number[], conf: number): VaR {
  const q = quantile(r, 1 - conf);
  const tail = r.filter((x) => x <= q);
  const z = conf >= 0.99 ? 2.326 : conf >= 0.975 ? 1.96 : 1.645;
  return { hist: -q, param: -(mean(r) - z * std(r)), es: -(tail.length ? mean(tail) : q) };
}

export function beta(rp: number[], rb: number[]) {
  const mp = mean(rp), mb = mean(rb);
  let c = 0, v = 0;
  for (let i = 0; i < rp.length; i++) { c += (rp[i] - mp) * (rb[i] - mb); v += (rb[i] - mb) ** 2; }
  return v > 0 ? c / v : null;
}

export function correlation(a: number[], b: number[]) {
  const ma = mean(a), mb = mean(b);
  let c = 0, va = 0, vb = 0;
  for (let i = 0; i < a.length; i++) { c += (a[i] - ma) * (b[i] - mb); va += (a[i] - ma) ** 2; vb += (b[i] - mb) ** 2; }
  return va && vb ? c / Math.sqrt(va * vb) : null;
}

/** Worst compounded return over any `window` consecutive bars, and when it ended. */
export function worstWindow(r: number[], t: number[], window: number) {
  let worst = Infinity, at = 0;
  for (let i = window - 1; i < r.length; i++) {
    let g = 1;
    for (let k = i - window + 1; k <= i; k++) g *= 1 + r[k];
    if (g - 1 < worst) { worst = g - 1; at = t[i]; }
  }
  return { ret: Number.isFinite(worst) ? worst : 0, at };
}

/** Rolling historical VaR (e.g. 60-bar window) for the risk-over-time chart. */
export function rollingVaR(r: number[], window: number, conf: number) {
  return r.map((_, i) => (i + 1 < window ? null : -quantile(r.slice(i + 1 - window, i + 1), 1 - conf)));
}
