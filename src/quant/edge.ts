// Extra signal layers on top of the daily support/resistance analysis:
//
//  • smc()      "smart money" structure on any timeframe: fair value gaps (price gaps that
//               haven't been filled yet), order blocks (the last opposite candle before a move
//               that broke structure) and break-of-structure / change-of-character events.
//  • regime()   market mood from the benchmark (S&P 500 or Bitcoin): risk-on, neutral, risk-off.
//  • mtf()      trend and momentum on weekly, daily and 4-hour candles, and how well they agree.
//  • trigger()  the entry trigger: when price reaches the daily buy zone, look at hourly candles
//               for the actual turn (a sweep below the zone that is reclaimed, a 1H break of
//               structure, a reversal candle, an RSI divergence).
//  • edge()     expected value of a setup in R (multiples of the risk), from the track record.
//
// Mechanical analysis of past prices — not financial advice.
import { atr, ema, rsi, sma } from "../indicators";
import { pivots, type Bars, type DeepReport } from "./deep";


// ---------------------------------------------------------------- smart-money structure
export interface Gap { i: number; lo: number; hi: number; dir: "bull" | "bear" }
export interface OrderBlock { i: number; lo: number; hi: number; dir: "bull" | "bear" }
export interface StructureBreak { i: number; price: number; dir: "up" | "down"; kind: "BOS" | "CHoCH" }
export interface Smc { gaps: Gap[]; blocks: OrderBlock[]; breaks: StructureBreak[]; bias: "up" | "down" | null }

export function smc(b: Bars, opts: { swing?: number; maxEach?: number } = {}): Smc {
  const n = b.c.length, w = opts.swing ?? 3, maxEach = opts.maxEach ?? 3;
  const out: Smc = { gaps: [], blocks: [], breaks: [], bias: null };
  if (n < 20) return out;
  const a = atr(b.h, b.l, b.c, 14);
  // Lowest low / highest high after each bar (to see what has been filled or mitigated since).
  const minAfter = new Array<number>(n).fill(Infinity), maxAfter = new Array<number>(n).fill(-Infinity);
  for (let i = n - 2; i >= 0; i--) { minAfter[i] = Math.min(minAfter[i + 1], b.l[i + 1]); maxAfter[i] = Math.max(maxAfter[i + 1], b.h[i + 1]); }

  // Fair value gaps: candle i's low above candle i−2's high (bullish), or the reverse.
  for (let i = 2; i < n; i++) {
    const A = a[i] ?? (b.h[i] - b.l[i]);
    if (b.l[i] > b.h[i - 2] && b.l[i] - b.h[i - 2] > 0.25 * A) {
      const top = Math.min(b.l[i], minAfter[i]); // partly filled since
      if (top > b.h[i - 2]) out.gaps.push({ i, lo: b.h[i - 2], hi: top, dir: "bull" });
    }
    if (b.h[i] < b.l[i - 2] && b.l[i - 2] - b.h[i] > 0.25 * A) {
      const bot = Math.max(b.h[i], maxAfter[i]);
      if (bot < b.l[i - 2]) out.gaps.push({ i, lo: bot, hi: b.l[i - 2], dir: "bear" });
    }
  }

  // Structure: walk the swings; a close beyond the last swing is a break. With the trend it's
  // a BOS (continuation), against it a CHoCH (change of character, first sign of reversal).
  const piv = pivots(b, w);
  let lastHigh: { i: number; price: number } | null = null, lastLow: { i: number; price: number } | null = null;
  let bias: "up" | "down" | null = null, p = 0;
  for (let i = 0; i < n; i++) {
    // A pivot is only known w bars after it formed.
    while (p < piv.length && piv[p].i + w <= i) {
      if (piv[p].kind === "high") lastHigh = { i: piv[p].i, price: piv[p].price }; else lastLow = { i: piv[p].i, price: piv[p].price };
      p++;
    }
    if (lastHigh && b.c[i] > lastHigh.price && (i === 0 || b.c[i - 1] <= lastHigh.price)) {
      out.breaks.push({ i, price: lastHigh.price, dir: "up", kind: bias === "down" ? "CHoCH" : "BOS" });
      // Order block: the last down candle before the move that broke the high.
      for (let j = i - 1; j >= Math.max(0, (lastLow?.i ?? i - 10) - 2); j--) {
        if (b.c[j] < b.o[j]) { out.blocks.push({ i: j, lo: b.l[j], hi: b.h[j], dir: "bull" }); break; }
      }
      bias = "up"; lastHigh = null;
    }
    if (lastLow && b.c[i] < lastLow.price && (i === 0 || b.c[i - 1] >= lastLow.price)) {
      out.breaks.push({ i, price: lastLow.price, dir: "down", kind: bias === "up" ? "CHoCH" : "BOS" });
      for (let j = i - 1; j >= Math.max(0, (lastHigh?.i ?? i - 10) - 2); j--) {
        if (b.c[j] > b.o[j]) { out.blocks.push({ i: j, lo: b.l[j], hi: b.h[j], dir: "bear" }); break; }
      }
      bias = "down"; lastLow = null;
    }
  }
  out.bias = bias;
  // Keep order blocks price hasn't closed through since (still "unmitigated").
  out.blocks = out.blocks.filter((o) => {
    for (let j = o.i + 1; j < n; j++) if (o.dir === "bull" ? b.c[j] < o.lo : b.c[j] > o.hi) return false;
    return true;
  });
  const pick = <T extends { dir: string }>(xs: T[], d: string) => xs.filter((x) => x.dir === d).slice(-maxEach);
  out.gaps = [...pick(out.gaps, "bull"), ...pick(out.gaps, "bear")];
  out.blocks = [...pick(out.blocks, "bull"), ...pick(out.blocks, "bear")];
  out.breaks = out.breaks.slice(-6);
  return out;
}

