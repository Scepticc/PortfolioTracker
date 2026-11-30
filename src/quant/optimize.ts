// Mean-variance portfolio optimisation (long-only), computed in the browser.
import { covMatrix, mean } from "./stats";

export interface PortStats { ret: number; vol: number; sharpe: number }
export interface Model { mu: number[]; cov: number[][]; rf: number }

export function model(rets: number[][], ppy: number, rf: number): Model {
  const c = covMatrix(rets);
  return { mu: rets.map((r) => mean(r) * ppy), cov: c.map((row) => row.map((v) => v * ppy)), rf };
}

export function portStats(w: number[], m: Model): PortStats {
  const ret = w.reduce((s, wi, i) => s + wi * m.mu[i], 0);
  let v = 0;
  for (let i = 0; i < w.length; i++) for (let j = 0; j < w.length; j++) v += w[i] * w[j] * m.cov[i][j];
  const vol = Math.sqrt(Math.max(v, 0));
  return { ret, vol, sharpe: vol > 0 ? (ret - m.rf) / vol : 0 };
}

/** Clip weights to [0, cap] and renormalise to sum to 1. */
export function capWeights(w: number[], cap: number) {
  let x = w.map((v) => Math.max(0, v));
  for (let it = 0; it < 20; it++) {
    const s = x.reduce((a, b) => a + b, 0) || 1;
    x = x.map((v) => v / s);
    const over = x.filter((v) => v > cap + 1e-12);
    if (!over.length) break;
    const excess = over.reduce((a, v) => a + v - cap, 0);
    const free = x.filter((v) => v < cap - 1e-12).reduce((a, v) => a + v, 0);
    x = x.map((v) => (v > cap ? cap : free > 0 ? v + (excess * v) / free : v));
  }
  return x;
}

function seeded(seed = 7) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}

/** Random long-only portfolios (Dirichlet(1)) for the risk/return cloud. */
export function randomPortfolios(m: Model, n: number, cap: number) {
  const rand = seeded(42), k = m.mu.length;
  const out: { w: number[]; s: PortStats }[] = [];
  for (let i = 0; i < n; i++) {
    const w = capWeights(Array.from({ length: k }, () => -Math.log(1 - rand())), cap);
    out.push({ w, s: portStats(w, m) });
  }
  return out;
}

/** Local search: shift weight between pairs of assets while the objective improves. */
function refine(start: number[], m: Model, cap: number, score: (s: PortStats) => number) {
  let w = [...start], best = score(portStats(w, m));
  const rand = seeded(9), k = w.length;
  for (let step = 0.1; step > 0.0005; step /= 2) {
    let improved = true, guard = 0;
    while (improved && guard++ < 200) {
      improved = false;
      for (let t = 0; t < k * k; t++) {
        const i = Math.floor(rand() * k), j = Math.floor(rand() * k);
        if (i === j) continue;
        const d = Math.min(step, w[i], cap - w[j]);
        if (d <= 0) continue;
        const c = [...w]; c[i] -= d; c[j] += d;
        const sc = score(portStats(c, m));
        if (sc > best + 1e-12) { w = c; best = sc; improved = true; }
      }
    }
  }
  return w;
}

export function maxSharpe(m: Model, cloud: { w: number[]; s: PortStats }[], cap: number) {
  const start = cloud.reduce((a, b) => (b.s.sharpe > a.s.sharpe ? b : a)).w;
  return refine(start, m, cap, (s) => s.sharpe);
}
export function minVol(m: Model, cloud: { w: number[]; s: PortStats }[], cap: number) {
  const start = cloud.reduce((a, b) => (b.s.vol < a.s.vol ? b : a)).w;
  return refine(start, m, cap, (s) => -s.vol);
}

/** Equal risk contribution (risk parity), by fixed-point iteration. */
export function riskParity(m: Model) {
  const k = m.mu.length;
  let w = new Array(k).fill(1 / k);
  for (let it = 0; it < 500; it++) {
    const sw = m.cov.map((row) => row.reduce((s, v, j) => s + v * w[j], 0));
    const total = w.reduce((s, wi, i) => s + wi * sw[i], 0);
    if (total <= 0) break;
    w = w.map((wi, i) => wi * Math.sqrt(total / k / Math.max(1e-12, wi * sw[i])));
    const s = w.reduce((a, b) => a + b, 0);
    w = w.map((v) => v / s);
  }
  return w;
}

/** Share of total portfolio variance each asset is responsible for. */
export function riskContributions(w: number[], cov: number[][]) {
  const sw = cov.map((row) => row.reduce((s, v, j) => s + v * w[j], 0));
  const total = w.reduce((s, wi, i) => s + wi * sw[i], 0) || 1;
  return w.map((wi, i) => (wi * sw[i]) / total);
}

/** Upper envelope of the cloud: the best return available at each level of risk. */
export function frontier(points: PortStats[], bins = 32) {
  if (!points.length) return [];
  const lo = Math.min(...points.map((p) => p.vol)), hi = Math.max(...points.map((p) => p.vol));
  const step = (hi - lo) / bins || 1;
  const best: (PortStats | null)[] = new Array(bins + 1).fill(null);
  for (const p of points) {
    const b = Math.min(bins, Math.floor((p.vol - lo) / step));
    if (!best[b] || p.ret > best[b]!.ret) best[b] = p;
  }
  const out: PortStats[] = [];
  let top = -Infinity;
  const minVolPoint = points.reduce((a, b) => (b.vol < a.vol ? b : a));
  for (const p of best) if (p && p.ret > top && p.vol >= minVolPoint.vol) { out.push(p); top = p.ret; }
  return out;
}
