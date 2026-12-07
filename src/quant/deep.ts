// Deep single-asset technical analysis, computed in the browser.
//
// The heart of it is a support/resistance map: candidate levels from many classic methods
// (swing pivots, weekly pivots, moving averages, volume profile, Fibonacci, round numbers,
// anchored VWAP, 52-week and all-time extremes) are clustered into zones. Each zone is then
// tested against the asset's own history: how often did price hold there, how far did it
// bounce, and did buyers step in *before* the line (front-running) or only after a stop-run
// below it (a sweep). The buy plan uses exactly that behaviour: limit orders sit a little
// above crowded levels, stops sit below the obvious stop clusters.
//
// Mechanical analysis of past prices — not financial advice.
import { atr, bollinger, ema, macd, rsi, sma, type Num } from "../indicators";
import { mean, quantile, std } from "./stats";
import { regime, type Regime } from "./edge";
import type { EventRisk } from "./events";

const DAY = 86_400_000;

export interface Bars { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[] }
export interface SeriesLike { t: number[]; c: number[]; o?: number[]; h?: number[]; l?: number[]; v?: number[] }

export function toBars(s: SeriesLike): Bars {
  return { t: s.t, c: s.c, o: s.o ?? s.c, h: s.h ?? s.c, l: s.l ?? s.c, v: s.v ?? s.c.map(() => 0) };
}