// ---------------------------------------------------------------- market regime
export interface Regime { state: "risk-on" | "neutral" | "risk-off"; text: string; name: string }

export function regime(bench: { c: number[] } | null, name: string): Regime | null {
  if (!bench || bench.c.length < 210) return null;
  const c = bench.c, k = c.length - 1;
  const s50 = sma(c, 50), s200 = sma(c, 200);
  const above200 = c[k] > s200[k]!, rising50 = s50[k]! > s50[k - 10]!, above50 = c[k] > s50[k]!;
  const dd = c[k] / Math.max(...c.slice(-63)) - 1;
  if (above200 && rising50 && dd > -0.08) return { state: "risk-on", name, text: `${name} is in an uptrend (above its 200-day, 50-day rising): buying dips tends to work` };
  if (!above200 && !rising50) return { state: "risk-off", name, text: `${name} is in a downtrend (below its 200-day, 50-day falling): supports break more often` };
  return { state: "neutral", name, text: `${name} is mixed (${above200 ? "above" : "below"} its 200-day, ${above50 ? "above" : "below"} its 50-day${dd < -0.08 ? `, ${Math.round(dd * 100)}% off its 3-month high` : ""})` };
}

// ---------------------------------------------------------------- multi-timeframe
export interface TfRead { tf: string; trend: "up" | "down" | "range"; rsi: number | null; aboveE50: boolean | null }
export interface Mtf { rows: TfRead[]; score: number; text: string }

function readTf(b: Bars, tf: string): TfRead | null {
  const n = b.c.length;
  if (n < 60) return null;
  const c = b.c, k = n - 1, e20 = ema(c, 20), e50 = ema(c, 50), r = rsi(c, 14);
  const E20 = e20[k], E50 = e50[k], E50p = e50[k - 5];
  let trend: TfRead["trend"] = "range";
  if (E20 !== null && E50 !== null && E50p !== null) {
    if (c[k] > E20 && E20 > E50 && E50 > E50p) trend = "up";
    else if (c[k] < E20 && E20 < E50 && E50 < E50p) trend = "down";
  }
  return { tf, trend, rsi: r[k], aboveE50: E50 === null ? null : c[k] > E50 };
}

