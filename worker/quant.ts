// "Quant desk": rule-based technical analysis for watchlist (and optionally held) assets.
// Five factors -> a score from -100 to +100 -> Strong buy / Buy / Hold / Weak / Avoid,
// with entry/stop/target levels from volatility (ATR) and an honest backtest of the signal.
// These are mechanical signals, not financial advice.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { cached, getHistory, getQuotes, type Series } from "./prices";
import { loadAll, position } from "./portfolio";
import { pushAll } from "./push";
import { HORIZON, LABEL, buildInd, factors, lookup, signalOf, type Signal } from "../src/quant/core";
export { signalOf, type Signal };

function stats(xs: number[]) {
  if (!xs.length) return { n: 0, avg: null as number | null, win: null as number | null };
  return { n: xs.length, avg: xs.reduce((a, b) => a + b, 0) / xs.length, win: xs.filter((v) => v > 0).length / xs.length };
}

export async function analyze(env: Env, symbol: string, name: string, type: string, currency: string) {
  // Durable: alerts read this KV entry directly. ~4 writes/day per asset.
  return cached(env, `quant:v1:${symbol}`, 6 * 3600, async () => {
    const benchSym = type === "crypto" ? (symbol === "BTC-USD" ? "^GSPC" : "BTC-USD") : "^GSPC";
    const [s, b] = await Promise.all([getHistory(env, symbol, "2Y"), getHistory(env, benchSym, "2Y").catch(() => null)]);
    if (!s || s.c.length < 60) return null;
    const c = s.c, hiA = s.h ?? c, loA = s.l ?? c;
    const x = buildInd(c, hiA, loA, s.t.map((t) => (b ? lookup(b, t) : null)));
    const n = c.length, k = n - 1;
    const f = factors(x, k);
    if (f.score === null) return null;

    // Backtest: forward return over HORIZON bars after each past day, split by signal.
    const fwdBuy: number[] = [], fwdStrong: number[] = [], fwdAll: number[] = [];
    for (let i = 60; i < n - HORIZON; i++) {
      const fi = factors(x, i);
      if (fi.score === null) continue;
      const fwd = c[i + HORIZON] / c[i] - 1;
      fwdAll.push(fwd);
      if (fi.score >= 15) fwdBuy.push(fwd);
      if (fi.score >= 40) fwdStrong.push(fwd);
    }

    const price = c[k], A = x.a[k] ?? price * 0.02, s20 = x.s20[k] ?? price;
    const entryHigh = price;
    const entryLow = Math.max(Math.min(price, s20) - 0.5 * A, x.lo[k] ?? 0);
    const mid = (entryLow + entryHigh) / 2;
    const stop = mid - 2 * A;
    const target = Math.max(price + 3 * A, x.up[k] ?? 0);
    const reasons: { text: string; tone: "up" | "down" | "flat" }[] = [];
    const p = f.parts;
    if (x.s200[k] != null) {
      reasons.push(price > x.s200[k]! ? { text: "Above its 200-day average (long-term uptrend)", tone: "up" } : { text: "Below its 200-day average (long-term downtrend)", tone: "down" });
      const cross = x.s50[k]! > x.s200[k]!;
      const crossedRecently = x.s50[k - 10] != null && x.s200[k - 10] != null && (x.s50[k - 10]! > x.s200[k - 10]!) !== cross;
      reasons.push(cross ? { text: `50-day above 200-day${crossedRecently ? " — golden cross in the last 2 weeks" : ""}`, tone: "up" } : { text: `50-day below 200-day${crossedRecently ? " — death cross in the last 2 weeks" : ""}`, tone: "down" });
    }
    const r = x.r[k];
    if (r != null) reasons.push(r > 70 ? { text: `RSI ${r.toFixed(0)}: overbought, wait for a pullback`, tone: "down" } : r < 30 ? { text: `RSI ${r.toFixed(0)}: oversold, bounce possible`, tone: "up" } : { text: `RSI ${r.toFixed(0)}: ${r >= 55 ? "healthy momentum" : r >= 45 ? "neutral" : "soft momentum"}`, tone: r >= 55 ? "up" : r >= 45 ? "flat" : "down" });
    const h = x.hist[k];
    if (h != null && x.hist[k - 1] != null) reasons.push({ text: `MACD ${h > 0 ? "above" : "below"} its signal and ${h > x.hist[k - 1]! ? "improving" : "weakening"}`, tone: h > 0 ? "up" : "down" });
    if (f.pctB != null) reasons.push(f.pctB < 0.3 ? { text: "Near the lower Bollinger band: relatively cheap entry", tone: "up" } : f.pctB > 0.8 ? { text: "Near the upper Bollinger band: stretched, entry is expensive", tone: "down" } : { text: "Mid-band: no timing edge", tone: "flat" });
    if (f.ret3m != null && f.bench3m != null) {
      const d = (f.ret3m - f.bench3m) * 100;
      reasons.push({ text: `${d >= 0 ? "Beat" : "Lagged"} ${benchSym === "^GSPC" ? "the S&P 500" : "Bitcoin"} by ${Math.abs(d).toFixed(1)} pts over 3 months`, tone: d >= 0 ? "up" : "down" });
    }
    if (f.pos != null) reasons.push(f.pos > 0.95 ? { text: "At a 52-week high", tone: (p.trend ?? 0) > 0 ? "up" : "flat" } : f.pos < 0.1 ? { text: "Near a 52-week low", tone: (p.trend ?? 0) < 0 ? "down" : "flat" } : { text: `${Math.round(f.pos * 100)}% of its 52-week range`, tone: "flat" });

    const tail = 130;
    const signal = signalOf(f.score);
    return {
      symbol, name, type, currency, benchmark: benchSym, asOf: s.t[k],
      price, changePct: n > 1 ? (c[k] / c[k - 1] - 1) * 100 : 0,
      score: f.score, signal, label: LABEL[signal],
      parts: Object.fromEntries(Object.entries(p).map(([k2, v]) => [k2, v === null ? null : Math.round(v * 100) / 100])),
      reasons,
      indicators: {
        rsi: r, macdHist: h, sma20: x.s20[k], sma50: x.s50[k], sma200: x.s200[k], pctB: f.pctB, atr: A,
        ret3m: f.ret3m, bench3m: f.bench3m, high52: f.hi52, low52: f.lo52,
      },
      levels: { entryLow, entryHigh, stop, target, rr: (target - price) / Math.max(1e-9, price - stop) },
      backtest: { horizon: HORIZON, buy: stats(fwdBuy), strong: stats(fwdStrong), all: stats(fwdAll) },
      chart: { t: s.t.slice(-tail), c: c.slice(-tail), s50: x.s50.slice(-tail), s200: x.s200.slice(-tail), up: x.up.slice(-tail), lo: x.lo.slice(-tail) },
    };
  }, { durable: true });
}
export type QuantResult = NonNullable<Awaited<ReturnType<typeof analyze>>>;