// ---------------------------------------------------------------- small maths helpers
const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));
const last = <T,>(xs: T[]) => xs[xs.length - 1];
const median = (xs: number[]) => (xs.length ? quantile(xs, 0.5) : NaN);
/** Standard normal CDF (Abramowitz–Stegun 7.1.26). */
export function normCdf(z: number) {
  const t = 1 / (1 + 0.3275911 * Math.abs(z) / Math.SQRT2);
  const y = 1 - ((((1.061405429 * t - 1.453152027) * t + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t * Math.exp(-(z * z) / 2);
  return z >= 0 ? (1 + y) / 2 : (1 - y) / 2;
}
/** Probability that a driftless log-normal walk touches `level` within `days` (reflection principle). */
export function touchProb(price: number, level: number, dailyVol: number, days: number) {
  if (dailyVol <= 0) return 0;
  const z = Math.abs(Math.log(level / price)) / (dailyVol * Math.sqrt(days));
  return clamp(2 * (1 - normCdf(z)), 0, 1);
}
function percentileRank(xs: number[], v: number) {
  if (!xs.length) return null;
  return xs.filter((x) => x <= v).length / xs.length;
}
function logReturns(c: number[]) { return c.slice(1).map((p, i) => Math.log(p / c[i])); }

// ---------------------------------------------------------------- extra indicators
export function adx(b: Bars, n = 14) {
  const len = b.c.length, adxOut: Num[] = new Array(len).fill(null), pdi: Num[] = new Array(len).fill(null), mdi: Num[] = new Array(len).fill(null);
  let tr = 0, pdm = 0, mdm = 0, adxV = 0;
  const dxs: number[] = [];
  for (let i = 1; i < len; i++) {
    const up = b.h[i] - b.h[i - 1], dn = b.l[i - 1] - b.l[i];
    const p = up > dn && up > 0 ? up : 0, m = dn > up && dn > 0 ? dn : 0;
    const r = Math.max(b.h[i] - b.l[i], Math.abs(b.h[i] - b.c[i - 1]), Math.abs(b.l[i] - b.c[i - 1]));
    if (i <= n) { tr += r; pdm += p; mdm += m; if (i < n) continue; }
    else { tr = tr - tr / n + r; pdm = pdm - pdm / n + p; mdm = mdm - mdm / n + m; }
    const P = tr ? (100 * pdm) / tr : 0, M = tr ? (100 * mdm) / tr : 0;
    pdi[i] = P; mdi[i] = M;
    const dx = P + M ? (100 * Math.abs(P - M)) / (P + M) : 0;
    if (dxs.length < n) { dxs.push(dx); if (dxs.length === n) { adxV = mean(dxs); adxOut[i] = adxV; } }
    else { adxV = (adxV * (n - 1) + dx) / n; adxOut[i] = adxV; }
  }
  return { adx: adxOut, pdi, mdi };
}

export function stochastic(b: Bars, n = 14, d = 3) {
  const k: Num[] = b.c.map((c, i) => {
    if (i < n - 1) return null;
    let hi = -Infinity, lo = Infinity;
    for (let j = i - n + 1; j <= i; j++) { hi = Math.max(hi, b.h[j]); lo = Math.min(lo, b.l[j]); }
    return hi > lo ? (100 * (c - lo)) / (hi - lo) : 50;
  });
  const dd: Num[] = k.map((_, i) => {
    const w = k.slice(Math.max(0, i - d + 1), i + 1);
    return w.length === d && w.every((x) => x !== null) ? mean(w as number[]) : null;
  });
  return { k, d: dd };
}

export function obv(b: Bars) {
  const out = [0];
  for (let i = 1; i < b.c.length; i++) out.push(out[i - 1] + (b.c[i] > b.c[i - 1] ? b.v[i] : b.c[i] < b.c[i - 1] ? -b.v[i] : 0));
  return out;
}

/** Least-squares slope of the last `n` points, as a fraction of their mean per bar. */
function slope(xs: number[], n: number) {
  const ys = xs.slice(-n);
  const m = ys.length, mx = (m - 1) / 2, my = mean(ys);
  let num = 0, den = 0;
  ys.forEach((y, i) => { num += (i - mx) * (y - my); den += (i - mx) ** 2; });
  return den ? num / den : 0;
}

// ---------------------------------------------------------------- swing pivots
export interface Pivot { i: number; price: number; kind: "high" | "low" }
/** Fractal pivots: a high/low that is the extreme of `w` bars on both sides. */
export function pivots(b: Bars, w: number): Pivot[] {
  const out: Pivot[] = [];
  for (let i = w; i < b.c.length - w; i++) {
    let isH = true, isL = true;
    for (let j = i - w; j <= i + w && (isH || isL); j++) {
      if (j === i) continue;
      if (b.h[j] > b.h[i] || (j > i && b.h[j] === b.h[i])) isH = false;
      if (b.l[j] < b.l[i] || (j > i && b.l[j] === b.l[i])) isL = false;
    }
    if (isH) out.push({ i, price: b.h[i], kind: "high" });
    if (isL) out.push({ i, price: b.l[i], kind: "low" });
  }
  return out;
}

// ---------------------------------------------------------------- volume profile
export interface VolumeProfile { poc: number; vah: number; val: number; hvn: number[]; bins: { lo: number; hi: number; v: number }[] }
export function volumeProfile(b: Bars, from: number, nBins = 48): VolumeProfile | null {
  let lo = Infinity, hi = -Infinity, tot = 0;
  for (let i = from; i < b.c.length; i++) { lo = Math.min(lo, b.l[i]); hi = Math.max(hi, b.h[i]); tot += b.v[i]; }
  if (!(hi > lo) || tot <= 0) return null;
  const w = (hi - lo) / nBins;
  const v = new Array(nBins).fill(0);
  for (let i = from; i < b.c.length; i++) {
    const a = Math.floor((b.l[i] - lo) / w), z = Math.min(nBins - 1, Math.floor((b.h[i] - lo) / w));
    const share = b.v[i] / (z - a + 1);
    for (let k = Math.max(0, a); k <= z; k++) v[k] += share;
  }
  const bins = v.map((x, k) => ({ lo: lo + k * w, hi: lo + (k + 1) * w, v: x }));
  let p = 0;
  v.forEach((x, k) => { if (x > v[p]) p = k; });
  // Value area: expand from the POC until 70% of volume is covered.
  let a = p, z = p, acc = v[p];
  while (acc < 0.7 * tot && (a > 0 || z < nBins - 1)) {
    const down = a > 0 ? v[a - 1] : -1, up = z < nBins - 1 ? v[z + 1] : -1;
    if (up >= down) acc += v[++z]; else acc += v[--a];
  }
  const avg = tot / nBins;
  const hvn = v.map((x, k) => (k > 0 && k < nBins - 1 && x > v[k - 1] && x >= v[k + 1] && x > 1.3 * avg && k !== p ? lo + (k + 0.5) * w : null))
    .filter((x): x is number => x !== null);
  return { poc: lo + (p + 0.5) * w, vah: lo + (z + 1) * w, val: lo + a * w, hvn, bins };
}

// ---------------------------------------------------------------- round numbers
/** Psychological levels near the price: multiples of a power of ten and its halves. */
export function roundLevels(price: number, lo: number, hi: number) {
  const mag = 10 ** Math.floor(Math.log10(price));
  const steps = price / mag < 2.5 ? [{ s: mag / 2, w: 1 }, { s: mag / 4, w: 0.45 }] : [{ s: mag, w: 1 }, { s: mag / 2, w: 0.5 }];
  const out = new Map<number, number>();
  for (const { s, w } of steps) {
    for (let x = Math.ceil(lo / s) * s; x <= hi; x += s) {
      const k = Number(x.toPrecision(10));
      out.set(k, Math.max(out.get(k) ?? 0, w));
    }
  }
  return [...out].map(([price, weight]) => ({ price, weight }));
}
/** The nearest major round number in [a, b], if any. */
function roundIn(a: number, b: number, ref: number) {
  return roundLevels(ref, a, b).filter((r) => r.weight >= 0.5).sort((x, y) => y.weight - x.weight)[0]?.price ?? null;
}

// ---------------------------------------------------------------- level map
export type Source =
  | "swing" | "weekly" | "sma50" | "sma100" | "sma200" | "ema21" | "wk50" | "wk200" | "poc" | "vah" | "val" | "hvn"
  | "fib382" | "fib50" | "fib618" | "fib786" | "round" | "hi52" | "lo52" | "ath" | "avwapLow" | "avwapHigh";

export const SOURCE_LABEL: Record<Source, string> = {
  swing: "Swing points", weekly: "Weekly swing", sma50: "50-day avg", sma100: "100-day avg", sma200: "200-day avg", ema21: "21-day EMA",
  wk50: "50-week avg", wk200: "200-week avg", poc: "Volume peak (POC)", vah: "Value-area high", val: "Value-area low", hvn: "Volume node",
  fib382: "Fib 38.2%", fib50: "Fib 50%", fib618: "Fib 61.8% (golden)", fib786: "Fib 78.6%", round: "Round number",
  hi52: "52-week high", lo52: "52-week low", ath: "All-time high", avwapLow: "VWAP from the low", avwapHigh: "VWAP from the high",
};

interface Cand { price: number; weight: number; source: Source; i?: number }

export interface Reaction {
  tests: number; holds: number; breaks: number; holdRate: number | null;
  avgMove: number | null;      // average move away from the level after a hold (fraction)
  frontRunAtr: number | null;  // median turning point vs. zone middle, in ATR (+ = before the line)
  sweepRate: number | null;    // share of tests that poked through the zone and closed back
  sweepDepthAtr: number | null; // median depth of those pokes beyond the zone edge, in ATR
  lastTest: number | null;     // timestamp
}

export interface Zone {
  lo: number; hi: number; mid: number; kind: "support" | "resistance" | "inside";
  strength: number; raw: number; sources: { source: Source; count: number }[]; round: number | null;
  touches: number; distPct: number; distAtr: number; touchProb20: number; reaction: Reaction;
}

function addCandidates(b: Bars, wk: Bars | null, A: number): Cand[] {
  const n = b.c.length, k = n - 1, price = b.c[k];
  const cands: Cand[] = [];
  const nowT = b.t[k];
  const avgV = mean(b.v.slice(-100)) || 0;
  // 1. Daily swing pivots (recent ones weigh more; high-volume pivots weigh more).
  for (const p of pivots(b, 5)) {
    const ageDays = (nowT - b.t[p.i]) / DAY;
    const rec = Math.max(0.35, Math.exp(-ageDays / 365));
    const volBoost = avgV > 0 ? clamp(b.v[p.i] / avgV, 0.6, 2) : 1;
    cands.push({ price: p.price, weight: 1 * rec * (0.7 + 0.3 * volBoost), source: "swing", i: p.i });
  }
  // 2. Weekly pivots over the whole history: the levels long-term traders watch.
  if (wk && wk.c.length > 20) {
    for (const p of pivots(wk, 3)) {
      const ageDays = (nowT - wk.t[p.i]) / DAY;
      cands.push({ price: p.price, weight: 1.5 * Math.max(0.4, Math.exp(-ageDays / 1100)), source: "weekly" });
    }
    const w50 = sma(wk.c, 50), w200 = sma(wk.c, 200);
    if (last(w50) !== null) cands.push({ price: last(w50)!, weight: 0.9, source: "wk50" });
    if (last(w200) !== null) cands.push({ price: last(w200)!, weight: 1.5, source: "wk200" });
    const ath = Math.max(...wk.h, ...b.h);
    cands.push({ price: ath, weight: 1.3, source: "ath" });
  } else {
    cands.push({ price: Math.max(...b.h), weight: 1.1, source: "ath" });
  }
  // 3. Moving averages (dynamic support/resistance).
  const ma = (xs: Num[], w: number, source: Source) => { const v = xs[k]; if (v !== null) cands.push({ price: v, weight: w, source }); };
  ma(sma(b.c, 50), 0.8, "sma50"); ma(sma(b.c, 100), 0.6, "sma100"); ma(sma(b.c, 200), 1.25, "sma200"); ma(ema(b.c, 21), 0.45, "ema21");
  // 4. Volume profile of the last year.
  const vp = volumeProfile(b, Math.max(0, n - 252));
  if (vp) {
    cands.push({ price: vp.poc, weight: 1.5, source: "poc" }, { price: vp.vah, weight: 0.8, source: "vah" }, { price: vp.val, weight: 0.8, source: "val" });
    vp.hvn.forEach((p) => cands.push({ price: p, weight: 0.7, source: "hvn" }));
  }
  // 5. Fibonacci retracements of the dominant swing of the last ~year.
  const f0 = Math.max(0, n - 252);
  let hiI = f0, loI = f0;
  for (let i = f0; i < n; i++) { if (b.h[i] > b.h[hiI]) hiI = i; if (b.l[i] < b.l[loI]) loI = i; }
  const H = b.h[hiI], L = b.l[loI];
  if (H > L * 1.08) {
    const up = loI < hiI; // swing up: retracements are supports below the high
    const fibs: [number, Source, number][] = [[0.382, "fib382", 0.6], [0.5, "fib50", 0.7], [0.618, "fib618", 0.95], [0.786, "fib786", 0.55]];
    for (const [r, s, w] of fibs) cands.push({ price: up ? H - r * (H - L) : L + r * (H - L), weight: w, source: s });
  }
  // 6. 52-week extremes.
  cands.push({ price: H, weight: 1, source: "hi52" }, { price: L, weight: 1, source: "lo52" });
  // 7. Anchored VWAPs from the 52-week low and high (where the average buyer since then sits).
  const avwap = (from: number) => {
    let pv = 0, vv = 0;
    for (let i = from; i < n; i++) { const tp = (b.h[i] + b.l[i] + b.c[i]) / 3; pv += tp * b.v[i]; vv += b.v[i]; }
    return vv > 0 ? pv / vv : null;
  };
  if (n - loI > 10) { const v = avwap(loI); if (v) cands.push({ price: v, weight: 0.8, source: "avwapLow" }); }
  if (n - hiI > 10) { const v = avwap(hiI); if (v) cands.push({ price: v, weight: 0.8, source: "avwapHigh" }); }
  // 8. Round numbers: everybody's orders cluster there.
  roundLevels(price, price * 0.6, price * 1.6).forEach((r) => cands.push({ price: r.price, weight: 0.75 * r.weight, source: "round" }));
  return cands.filter((c) => Number.isFinite(c.price) && c.price > 0 && Math.abs(c.price - price) <= Math.max(price * 0.4, 10 * A));
}

/** Historical behaviour of price at a zone (support from above, resistance from below). */
export function testZone(b: Bars, a: Num[], z: { lo: number; hi: number; mid: number }, kind: "support" | "resistance", horizon = 20): Reaction {
  const n = b.c.length;
  let tests = 0, holds = 0, breaks = 0, sweeps = 0, lastTest: number | null = null;
  const moves: number[] = [], offsets: number[] = [], depths: number[] = [];
  for (let i = 15; i < n - 1; i++) {
    const A = a[i] ?? a[i - 1];
    if (!A) continue;
    const came = kind === "support" ? b.c[i - 1] > z.hi && b.l[i] <= z.hi + 0.1 * A : b.c[i - 1] < z.lo && b.h[i] >= z.lo - 0.1 * A;
    if (!came) continue;
    tests++;
    lastTest = b.t[i];
    // Turning point within the next 10 bars, and whether the level held before breaking.
    let ext = kind === "support" ? Infinity : -Infinity, extI = i, outcome: "hold" | "break" | null = null, best = 0;
    for (let j = i; j < Math.min(n, i + horizon); j++) {
      if (j < i + 10) {
        if (kind === "support" ? b.l[j] < ext : b.h[j] > ext) { ext = kind === "support" ? b.l[j] : b.h[j]; extI = j; }
      }
      if (kind === "support") {
        if (b.c[j] < z.lo - 0.5 * A) { outcome = "break"; break; }
        best = Math.max(best, b.h[j] / z.hi - 1);
        if (b.h[j] >= z.hi + 2 * A) { outcome = "hold"; break; }
      } else {
        if (b.c[j] > z.hi + 0.5 * A) { outcome = "break"; break; }
        best = Math.max(best, 1 - b.l[j] / z.lo);
        if (b.l[j] <= z.lo - 2 * A) { outcome = "hold"; break; }
      }
    }
    if (outcome === "hold") { holds++; moves.push(best); offsets.push(kind === "support" ? (ext - z.mid) / A : (z.mid - ext) / A); }
    if (outcome === "break") breaks++;
    // A sweep: poked through the zone, closed back inside/above within 3 bars, then held.
    const pierce = kind === "support" ? z.lo - ext : ext - z.hi;
    if (pierce > 0 && outcome !== "break") {
      let back = false;
      for (let j = extI; j < Math.min(n, extI + 3); j++) if (kind === "support" ? b.c[j] > z.lo : b.c[j] < z.hi) back = true;
      if (back) { sweeps++; depths.push(pierce / A); }
    }
    i += 9; // one test per episode
  }
  const decided = holds + breaks;
  return {
    tests, holds, breaks, lastTest,
    holdRate: decided ? holds / decided : null,
    avgMove: moves.length ? mean(moves) : null,
    frontRunAtr: offsets.length ? median(offsets) : null,
    sweepRate: tests ? sweeps / tests : null,
    sweepDepthAtr: depths.length ? median(depths) : null,
  };
}

export function buildZones(b: Bars, wk: Bars | null, aArr: Num[], dailyVol: number): Zone[] {
  const k = b.c.length - 1, price = b.c[k], A = aArr[k] ?? price * 0.02;
  const cands = addCandidates(b, wk, A).sort((x, y) => x.price - y.price);
  const tol = Math.max(0.45 * A, 0.007 * price);
  const groups: Cand[][] = [];
  for (const c of cands) {
    const g = last(groups);
    if (g && c.price - g[0].price <= 2 * tol) g.push(c); else groups.push([c]);
  }
  const zones: Zone[] = groups.map((g) => {
    const raw = g.reduce((s, c) => s + c.weight, 0);
    const mid = g.reduce((s, c) => s + c.price * c.weight, 0) / raw;
    let lo = Math.min(...g.map((c) => c.price)), hi = Math.max(...g.map((c) => c.price));
    const minW = 0.3 * A;
    if (hi - lo < minW) { lo = mid - minW / 2; hi = mid + minW / 2; }
    const counts = new Map<Source, number>();
    g.forEach((c) => counts.set(c.source, (counts.get(c.source) ?? 0) + 1));
    const kind: Zone["kind"] = price > hi ? "support" : price < lo ? "resistance" : "inside";
    return {
      lo, hi, mid, kind, raw, strength: 0,
      sources: [...counts].map(([source, count]) => ({ source, count })).sort((x, y) => y.count - x.count),
      round: roundIn(lo, hi, price), touches: 0,
      distPct: mid / price - 1, distAtr: (mid - price) / A,
      touchProb20: touchProb(price, mid, dailyVol, 20),
      reaction: { tests: 0, holds: 0, breaks: 0, holdRate: null, avgMove: null, frontRunAtr: null, sweepRate: null, sweepDepthAtr: null, lastTest: null },
    };
  });
  for (const z of zones) {
    // Episodes where price traded through the zone (separated by ≥5 bars).
    let touches = 0, gap = 99;
    for (let i = 0; i < b.c.length; i++) {
      const hit = b.l[i] <= z.hi && b.h[i] >= z.lo;
      if (hit && gap >= 5) touches++;
      gap = hit ? 0 : gap + 1;
    }
    z.touches = touches;
    z.reaction = testZone(b, aArr, z, z.kind === "resistance" ? "resistance" : "support");
    // Strength: confluence of methods + real historical tests + how often it held.
    // A level earns strength by holding; one that keeps breaking is just a number on a chart.
    const { holds, breaks } = z.reaction;
    // Confluence counts with diminishing returns; untested levels are discounted.
    let score = 1.4 * Math.log(1 + z.raw) + 0.32 * Math.min(holds, 8) - 0.22 * Math.min(breaks, 8) + (z.round !== null ? 0.25 : 0);
    if (z.reaction.tests === 0) score *= 0.7;
    z.strength = Math.round(100 * (1 - Math.exp(-Math.max(0, score) / 2.6)));
  }
  // Keep the meaningful ones; always keep the nearest level on each side.
  const sup = zones.filter((z) => z.kind !== "resistance").sort((x, y) => y.mid - x.mid);
  const res = zones.filter((z) => z.kind === "resistance").sort((x, y) => x.mid - y.mid);
  const keep = new Set<Zone>([...sup.slice(0, 1), ...res.slice(0, 1), ...zones.filter((z) => z.strength >= 22)]);
  return [...keep].sort((x, y) => y.mid - x.mid);
}

// ---------------------------------------------------------------- the plan
export interface Tier { zone: Zone; limit: number; weight: number; why: string[]; fillProb20: number; now: boolean }
export interface Target { zone: Zone | null; price: number; why: string; rr: number }
export interface Plan {
  status: "in_zone" | "near" | "wait" | "no_support";
  tiers: Tier[]; avgEntry: number | null; stop: number | null; stopWhy: string[];
  targets: Target[]; breakout: { trigger: number; zone: Zone; why: string } | null;
  riskPct: number | null;
}

function buildPlan(zones: Zone[], price: number, A: number, dailyVol: number, pooledFront: number | null, pooledSweep: number | null): Plan {
  // Only levels that are both confluent and historically respected qualify as buy zones.
  const supports = zones.filter((z) => z.kind !== "resistance" && z.strength >= 50 && z.mid > price * 0.6 &&
    !(z.reaction.holds + z.reaction.breaks >= 4 && (z.reaction.holdRate ?? 1) < 0.4)).sort((x, y) => y.mid - x.mid);
  const tiers: Tier[] = [];
  for (const z of supports) {
    if (tiers.length >= 3) break;
    if (tiers.length && last(tiers).limit - z.hi < 1.0 * A) continue; // keep tiers apart
    if (tiers.length && z.strength < last(tiers).zone.strength * 0.7 && z.mid < price - 8 * A) continue;
    const why: string[] = [];
    const fr = z.reaction.frontRunAtr !== null && z.reaction.holds >= 3 ? z.reaction.frontRunAtr : pooledFront ?? 0.25;
    const offset = clamp(fr + 0.1, 0.05, 0.75);
    let limit = clamp(z.mid + offset * A, z.lo, z.hi + 0.5 * A);
    if (z.reaction.holds >= 3 && fr > 0.1) why.push(`buyers stepped in ~${fr.toFixed(1)} ATR before this line in the past, so the order sits just above it`);
    else if (z.reaction.holds >= 3 && fr < -0.1) why.push("price usually dipped into this zone before turning");
    else why.push("set just above the zone: many buyers wait on the line itself and the first ones get filled");
    // Round numbers inside or just above the order attract the crowd: get in front of them.
    const r = roundIn(limit - 0.6 * A, Math.max(limit + 0.15 * A, fr >= -0.1 ? z.hi : 0), price);
    if (r !== null && r < price) {
      const ahead = r + 0.15 * A;
      if (ahead > limit) { limit = ahead; why.push(`front-runs the round number ${fmtNum(r)} where orders pile up`); }
    }
    const now = limit >= price || (price >= z.lo && price <= z.hi);
    if (now) limit = Math.min(limit, price);
    tiers.push({ zone: z, limit, weight: z.strength, why, fillProb20: now ? 1 : touchProb(price, limit, dailyVol, 20), now });
  }
  if (!tiers.length) {
    return { status: "no_support", tiers, avgEntry: null, stop: null, stopWhy: [], targets: [], breakout: null, riskPct: null };
  }
  // Allocation: stronger and nearer levels get more.
  const base = [0.45, 0.33, 0.22].slice(0, tiers.length);
  const ws = tiers.map((t, i) => base[i] * (0.6 + 0.4 * t.zone.strength / 100));
  const sw = ws.reduce((a, b) => a + b, 0);
  tiers.forEach((t, i) => (t.weight = ws[i] / sw));
  const avgEntry = tiers.reduce((s, t) => s + t.weight * t.limit, 0);
  // Stop: under the deepest tier's zone, beyond the usual stop-hunt depth and below round numbers.
  const deep = last(tiers).zone;
  const sweepD = deep.reaction.sweepDepthAtr ?? pooledSweep ?? 0.3;
  let stop = deep.lo - Math.max(0.5, sweepD + 0.25) * A;
  const stopWhy = [sweepD > 0.15
    ? `below the lowest buy zone, past the typical stop-hunt wick (${sweepD.toFixed(1)} ATR) seen at this level`
    : "below the lowest buy zone with a buffer of half a day's range, so normal noise doesn't stop you out"];
  const rs = roundIn(stop - 0.2 * A, deep.lo, price);
  if (rs !== null) { stop = Math.min(stop, rs - 0.3 * A); stopWhy.push(`kept under ${fmtNum(rs)}: stops cluster just below round numbers`); }
  // Targets: sell a little *below* resistance — sellers front-run too.
  const risk = Math.max(1e-9, avgEntry - stop);
  // Meaningful resistance at least one "risk unit" away; nearer, weaker ones are just noise to sell into.
  const resist = zones.filter((z) => z.kind === "resistance" && z.strength >= 50).sort((x, y) => x.mid - y.mid);
  const worth = resist.filter((z) => z.lo - 0.15 * A >= avgEntry + risk);
  const targets: Target[] = worth.slice(0, 3).map((z) => {
    const p = Math.max(z.lo - 0.15 * A, price + 0.5 * A);
    return { zone: z, price: p, why: `just under resistance (${z.sources.slice(0, 2).map((s) => SOURCE_LABEL[s.source]).join(" + ")})`, rr: (p - avgEntry) / risk };
  });
  if (targets.length < 2) {
    // Blue sky (near highs) or no meaningful resistance: use volatility extensions.
    for (const m of [3, 5, 8]) {
      const p = Math.max(price, avgEntry) + m * A;
      if (!targets.some((t) => Math.abs(t.price - p) < A)) targets.push({ zone: null, price: p, why: `${m}× ATR extension (no resistance overhead)`, rr: (p - avgEntry) / risk });
      if (targets.length >= 2) break;
    }
  }
  const near = resist[0];
  const breakout = near && (near.lo - price) / A < 3
    ? { trigger: near.hi + 0.3 * A, zone: near, why: "Alternative: buy only after a daily close above this resistance (breakout); it often turns into support" }
    : null;
  const t0 = tiers[0];
  const status: Plan["status"] = t0.now ? "in_zone" : (price - t0.limit) / A <= 1.5 ? "near" : "wait";
  return { status, tiers, avgEntry, stop, stopWhy, targets, breakout, riskPct: (avgEntry - stop) / avgEntry };
}

const fmtNum = (v: number) => (v >= 1000 ? v.toLocaleString("en-US", { maximumFractionDigits: 0 }) : v >= 10 ? v.toFixed(v % 1 ? 1 : 0) : v.toPrecision(3));

// ---------------------------------------------------------------- candles
export interface CandleHit { i: number; t: number; name: string; bull: boolean; atZone: boolean; text: string }
export function candlePatterns(b: Bars, zones: Zone[], A: number, lookback = 5): CandleHit[] {
  const out: CandleHit[] = [];
  const n = b.c.length;
  const atSupport = (i: number) => zones.some((z) => z.kind !== "resistance" && b.l[i] <= z.hi + 0.2 * A && b.l[i] >= z.lo - 0.8 * A);
  const atRes = (i: number) => zones.some((z) => z.kind !== "support" && b.h[i] >= z.lo - 0.2 * A && b.h[i] <= z.hi + 0.8 * A);
  for (let i = Math.max(2, n - lookback); i < n; i++) {
    const o = b.o[i], c = b.c[i], h = b.h[i], l = b.l[i];
    const body = Math.abs(c - o), range = h - l || 1e-9, upper = h - Math.max(o, c), lower = Math.min(o, c) - l;
    const prevDown = b.c[i - 1] < b.c[i - 3 >= 0 ? i - 3 : 0];
    const push = (name: string, bull: boolean, text: string) => out.push({ i, t: b.t[i], name, bull, atZone: bull ? atSupport(i) : atRes(i), text });
    if (lower >= 2 * body && upper <= Math.max(body, range * 0.1) && range > 0.6 * A && prevDown) push("Hammer", true, "long lower wick: sellers pushed down, buyers pushed it back");
    if (upper >= 2 * body && lower <= Math.max(body, range * 0.1) && range > 0.6 * A && !prevDown) push("Shooting star", false, "long upper wick: buyers failed to hold the highs");
    const po = b.o[i - 1], pc = b.c[i - 1];
    if (pc < po && c > o && c >= po && o <= pc && body > Math.abs(pc - po)) push("Bullish engulfing", true, "today's up-candle swallowed yesterday's down-candle");
    if (pc > po && c < o && c <= po && o >= pc && body > Math.abs(pc - po)) push("Bearish engulfing", false, "today's down-candle swallowed yesterday's up-candle");
    const o2 = b.o[i - 2], c2 = b.c[i - 2];
    if (c2 < o2 && Math.abs(c2 - o2) > 0.6 * A && Math.abs(pc - po) < 0.3 * Math.abs(c2 - o2) && c > o && c > (o2 + c2) / 2) push("Morning star", true, "three-candle reversal: drop, pause, strong recovery");
    if (body < 0.1 * range && range > 0.5 * A) push("Doji", true, "indecision: buyers and sellers in balance");
  }
  return out.filter((x) => x.name !== "Doji" || x.atZone);
}

// ---------------------------------------------------------------- divergences
export interface Divergence { kind: "bullish" | "bearish"; text: string; t: number }
function divergences(b: Bars, r: Num[]): Divergence[] {
  const n = b.c.length;
  const piv = pivots({ ...b }, 3).filter((p) => p.i > n - 90);
  const out: Divergence[] = [];
  const lows = piv.filter((p) => p.kind === "low").slice(-2), highs = piv.filter((p) => p.kind === "high").slice(-2);
  if (lows.length === 2 && r[lows[0].i] !== null && r[lows[1].i] !== null && lows[1].price < lows[0].price && r[lows[1].i]! > r[lows[0].i]! + 2)
    out.push({ kind: "bullish", t: b.t[lows[1].i], text: `Bullish divergence: price made a lower low but RSI a higher low (${r[lows[0].i]!.toFixed(0)} → ${r[lows[1].i]!.toFixed(0)}): selling pressure is fading` });
  if (highs.length === 2 && r[highs[0].i] !== null && r[highs[1].i] !== null && highs[1].price > highs[0].price && r[highs[1].i]! < r[highs[0].i]! - 2)
    out.push({ kind: "bearish", t: b.t[highs[1].i], text: `Bearish divergence: price made a higher high but RSI a lower high (${r[highs[0].i]!.toFixed(0)} → ${r[highs[1].i]!.toFixed(0)}): buying power is fading` });
  return out;
}

// ---------------------------------------------------------------- analogs ("what happened in similar situations")
export interface Analog {
  n: number; h10: { med: number; win: number }; h20: { med: number; win: number; p10: number; p90: number; dip: number };
  base20: { med: number; win: number };
}
function analogs(b: Bars, r: Num[], s50: Num[], s200: Num[], a: Num[]): Analog | null {
  const n = b.c.length, k = n - 1;
  const feat = (i: number) => {
    if (i < 200 || r[i] === null || s50[i] === null || s200[i] === null || !a[i]) return null;
    const A = a[i]!;
    const ret20 = b.c[i] / b.c[i - 20] - 1;
    let lo = Infinity, hi = -Infinity;
    for (let j = Math.max(0, i - 251); j <= i; j++) { lo = Math.min(lo, b.l[j]); hi = Math.max(hi, b.h[j]); }
    return [r[i]! / 100, (b.c[i] - s50[i]!) / A / 4, (b.c[i] - s200[i]!) / A / 8, ret20 / (A / b.c[i]) / 6, hi > lo ? (b.c[i] - lo) / (hi - lo) : 0.5];
  };
  const now = feat(k);
  if (!now) return null;
  const pool: { d: number; i: number }[] = [];
  const all20: number[] = [];
  for (let i = 200; i < n - 20; i++) {
    const f = feat(i);
    if (!f) continue;
    all20.push(b.c[i + 20] / b.c[i] - 1);
    pool.push({ d: f.reduce((s, x, j) => s + (x - now[j]) ** 2, 0), i });
  }
  if (pool.length < 40) return null;
  pool.sort((x, y) => x.d - y.d);
  // Take the 30 closest, but at most one per 5-day cluster so one episode can't dominate.
  const picked: number[] = [];
  for (const p of pool) {
    if (picked.length >= 30) break;
    if (picked.every((q) => Math.abs(q - p.i) >= 5)) picked.push(p.i);
  }
  const f10 = picked.map((i) => b.c[Math.min(n - 1, i + 10)] / b.c[i] - 1);
  const f20 = picked.map((i) => b.c[i + 20] / b.c[i] - 1);
  const dips = picked.map((i) => { let m = Infinity; for (let j = i + 1; j <= i + 20; j++) m = Math.min(m, b.l[j]); return m / b.c[i] - 1; });
  const win = (xs: number[]) => xs.filter((x) => x > 0).length / xs.length;
  return {
    n: picked.length,
    h10: { med: median(f10), win: win(f10) },
    h20: { med: median(f20), win: win(f20), p10: quantile(f20, 0.1), p90: quantile(f20, 0.9), dip: median(dips) },
    base20: { med: median(all20), win: win(all20) },
  };
}

// ---------------------------------------------------------------- seasonality
export interface Season { month: number; avg: number; win: number; n: number }
function seasonality(wk: Bars | null): Season[] {
  if (!wk || wk.c.length < 52 * 3) return [];
  const ends = new Map<string, number>();
  wk.t.forEach((t, i) => { const d = new Date(t); ends.set(`${d.getUTCFullYear()}-${d.getUTCMonth()}`, wk.c[i]); });
  const keys = [...ends.keys()];
  const by: number[][] = Array.from({ length: 12 }, () => []);
  for (let i = 1; i < keys.length - 1; i++) { // skip the current (unfinished) month
    const m = Number(keys[i].split("-")[1]);
    by[m].push(ends.get(keys[i])! / ends.get(keys[i - 1])! - 1);
  }
  return by.map((xs, month) => ({ month, avg: xs.length ? mean(xs) : 0, win: xs.length ? xs.filter((x) => x > 0).length / xs.length : 0, n: xs.length }));
}

// ---------------------------------------------------------------- full report
/** weight 3 = key (decides the trade), 2 = supporting evidence, 1 = minor timing hint. */
export interface Check { ok: boolean | null; text: string; weight: 1 | 2 | 3 }
export const WEIGHT_LABEL: Record<Check["weight"], string> = { 3: "Key", 2: "Supporting", 1: "Minor" };
export interface DeepReport {
  price: number; atr: number; atrPct: number; asOf: number;
  zones: Zone[]; plan: Plan;
  structure: { trend: "up" | "down" | "range"; text: string; adx: number | null; pdi: number | null; mdi: number | null; maStack: string; s200Slope: number | null;
    sma20: number | null; sma50: number | null; sma200: number | null; ema21: number | null; wk200: number | null };
  momentum: { rsi: number | null; stochK: number | null; stochD: number | null; macdHist: number | null; macdCrossDays: number | null; macdUp: boolean | null;
    roc1m: number | null; roc3m: number | null; roc6m: number | null; divergences: Divergence[] };
  volatility: { atrPctile: number | null; hv20: number; hv100: number; bbWidthPctile: number | null; squeeze: boolean;
    move5: [number, number]; move20: [number, number] };
  volume: { has: boolean; rel: number | null; obvTrend: "accumulation" | "distribution" | "neutral" | null; upDownRatio: number | null; climax: { t: number; up: boolean } | null };
  candles: CandleHit[];
  drawdown: { fromAth: number; fromHi52: number; daysSinceAth: number | null; ath: number };
  rs: { bench: string; d3m: number | null; d6m: number | null; rsAboveMa: boolean | null } | null;
  analog: Analog | null; seasons: Season[];
  regime: Regime | null;
  events: EventRisk | null;
  checklist: Check[]; verdict: { score: number; label: string; tone: "up" | "flat" | "down"; text: string };
  chart: { t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; v: number[]; s50: Num[]; s200: Num[]; ema21: Num[] };
}

export function deepAnalyze(dailyS: SeriesLike, weeklyS: SeriesLike | null, benchS: SeriesLike | null, benchName = "S&P 500", opts: { events?: EventRisk | null } = {}): DeepReport | null {
  const b = toBars(dailyS);
  const n = b.c.length;
  if (n < 120) return null;
  const wk = weeklyS && weeklyS.c.length > 20 ? toBars(weeklyS) : null;
  const k = n - 1, price = b.c[k];
  const aArr = atr(b.h, b.l, b.c, 14);
  const A = aArr[k] ?? price * 0.02;
  const lr = logReturns(b.c);
  const hv20d = std(lr.slice(-20)), hv100d = std(lr.slice(-100));
  const dailyVol = 0.6 * hv20d + 0.4 * hv100d || A / price;
  const ppy = b.t.length > 1 ? (n - 1) / ((b.t[k] - b.t[0]) / (365.25 * DAY)) : 252;

  const zones = buildZones(b, wk, aArr, dailyVol);
  const decided = zones.filter((z) => z.kind !== "resistance" && z.reaction.holds > 0);
  const pooledFront = decided.length ? median(decided.map((z) => z.reaction.frontRunAtr!).filter((x) => x !== null)) : null;
  const sw = zones.map((z) => z.reaction.sweepDepthAtr).filter((x): x is number => x !== null);
  const pooledSweep = sw.length ? median(sw) : null;
  const plan = buildPlan(zones, price, A, dailyVol, Number.isFinite(pooledFront as number) ? pooledFront : null, pooledSweep);

  // Structure
  const s20 = sma(b.c, 20), s50 = sma(b.c, 50), s200 = sma(b.c, 200), e21 = ema(b.c, 21);
  // Market structure from the major swings (10 bars each side) of the last year.
  const piv = pivots(b, 10).filter((p) => p.i >= n - 260);
  const hs = piv.filter((p) => p.kind === "high").slice(-2), ls = piv.filter((p) => p.kind === "low").slice(-2);
  let trend: "up" | "down" | "range" = "range";
  let tText = "Sideways: no clear sequence of higher or lower swings";
  if (hs.length === 2 && ls.length === 2) {
    const hh = hs[1].price > hs[0].price, hl = ls[1].price > ls[0].price;
    if (hh && hl) { trend = "up"; tText = "Uptrend: higher highs and higher lows"; }
    else if (!hh && !hl) { trend = "down"; tText = "Downtrend: lower highs and lower lows"; }
    else if (hl && !hh) tText = "Tightening range: higher lows but lower highs (a squeeze is building)";
    else tText = "Widening range: higher highs but lower lows (volatile, no control)";
  }
  if (trend === "up" && s50[k] !== null && price < s50[k]!) tText += ", but price slipped under the 50-day";
  // The latest move matters: a lower low after the last swings breaks an uptrend.
  if (trend === "up" && ls.length && price < ls[1].price) { trend = "range"; tText = "Uptrend broken: price fell below the last swing low"; }
  if (trend === "down" && hs.length && price > hs[1].price) { trend = "range"; tText = "Downtrend broken: price rose above the last swing high"; }
  const ad = adx(b);
  const stack = [["price", price], ["21-EMA", e21[k]], ["50-day", s50[k]], ["200-day", s200[k]]].filter(([, v]) => v !== null) as [string, number][];
  const ordered = [...stack].sort((x, y) => y[1] - x[1]).map(([nm]) => nm).join(" > ");
  const s200Slope = s200[k] !== null && s200[k - 20] !== null ? s200[k]! / s200[k - 20]! - 1 : null;
  const w200 = wk ? last(sma(wk.c, 200)) : null;

  // Momentum
  const r = rsi(b.c, 14), st = stochastic(b), m = macd(b.c);
  let crossDays: number | null = null, macdUp: boolean | null = null;
  if (m.hist[k] !== null) {
    macdUp = m.hist[k]! > 0;
    for (let i = k; i > 0 && m.hist[i - 1] !== null; i--) if ((m.hist[i]! > 0) !== (m.hist[i - 1]! > 0)) { crossDays = k - i; break; }
  }
  const roc = (d: number) => (n > d ? b.c[k] / b.c[k - d] - 1 : null);

  // Volatility
  const atrPcts = aArr.slice(-252).map((x, i) => (x === null ? null : x / b.c[n - Math.min(252, n) + i])).filter((x): x is number => x !== null);
  const bb = bollinger(b.c, 20, 2);
  const widths = bb.upper.map((u, i) => (u === null || bb.lower[i] === null || !bb.mid[i] ? null : (u - bb.lower[i]!) / bb.mid[i]!)).slice(-252).filter((x): x is number => x !== null);
  const bwP = widths.length ? percentileRank(widths, last(widths)) : null;
  const mv = (d: number): [number, number] => [Math.exp(-dailyVol * Math.sqrt(d)) - 1, Math.exp(dailyVol * Math.sqrt(d)) - 1];

  // Volume
  const has = b.v.slice(-60).filter((x) => x > 0).length > 40;
  let volume: DeepReport["volume"] = { has, rel: null, obvTrend: null, upDownRatio: null, climax: null };
  if (has) {
    const v5 = mean(b.v.slice(-5)), v50 = mean(b.v.slice(-50));
    const ob = obv(b);
    const os = slope(ob, 50) / (mean(b.v.slice(-50)) || 1), ps = slope(b.c, 50) / (A || 1);
    const obvTrend = os > 0.08 && os > ps * 0.5 ? "accumulation" : os < -0.08 && os < ps * 0.5 ? "distribution" : "neutral";
    let up = 0, dn = 0;
    for (let i = n - 50; i < n; i++) (b.c[i] >= b.c[i - 1] ? (up += b.v[i]) : (dn += b.v[i]));
    let climax: DeepReport["volume"]["climax"] = null;
    for (let i = n - 10; i < n; i++) if (b.v[i] > 2.5 * v50) climax = { t: b.t[i], up: b.c[i] >= b.o[i] };
    volume = { has, rel: v50 ? v5 / v50 : null, obvTrend, upDownRatio: dn ? up / dn : null, climax };
  }

  const candles = candlePatterns(b, zones, A);
  const divs = divergences(b, r);

  // Drawdown
  const ath = Math.max(...b.h, ...(wk ? wk.h : []));
  let athT: number | null = null;
  b.h.forEach((x, i) => { if (x === ath) athT = b.t[i]; });
  if (athT === null && wk) wk.h.forEach((x, i) => { if (x === ath) athT = wk.t[i]; });
  const hi52 = Math.max(...b.h.slice(-252));

  // Relative strength
  let rs: DeepReport["rs"] = null;
  if (benchS && benchS.c.length > 130) {
    const bv = (t: number) => { let lo = 0, hi = benchS.t.length - 1, ans = -1; while (lo <= hi) { const md = (lo + hi) >> 1; if (benchS.t[md] <= t) { ans = md; lo = md + 1; } else hi = md - 1; } return ans < 0 ? null : benchS.c[ans]; };
    const rel = (d: number) => { if (n <= d) return null; const a0 = bv(b.t[k - d]), a1 = bv(b.t[k]); return a0 && a1 ? (b.c[k] / b.c[k - d] - 1) - (a1 / a0 - 1) : null; };
    const line = b.t.map((t, i) => { const v = bv(t); return v ? b.c[i] / v : null; }).filter((x): x is number => x !== null);
    const lm = line.length > 50 ? mean(line.slice(-50)) : null;
    rs = { bench: benchName, d3m: rel(63), d6m: rel(126), rsAboveMa: lm === null ? null : last(line) > lm };
  }

  const analog = analogs(b, r, s50, s200, aArr);
  const seasons = seasonality(wk);

  // Checklist & verdict
  const t0 = plan.tiers[0];
  const checklist: Check[] = [
    { ok: trend === "up" ? true : trend === "down" ? false : null, text: tText, weight: 3 },
    { ok: s200[k] === null ? null : price > s200[k]!, text: s200[k] === null ? "Not enough history for the 200-day average" : price > s200[k]! ? "Above the 200-day average (long-term buyers in control)" : "Below the 200-day average (long-term sellers in control)", weight: 2 },
    { ok: ad.adx[k] === null ? null : ad.adx[k]! >= 20 ? (ad.pdi[k]! > ad.mdi[k]!) : null, text: ad.adx[k] === null ? "Trend strength unknown" : `Trend strength (ADX) ${ad.adx[k]!.toFixed(0)}: ${ad.adx[k]! < 20 ? "weak, range-bound" : ad.adx[k]! < 25 ? "developing" : ad.adx[k]! < 40 ? "trending" : "very strong"}, ${ad.pdi[k]! > ad.mdi[k]! ? "buyers" : "sellers"} dominate`, weight: 2 },
    { ok: t0 ? t0.zone.strength >= 55 : false, text: t0 ? `Nearest buy zone ${fmtNum(t0.zone.lo)}–${fmtNum(t0.zone.hi)} has strength ${t0.zone.strength}/100 (${t0.zone.sources.length} methods agree)` : "No solid support below the price", weight: 3 },
    { ok: t0 ? (price - t0.limit) / A <= 1.5 : false, text: t0 ? (t0.now ? "Price is in the buy zone right now" : `Price is ${((price / t0.limit - 1) * 100).toFixed(1)}% (${((price - t0.limit) / A).toFixed(1)} ATR) above the first buy level`) : "—", weight: 3 },
    { ok: r[k] === null ? null : r[k]! < 65, text: r[k] === null ? "RSI unknown" : r[k]! >= 70 ? `RSI ${r[k]!.toFixed(0)}: overbought, chasing is risky` : r[k]! <= 30 ? `RSI ${r[k]!.toFixed(0)}: oversold, bounces are likely but trend is weak` : `RSI ${r[k]!.toFixed(0)}: not stretched`, weight: 1 },
    { ok: divs.some((d) => d.kind === "bullish") ? true : divs.some((d) => d.kind === "bearish") ? false : null, text: divs[0]?.text ?? "No RSI divergence", weight: 1 },
    { ok: candles.some((c) => c.bull && c.atZone) ? true : candles.some((c) => !c.bull && c.atZone) ? false : null, text: candles.find((c) => c.atZone) ? `${candles.find((c) => c.atZone)!.name} at a key level` : "No reversal candle at a key level in the last 5 days", weight: 1 },
    { ok: volume.obvTrend === "accumulation" ? true : volume.obvTrend === "distribution" ? false : null, text: !has ? "No volume data" : volume.obvTrend === "accumulation" ? "Volume shows accumulation (more volume on up days)" : volume.obvTrend === "distribution" ? "Volume shows distribution (more volume on down days)" : "Volume is neutral", weight: 2 },
    { ok: analog ? analog.h20.med > analog.base20.med && analog.h20.win >= 0.5 : null, text: analog ? `In ${analog.n} similar past setups price was up ${Math.round(analog.h20.win * 100)}% of the time after 20 days (median ${(analog.h20.med * 100).toFixed(1)}%)` : "Not enough history for similar-setup statistics", weight: 2 },
    { ok: plan.targets[0] ? plan.targets[0].rr >= 2 : null, text: plan.targets[0] ? `Reward/risk to the first target: ${plan.targets[0].rr.toFixed(1)}×${plan.targets[0].rr >= 2 ? "" : " (below the 2× rule of thumb)"}` : "No target", weight: 3 },
  ];
  const reg = regime(benchS, benchName);
  if (reg) checklist.push({ ok: reg.state === "risk-on" ? true : reg.state === "risk-off" ? false : null, text: `Market: ${reg.text}`, weight: 2 });
  if (rs) checklist.push({ ok: rs.d3m === null ? null : rs.d3m > 0, text: rs.d3m === null ? "Relative strength unknown" : `${rs.d3m > 0 ? "Outperformed" : "Underperformed"} ${/^(S&P|Nasdaq)/.test(rs.bench) ? "the " : ""}${rs.bench} by ${Math.abs(rs.d3m * 100).toFixed(1)} pts over 3 months`, weight: 2 });
  // Earnings close by: the price can gap straight through the stop, so the risk numbers don't hold.
  const ev = opts.events ?? null;
  if (ev && ev.level !== "unknown") checklist.push({ ok: ev.level === "high" ? false : ev.level === "clear" ? true : null, text: ev.text, weight: 2 });
  // Most important first; the score weighs each check by importance, so a strong support line
  // and a sound reward/risk count three times as much as a single candle pattern.
  checklist.sort((a, b2) => b2.weight - a.weight);
  const keys = checklist.filter((c) => c.weight === 3), keyPos = keys.filter((c) => c.ok === true).length;
  const wSum = checklist.reduce((a, c) => a + c.weight, 0);
  const score = Math.round((100 * checklist.reduce((a, c) => a + (c.ok === true ? c.weight : c.ok === false ? -c.weight : 0), 0)) / wSum);
  let label: string, toneV: "up" | "flat" | "down", text: string;
  const zoneTxt = t0 ? `${fmtNum(t0.limit)}` : "";
  if (plan.status === "no_support") { label = "No setup"; toneV = "down"; text = "There is no reliable support below the price to lean on. Wait for a base to form."; }
  else if (trend === "down" && score < 10) { label = "Avoid for now"; toneV = "down"; text = `Downtrend. Catching a falling knife is risky; only the deeper zones${plan.tiers.length > 1 ? ` (from ${fmtNum(last(plan.tiers).limit)})` : ""} are worth a small starter.`; }
  else if (plan.status === "in_zone" && score >= 15) { label = "Buy zone: active"; toneV = "up"; text = `Price is sitting on support with ${keyPos} of ${keys.length} key checks positive. This is where the plan says to buy, with the stop below ${fmtNum(plan.stop!)}.`; }
  else if (plan.status === "near" && score >= 15) { label = "Get ready"; toneV = "up"; text = `Close to the first buy level (${zoneTxt}). Place the limit orders and let price come to you.`; }
  else if (score >= 25) { label = "Buy the dip"; toneV = "up"; text = `Good setup, but price is extended. Wait for a pullback to ${zoneTxt} instead of chasing.`; }
  else if (score <= -25) { label = "Weak"; toneV = "down"; text = "The important checks are mostly negative. If you buy, use only the deepest zone and a small size."; }
  else if (plan.status === "in_zone") { label = "Neutral"; toneV = "flat"; text = `Price is sitting on support, but only ${keyPos} of ${keys.length} key checks are positive. At most a small starter here; keep the rest for the deeper buy levels${plan.tiers.length > 1 ? ` (${plan.tiers.slice(1).map((t) => fmtNum(t.limit)).join(", ")})` : ""}.`; }
  else { label = "Neutral"; toneV = "flat"; text = `Mixed picture. Limit orders at the support levels (${zoneTxt} first) give a better price if it dips.`; }

  if (ev?.level === "high" && toneV === "up") text += ` Earnings ${ev.days !== null && ev.days < 2 ? "are imminent" : "are days away"}: consider waiting for the report or using half size.`;

  const tail = n; // the whole daily history (about 2 years) for the chart
  const sl = <T,>(xs: T[]) => xs.slice(-tail);
  return {
    price, atr: A, atrPct: A / price, asOf: b.t[k], zones, plan,
    structure: { trend, text: tText, adx: ad.adx[k], pdi: ad.pdi[k], mdi: ad.mdi[k], maStack: ordered, s200Slope, sma20: s20[k], sma50: s50[k], sma200: s200[k], ema21: e21[k], wk200: w200 ?? null },
    momentum: { rsi: r[k], stochK: st.k[k], stochD: st.d[k], macdHist: m.hist[k], macdCrossDays: crossDays, macdUp, roc1m: roc(21), roc3m: roc(63), roc6m: roc(126), divergences: divs },
    volatility: { atrPctile: percentileRank(atrPcts, A / price), hv20: hv20d * Math.sqrt(ppy), hv100: hv100d * Math.sqrt(ppy), bbWidthPctile: bwP, squeeze: bwP !== null && bwP <= 0.15, move5: mv(5), move20: mv(20) },
    volume, candles, rs, analog, seasons, checklist, regime: reg, events: ev,
    drawdown: { fromAth: price / ath - 1, fromHi52: price / hi52 - 1, daysSinceAth: athT === null ? null : Math.round((b.t[k] - athT) / DAY), ath },
    verdict: { score, label, tone: toneV, text },
    chart: { t: sl(b.t), o: sl(b.o), h: sl(b.h), l: sl(b.l), c: sl(b.c), v: sl(b.v), s50: sl(s50), s200: sl(s200), ema21: sl(e21) },
  };
}
