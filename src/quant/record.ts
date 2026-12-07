// Track record: replay the chart's own signal on past data and check what happened next.
//
// Every few days in the history we run the full analysis using only the prices known on that
// day (no peeking ahead), note the signal, and then look at the following weeks: was price
// higher 20 trading days later, and did it reach the first target before the stop?
// A new "buy" signal is counted once per episode (when it first appears), so a signal that
// stays on for weeks doesn't get counted many times.
import { deepAnalyze, type SeriesLike } from "./deep";

export interface RecordEvent { t: number; label: string; tone: "up" | "flat" | "down"; price: number; fwd: number | null; hit: "target" | "stop" | "open" | null }
export interface RecordBucket { n: number; up: number | null; med: number | null; avg: number | null; hitTarget: number | null }
export interface TrackRecord {
  horizon: number; step: number; from: number; to: number;
  buy: RecordBucket; avoid: RecordBucket; all: RecordBucket;
  events: RecordEvent[];
}

const HORIZON = 20;     // trading days to judge a signal by
const MAX_HOLD = 60;    // days to wait for target or stop
const WARMUP = 250;     // the analysis needs about a year of history first

function slice<S extends SeriesLike>(s: S, n: number): SeriesLike {
  return { t: s.t.slice(0, n), c: s.c.slice(0, n), o: s.o?.slice(0, n), h: s.h?.slice(0, n), l: s.l?.slice(0, n), v: s.v?.slice(0, n) };
}
function upTo(s: SeriesLike | null, t: number): SeriesLike | null {
  if (!s) return null;
  let n = 0;
  while (n < s.t.length && s.t[n] <= t) n++;
  return n ? slice(s, n) : null;
}
function bucket(xs: { fwd: number | null; hit: RecordEvent["hit"] }[]): RecordBucket {
  const f = xs.map((x) => x.fwd).filter((v): v is number => v !== null).sort((a, b) => a - b);
  const decided = xs.filter((x) => x.hit === "target" || x.hit === "stop");
  return {
    n: f.length,
    up: f.length ? f.filter((v) => v > 0).length / f.length : null,
    med: f.length ? f[Math.floor(f.length / 2)] : null,
    avg: f.length ? f.reduce((a, b) => a + b, 0) / f.length : null,
    hitTarget: decided.length ? decided.filter((x) => x.hit === "target").length / decided.length : null,
  };
}

/** Outcome after bar i: return after HORIZON bars, and whether target or stop came first. */
function outcome(d: SeriesLike, i: number, stop: number | null, target: number | null) {
  const n = d.c.length, h = d.h ?? d.c, l = d.l ?? d.c;
  const fwd = i + HORIZON < n ? d.c[i + HORIZON] / d.c[i] - 1 : null;
  let hit: RecordEvent["hit"] = null;
  if (stop !== null && target !== null) {
    hit = "open";
    for (let j = i + 1; j < Math.min(n, i + 1 + MAX_HOLD); j++) {
      if (l[j] <= stop) { hit = "stop"; break; }
      if (h[j] >= target) { hit = "target"; break; }
    }
    if (hit === "open" && i + MAX_HOLD < n) hit = null; // timed out: neither
  }
  return { fwd, hit };
}

/**
 * Replay the signal. Runs the analysis about (history − 1 year) / step times, so it is done in
 * small chunks between frames (`yieldEvery`) to keep the app responsive.
 */
export async function trackRecord(daily: SeriesLike, weekly: SeriesLike | null, bench: SeriesLike | null, benchName: string,
  opts: { step?: number; signal?: AbortSignal; yieldEvery?: number } = {}): Promise<TrackRecord | null> {
  const step = opts.step ?? 4, n = daily.c.length;
  if (n < WARMUP + HORIZON + step) return null;
  const events: RecordEvent[] = [];
  const all: { fwd: number | null; hit: RecordEvent["hit"] }[] = [];
  let prevTone: string | null = null, k = 0;
  for (let i = WARMUP; i < n - 1; i += step) {
    if (opts.signal?.aborted) return null;
    if (++k % (opts.yieldEvery ?? 6) === 0) await new Promise((r) => setTimeout(r, 0));
    const d = slice(daily, i + 1);
    const r = deepAnalyze(d, upTo(weekly, daily.t[i]), upTo(bench, daily.t[i]), benchName);
    if (!r) continue;
    const tone = r.verdict.tone;
    const o = outcome(daily, i, r.plan.stop, r.plan.targets[0]?.price ?? null);
    all.push({ fwd: o.fwd, hit: null });
    // Count a signal when it starts (tone changes), not every sample while it lasts.
    if (tone !== prevTone && tone !== "flat") events.push({ t: daily.t[i], label: r.verdict.label, tone, price: daily.c[i], ...o });
    prevTone = tone;
  }
  return {
    horizon: HORIZON, step, from: daily.t[WARMUP], to: daily.t[n - 1],
    buy: bucket(events.filter((e) => e.tone === "up")),
    avoid: bucket(events.filter((e) => e.tone === "down")),
    all: bucket(all),
    events: events.reverse(),
  };
}