export function mtf(frames: [string, Bars | null][]): Mtf | null {
  const rows = frames.map(([tf, b]) => (b ? readTf(b, tf) : null)).filter((x): x is TfRead => x !== null);
  if (!rows.length) return null;
  const score = rows.reduce((s, r) => s + (r.trend === "up" ? 1 : r.trend === "down" ? -1 : 0), 0);
  const ups = rows.filter((r) => r.trend === "up").map((r) => r.tf), downs = rows.filter((r) => r.trend === "down").map((r) => r.tf);
  const text = ups.length === rows.length ? "All timeframes point up: strongest backdrop for buying support"
    : downs.length === rows.length ? "All timeframes point down: supports are more likely to break"
    : ups.length && downs.length ? `Mixed: up on ${ups.join(", ")}, down on ${downs.join(", ")}`
    : ups.length ? `Up on ${ups.join(", ")}, sideways elsewhere` : downs.length ? `Down on ${downs.join(", ")}, sideways elsewhere` : "Sideways on every timeframe";
  return { rows, score, text };
}

// ---------------------------------------------------------------- entry trigger
export interface Trigger {
  state: "idle" | "armed" | "triggered" | "failed";
  label: string; text: string; reasons: string[];
  zone: { lo: number; hi: number } | null; entry: number | null; stop: number | null; at: number | null;
}

/**
 * Hourly entry trigger at the daily buy zone. `h` are 1-hour candles (ideally a few weeks).
 * Uses the zone of the first buy tier; the daily ATR sets what "near" means.
 */