type Settings = { includeHeld: boolean; notify: boolean };
const SETTINGS = "quant:settings";
const getSettings = async (env: Env): Promise<Settings> => ({ includeHeld: false, notify: true, ...((await env.CACHE.get<Settings>(SETTINGS, "json")) ?? {}) });

async function universe(env: Env, includeHeld: boolean) {
  const { assets, bySym } = await loadAll(env);
  const { results } = await env.DB.prepare("SELECT w.symbol, a.name, a.type, a.currency FROM watchlist w JOIN assets a USING (symbol)").all<{ symbol: string; name: string; type: string; currency: string }>();
  const held = [...bySym.entries()].filter(([, t]) => position(t).qty > 0).map(([s]) => s);
  const list = new Map(results.map((r) => [r.symbol, { ...r, watched: true, held: held.includes(r.symbol) }]));
  if (includeHeld) for (const s of held) if (!list.has(s)) {
    const a = assets.get(s)!;
    list.set(s, { symbol: s, name: a.name, type: a.type, currency: a.currency, watched: false, held: true });
  }
  return [...list.values()].filter((x) => !/=X$|^\^/.test(x.symbol)).slice(0, 30);
}

async function analyzeOne(env: Env, x: { symbol: string; name: string; type: string; currency: string; watched: boolean; held: boolean }) {
  const [r, quotes] = await Promise.all([analyze(env, x.symbol, x.name, x.type, x.currency), getQuotes(env, [x.symbol])]);
  if (!r) return null;
  const q = quotes[x.symbol];
  const ok = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
  return { ...r, watched: x.watched, held: x.held, livePrice: ok(q?.price) ? q!.price : r.price, liveChangePct: ok(q?.changePct) ? q!.changePct : ok(r.changePct) ? r.changePct : 0 };
}

