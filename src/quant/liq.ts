// Estimated liquidation levels for a crypto perpetual (shared by the Worker and the tests).
//
// Exchanges don't publish where everyone's liquidation price is, so this is a model, the same
// idea the well-known "liquidation heatmaps" use: assume positions are opened in proportion to
// traded volume, half long and half short, with a spread of common leverages. A long opened at
// price p with leverage L is force-closed around p × (1 − 1/L + maintenance margin); a short
// around p × (1 + 1/L − maintenance). Levels price has already traded through since are gone
// (those positions were liquidated or closed), so what remains are the clusters still waiting.
// Read it as "where forced selling/buying is likely to be crowded", not as exact numbers.

export interface Candle { t: number; h: number; l: number; c: number; v: number }
export interface LiqBin { lo: number; hi: number; long: number; short: number }
export interface LiqCluster { price: number; lo: number; hi: number; share: number; dist: number }
export interface LiqMap { bins: LiqBin[]; longBelow: LiqCluster | null; shortAbove: LiqCluster | null }

/** Leverage mix assumed for new positions (weights sum to 1). */
const LEVERAGE: [number, number][] = [[5, 0.25], [10, 0.35], [25, 0.25], [50, 0.15]];

export function liqMap(candles: Candle[], price: number, maxLeverage = 50, opts: { binPct?: number; range?: number } = {}): LiqMap {
  const binPct = opts.binPct ?? 0.005, range = opts.range ?? 0.35;
  const n = candles.length;
  const empty: LiqMap = { bins: [], longBelow: null, shortAbove: null };
  if (!n || !(price > 0)) return empty;
  // Lowest low / highest high after each candle: a level price has reached since is gone.
  const minAfter = new Array<number>(n), maxAfter = new Array<number>(n);
  let mn = Infinity, mx = -Infinity;
  for (let j = n - 1; j >= 0; j--) { minAfter[j] = mn; maxAfter[j] = mx; mn = Math.min(mn, candles[j].l); mx = Math.max(mx, candles[j].h); }
  const mm = 1 / (2 * maxLeverage); // maintenance margin: half the initial margin at max leverage
  const lo = price * (1 - range), step = price * binPct, nb = Math.ceil((2 * range) / binPct);
  const bins: LiqBin[] = Array.from({ length: nb }, (_, i) => ({ lo: lo + i * step, hi: lo + (i + 1) * step, long: 0, short: 0 }));
  const at = (p: number) => Math.floor((p - lo) / step);
  let total = 0;
  for (let j = 0; j < n; j++) {
    const k = candles[j], p = (k.h + k.l + k.c) / 3, w = k.v * p / 2;
    if (!(w > 0)) continue;
    for (const [L0, share] of LEVERAGE) {
      const L = Math.min(L0, maxLeverage);
      const longLiq = p * (1 - 1 / L + mm), shortLiq = p * (1 + 1 / L - mm);
      if (longLiq < minAfter[j]) { const b = at(longLiq); if (b >= 0 && b < nb) { bins[b].long += w * share; total += w * share; } }
      if (shortLiq > maxAfter[j]) { const b = at(shortLiq); if (b >= 0 && b < nb) { bins[b].short += w * share; total += w * share; } }
    }
  }
  if (!total) return empty;
  for (const b of bins) { b.long /= total; b.short /= total; }
  // Strongest cluster on each side: the best 3-bin window (clusters span a few bins).
  const best = (side: "long" | "short"): LiqCluster | null => {
    let bi = -1, bv = 0;
    for (let i = 1; i < nb - 1; i++) {
      const mid = (bins[i].lo + bins[i].hi) / 2;
      if (side === "long" ? mid >= price : mid <= price) continue;
      const v = bins[i - 1][side] + bins[i][side] + bins[i + 1][side];
      if (v > bv) { bv = v; bi = i; }
    }
    if (bi < 0 || bv < 0.02) return null;
    const p = (bins[bi].lo + bins[bi].hi) / 2;
    return { price: p, lo: bins[bi - 1].lo, hi: bins[bi + 1].hi, share: bv, dist: p / price - 1 };
  };
  return { bins: bins.filter((b) => b.long > 0.0005 || b.short > 0.0005), longBelow: best("long"), shortAbove: best("short") };
}

/** Hyperliquid coin name for an app symbol (BTC-USD → BTC, HYPE32196-USD → HYPE). */
export function perpCoin(symbol: string): string | null {
  const m = /^([A-Z0-9]+?)\d*-USD$/.exec(symbol.toUpperCase());
  return m ? m[1] : null;
}