export function trigger(h: Bars | null, r: DeepReport): Trigger {
  const tier = r.plan.tiers.find((t) => t.now) ?? r.plan.tiers[0];
  const none = (label: string, text: string): Trigger => ({ state: "idle", label, text, reasons: [], zone: tier ? { lo: tier.zone.lo, hi: tier.zone.hi } : null, entry: null, stop: null, at: null });
  if (!tier) return none("No zone", "No buy zone below the price to watch.");
  if (!h || h.c.length < 40) return none("No hourly data", "Hourly candles aren't available for this asset.");
  const n = h.c.length, k = n - 1, price = h.c[k], A = r.atr;
  const zlo = tier.zone.lo, zhi = tier.zone.hi;
  const zone = { lo: zlo, hi: zhi };
  if (price > zhi + 0.5 * A) {
    return { ...none("Waiting", `Price is ${((price / zhi - 1) * 100).toFixed(1)}% above the buy zone (${fmt(zlo)}–${fmt(zhi)}). The trigger arms when it gets there.`), zone };
  }
  const W = Math.min(48, n - 5); // last two days of hourly candles
  const from = n - W;
  const a1 = atr(h.h, h.l, h.c, 14), A1 = a1[k] ?? (h.h[k] - h.l[k]);
  let lowI = from;
  for (let i = from; i < n; i++) if (h.l[i] < h.l[lowI]) lowI = i;
  const low = h.l[lowI];
  if (price < zlo - 0.5 * A) {
    return { state: "failed", label: "Zone broken", text: `Price closed well below the zone on the hourly chart. Wait for a reclaim of ${fmt(zlo)} or the next zone down.`, reasons: [], zone, entry: null, stop: null, at: h.t[k] };
  }
  const reasons: string[] = [];
  // 1. Sweep and reclaim: a real wick under the zone in the last 12 hours, then closes back above it.
  const sweep = low < zlo - 0.3 * A1 && lowI >= k - 12 && price > zlo && price > h.c[lowI];
  if (sweep) reasons.push(`Swept below ${fmt(zlo)} to ${fmt(low)} and reclaimed it (stops taken, buyers back)`);
  // 2. Hourly break of structure: in the last 6 hours, a close above the last lower high before the low.
  const lh = pivots(h, 3).filter((p) => p.kind === "high" && p.i < lowI && p.i >= from - 24 && p.price <= zhi + A).slice(-1)[0];
  let bos = false;
  if (lh && price > lh.price) for (let j = Math.max(lowI + 1, k - 5); j <= k; j++) if (h.c[j] > lh.price && h.c[j - 1] <= lh.price) bos = true;
  if (bos) reasons.push(`Hourly break of structure: closed above the last lower high (${fmt(lh!.price)})`);
  // 3. Reversal candle in the last 3 hours, at the zone.
  for (let i = Math.max(from, k - 2); i <= k; i++) {
    const body = Math.abs(h.c[i] - h.o[i]), range = h.h[i] - h.l[i] || 1e-9, lower = Math.min(h.o[i], h.c[i]) - h.l[i];
    if (h.l[i] > zhi + 0.25 * A) continue;
    if (h.c[i] > h.o[i] && h.c[i - 1] < h.o[i - 1] && h.c[i] >= h.o[i - 1] && h.o[i] <= h.c[i - 1] && body > 0.5 * A1) { reasons.push("Bullish engulfing hourly candle at the zone"); break; }
    if (lower > 2 * body && lower / range > 0.55 && h.c[i] > h.l[i] + 0.6 * range && range > A1) { reasons.push("Hammer (long lower wick) at the zone: dip buyers absorbing"); break; }
  }
  // 4. Hourly RSI divergence: lower low in price, higher low in RSI.
  const rs = rsi(h.c, 14);
  const lows = pivots(h, 3).filter((p) => p.kind === "low" && p.i >= from - 24 && p.i < k - 1).slice(-2);
  if (lows.length === 2 && lows[1].price < lows[0].price && rs[lows[1].i] !== null && rs[lows[0].i] !== null && rs[lows[1].i]! > rs[lows[0].i]! + 3) {
    reasons.push(`Hourly RSI divergence: lower low in price, higher low in RSI (${rs[lows[0].i]!.toFixed(0)} → ${rs[lows[1].i]!.toFixed(0)})`);
  }
  // Confirmed = a sweep-and-reclaim or a break of structure, backed by at least one more sign.
  const confirmed = (sweep || bos) && reasons.length >= 2;
  const stop = Math.min(low, zlo) - 0.5 * A1;
  if (confirmed && r.verdict.tone === "down") {
    return { state: "armed", label: "Bounce only", zone, entry: null, stop, at: h.t[k], reasons,
      text: "The hourly chart turned at the zone, but the daily picture says avoid. At most a quick bounce trade with the tight stop; not a position." };
  }
  if (confirmed) {
    return { state: "triggered", label: "Entry triggered", text: `The hourly chart confirms the turn at the zone. Entry around ${fmt(price)}, stop under the low at ${fmt(stop)}.`, reasons, zone, entry: price, stop, at: h.t[k] };
  }
  return {
    state: "armed", label: "Armed", zone, entry: null, stop: null, at: h.t[k], reasons,
    text: reasons.length
      ? `Price is at the zone with an early sign; a trigger needs a sweep-and-reclaim or an hourly break of structure plus one more confirmation.`
      : "Price is at the zone. Waiting for an hourly turn: a sweep below the zone that gets reclaimed, or a break of the last lower high.",
  };
}

// ---------------------------------------------------------------- expected value
export interface Edge { r: number | null; winRate: number | null; rr: number | null; n: number; text: string }

/** Expected value per trade in R, from the replayed hit rate (target before stop) and the plan's R:R. */
export function edge(hitTarget: number | null, n: number, rr: number | null): Edge {
  if (hitTarget === null || rr === null || !Number.isFinite(rr)) return { r: null, winRate: hitTarget, rr, n, text: "Not enough data for an expected value yet." };
  const ev = hitTarget * rr - (1 - hitTarget);
  const few = n < 6;
  return {
    r: ev, winRate: hitTarget, rr, n,
    text: `${Math.round(hitTarget * 100)}% of past buy signals reached the target before the stop; at ${rr.toFixed(1)}× reward/risk that's ${ev >= 0 ? "+" : "−"}${Math.abs(ev).toFixed(2)}R per trade${few ? ` (only ${n} signals, treat with care)` : ""}.`,
  };
}

const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: v < 10 ? 4 : v < 1000 ? 2 : 0 });