/**
 * Cron: after the US close, work through the list a few assets per run (to stay inside the
 * Workers CPU budget), then notify once when an asset turned to Buy/Strong buy.
 */
export async function dailyQuant(env: Env) {
  const now = new Date();
  if (now.getUTCHours() < 21) return;
  const today = now.toISOString().slice(0, 10);
  type Run = { date: string; done: string[]; signals: Record<string, { signal: Signal; label: string; score: number }>; notified: boolean };
  let run = (await env.CACHE.get<Run>("quant:run", "json")) ?? null;
  if (!run || run.date !== today) run = { date: today, done: [], signals: {}, notified: false };
  if (run.notified) return;
  const settings = await getSettings(env);
  const list = await universe(env, settings.includeHeld);
  const todo = list.filter((x) => !run!.done.includes(x.symbol)).slice(0, 3);
  for (const x of todo) {
    try {
      // Fresh analysis for today: drop any cached result first.
      await env.CACHE.delete(`quant:v1:${x.symbol}`);
      const r = await analyze(env, x.symbol, x.name, x.type, x.currency);
      if (r) run.signals[x.symbol] = { signal: r.signal, label: r.label, score: r.score };
    } catch (e) { console.warn("quant failed", x.symbol, (e as Error).message); }
    run.done.push(x.symbol);
  }
  if (list.every((x) => run!.done.includes(x.symbol))) {
    const prev = (await env.CACHE.get<Record<string, Signal>>("quant:signals", "json")) ?? {};
    const upgrades: string[] = [];
    for (const [sym, v] of Object.entries(run.signals)) {
      const was = prev[sym];
      const isBuy = v.signal === "buy" || v.signal === "strong_buy";
      if (isBuy && was && (was !== v.signal) && !(was === "strong_buy" && v.signal === "buy")) upgrades.push(`${sym.replace(/-USD$/, "")} → ${v.label} (${v.score})`);
    }
    await env.CACHE.put("quant:signals", JSON.stringify(Object.fromEntries(Object.entries(run.signals).map(([k, v]) => [k, v.signal]))));
    if (settings.notify && upgrades.length) {
      await pushAll(env, { title: "Quant desk: new buy signals", body: upgrades.join(" · "), url: "/#/agents", tag: "quant" }).catch(() => {});
    }
    run.notified = true;
  }
  await env.CACHE.put("quant:run", JSON.stringify(run), { expirationTtl: 3 * 86_400 });
}

export const quant = new Hono<AppEnv>();

/** The list to analyse (cheap). The client then fetches each asset's analysis separately. */
quant.get("/", async (c) => {
  const settings = await getSettings(c.env);
  return c.json({ settings, items: await universe(c.env, settings.includeHeld) });
});

quant.get("/item/:symbol", async (c) => {
  const symbol = c.req.param("symbol");
  const settings = await getSettings(c.env);
  const x = (await universe(c.env, true)).find((u) => u.symbol === symbol);
  if (!x || (!x.watched && !settings.includeHeld)) return c.json({ error: "Not on your watchlist" }, 404);
  const r = await analyzeOne(c.env, x);
  return r ? c.json(r) : c.json({ error: "Not enough price history yet" }, 422);
});

quant.put("/settings", async (c) => {
  const b = await c.req.json<Partial<Settings>>();
  const cur = await getSettings(c.env);
  const next = { includeHeld: typeof b.includeHeld === "boolean" ? b.includeHeld : cur.includeHeld, notify: typeof b.notify === "boolean" ? b.notify : cur.notify };
  await c.env.CACHE.put(SETTINGS, JSON.stringify(next));
  return c.json(next);
});

// Exported for tests / reuse.
export const _internal = { factors, signalOf };
