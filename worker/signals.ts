// Signal watcher: runs the same analysis as the Quant chart in the background (a couple of
// assets per cron run, to stay inside the Workers CPU budget):
//   • the daily verdict (Buy zone: active, Get ready, Neutral…) with the buy levels,
//   • the hourly entry trigger at the buy zone, and the trend on each timeframe.
// It pushes when a verdict changes (confirmed on two checks in a row, at most once a day per
// asset) and when an entry trigger fires (at most every 12 hours per asset). Assets whose
// trigger is armed are checked more often. Every confirmed change is logged.
// The same rows feed the watchlist ("scanner"), so the list and the chart always agree.
//
// Mechanical signals, not financial advice.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { getHistory, getQuote, getQuotes } from "./prices";
import { pushAll } from "./push";
import { universe, getSettings } from "./quant";
import { deepAnalyze, toBars } from "../src/quant/deep";
import { withLivePrice } from "../src/quant/live";
import { mtf, trigger, type Trigger } from "../src/quant/edge";
import { resampleMs } from "../src/quant/ta";
import { perpCoin } from "../src/quant/liq";
import { snapshotPerps } from "./perp";
import { eventsFor } from "./events";
import { eventRisk, reactions } from "../src/quant/events";

const DAY = 86_400_000, HOUR = 3_600_000;
const PER_RUN = 2;                     // assets analysed per 5-minute cron run
const RECHECK_MS = 20 * 60_000;        // normal re-check interval per asset
const RECHECK_ARMED_MS = 10 * 60_000;  // faster while price sits at the buy zone
const CONFIRM = 2;                     // a new verdict must show up this many checks in a row
const NOTIFY_GAP_MS = 20 * HOUR;       // at most one verdict push per asset per day
const TRIGGER_GAP_MS = 12 * HOUR;      // at most one trigger push per asset per 12 hours
const SCAN_FRESH_PER_REQUEST = 3;      // assets the scanner may analyse on demand per request

/** Everything the watchlist and the pushes need about one asset. */
export interface SignalNow {
  label: string; tone: "up" | "flat" | "down"; score: number; text: string;
  price: number; b1: number | null; stop: number | null; t1: number | null; rr: number | null;
  zone: { lo: number; hi: number } | null; status: string; keyOk: number; keyN: number;
  trigger: Pick<Trigger, "state" | "label" | "text" | "reasons" | "entry" | "stop"> | null;
  mtf: { tf: string; trend: string }[]; mtfScore: number; regime: string | null;
  event: { level: string; text: string; at: number | null } | null;
}

/** The chart's verdict and hourly trigger for one asset, computed on the server with the live price. */
export async function signalFor(env: Env, symbol: string, type: string): Promise<SignalNow | null> {
  const benchSym = type === "crypto" ? (symbol === "BTC-USD" ? "^GSPC" : "BTC-USD") : "^GSPC";
  const [d0, w0, b, h0, q] = await Promise.all([
    getHistory(env, symbol, "2Y"),
    getHistory(env, symbol, "ALL").catch(() => null),
    getHistory(env, benchSym, "2Y").catch(() => null),
    getHistory(env, symbol, "H1").catch(() => null),
    getQuote(env, symbol).catch(() => null),
  ]);
  const d = withLivePrice(d0, q?.price, q?.time, DAY);
  const w = w0 ? withLivePrice(w0, q?.price, q?.time, 7 * DAY) : null;
  const ev = type === "stock" ? await eventsFor(env, symbol).catch(() => null) : null;
  const rx = ev?.info?.history.length ? reactions(d.t, d.c, ev.info.history) : [];
  const risk = ev ? eventRisk(ev.events, symbol, { hasEarnings: true, avgMove: rx.length ? rx.reduce((a, x) => a + Math.abs(x.move), 0) / rx.length : null }) : null;
  const r = deepAnalyze(d, w, b, benchSym === "^GSPC" ? "S&P 500" : "Bitcoin", { events: risk });
  if (!r) return null;
  const hb = h0 && h0.c.length >= 40 ? toBars(withLivePrice(h0, q?.price, q?.time, HOUR)) : null;
  const tr = trigger(hb, r);
  const db = toBars(d);
  const m = mtf([["1W", w && w.c.length > 60 ? toBars(w) : null], ["1D", db], ["4H", hb ? resampleMs(hb, 4 * HOUR) : null], ["1H", hb]]);
  const tier = r.plan.tiers.find((t) => !t.now) ?? r.plan.tiers[0];
  const keys = r.checklist.filter((c) => c.weight === 3);
  return {
    label: r.verdict.label, tone: r.verdict.tone, score: r.verdict.score, text: r.verdict.text,
    price: r.price, b1: tier?.limit ?? null, stop: r.plan.stop, t1: r.plan.targets[0]?.price ?? null, rr: r.plan.targets[0]?.rr ?? null,
    zone: tier ? { lo: tier.zone.lo, hi: tier.zone.hi } : null, status: r.plan.status,
    keyOk: keys.filter((c) => c.ok).length, keyN: keys.length,
    trigger: { state: tr.state, label: tr.label, text: tr.text, reasons: tr.reasons, entry: tr.entry, stop: tr.stop },
    mtf: m ? m.rows.map((x) => ({ tf: x.tf, trend: x.trend })) : [], mtfScore: m?.score ?? 0,
    regime: r.regime?.state ?? null,
    event: risk && risk.level !== "unknown" ? { level: risk.level, text: risk.text, at: risk.next?.at ?? null } : null,
  };
}

interface StateRow {
  symbol: string; label: string; tone: string; score: number; price: number;
  pending: string | null; pending_n: number; at: number; notified_at: number | null;
  data: string | null; trig_at: number | null;
}

const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: v < 10 ? 4 : v < 1000 ? 2 : 0 });
const tick = (s: string) => s.replace(/\d*-USD$/, "");
const parse = (x: string | null): SignalNow | null => { try { return x ? JSON.parse(x) as SignalNow : null; } catch { return null; } };

/** Store a first look at an asset (no push). */
function firstLook(env: Env, symbol: string, now: number, s: SignalNow) {
  return [
    env.DB.prepare("INSERT INTO signal_state (symbol, label, tone, score, price, pending, pending_n, at, data) VALUES (?, ?, ?, ?, ?, NULL, 0, ?, ?) ON CONFLICT(symbol) DO UPDATE SET label = excluded.label, tone = excluded.tone, score = excluded.score, price = excluded.price, pending = NULL, pending_n = 0, at = excluded.at, data = excluded.data")
      .bind(symbol, s.label, s.tone, s.score, s.price, now, JSON.stringify(s)),
    logStmt(env, symbol, now, s, null),
  ];
}

/** Check one asset: update its row, confirm verdict changes, fire trigger pushes. */
async function checkOne(env: Env, x: { symbol: string; type: string }, prev: StateRow | undefined, notify: boolean, now: number) {
  let s: SignalNow | null = null;
  try { s = await signalFor(env, x.symbol, x.type); } catch (e) { console.warn("signal failed", x.symbol, (e as Error).message); }
  if (!s) {
    // Not enough history: remember we looked, so the asset doesn't block the queue.
    if (prev) await env.DB.prepare("UPDATE signal_state SET at = ? WHERE symbol = ?").bind(now, x.symbol).run();
    else await env.DB.prepare("INSERT INTO signal_state (symbol, label, tone, score, price, pending, pending_n, at) VALUES (?, 'No data', 'flat', 0, 0, NULL, 0, ?)").bind(x.symbol, now).run();
    return null;
  }
  if (!prev || prev.label === "No data") { await env.DB.batch(firstLook(env, x.symbol, now, s)); return s; }

  // Entry trigger: push when it newly fires.
  const was = parse(prev.data)?.trigger?.state ?? null;
  let trigAt = prev.trig_at;
  if (s.trigger?.state === "triggered" && was !== "triggered" && notify && (!trigAt || now - trigAt >= TRIGGER_GAP_MS)) {
    trigAt = now;
    const t = s.trigger;
    await pushAll(env, {
      title: `${tick(x.symbol)}: entry trigger at the buy zone`,
      body: `${t.entry !== null ? `Around ${fmt(t.entry)}` : `Price ${fmt(s.price)}`}${t.stop !== null ? `, stop ${fmt(t.stop)}` : ""}. ${t.reasons[0] ?? t.text}`.slice(0, 240),
      url: `/#/quant/analysis/${encodeURIComponent(x.symbol)}`, tag: `trigger-${x.symbol}`,
    }).catch((e) => console.warn("push failed", e));
  }

  if (s.label === prev.label) {
    await env.DB.prepare("UPDATE signal_state SET score = ?, price = ?, pending = NULL, pending_n = 0, at = ?, data = ?, trig_at = ? WHERE symbol = ?")
      .bind(s.score, s.price, now, JSON.stringify(s), trigAt, x.symbol).run();
    return s;
  }
  const n = prev.pending === s.label ? prev.pending_n + 1 : 1;
  if (n < CONFIRM) {
    await env.DB.prepare("UPDATE signal_state SET pending = ?, pending_n = ?, at = ?, data = ?, trig_at = ? WHERE symbol = ?")
      .bind(s.label, n, now, JSON.stringify({ ...s, label: prev.label, tone: prev.tone }), trigAt, x.symbol).run();
    return s;
  }
  // Confirmed verdict change.
  const canNotify = notify && (!prev.notified_at || now - prev.notified_at >= NOTIFY_GAP_MS);
  await env.DB.batch([
    env.DB.prepare("UPDATE signal_state SET label = ?, tone = ?, score = ?, price = ?, pending = NULL, pending_n = 0, at = ?, notified_at = ?, data = ?, trig_at = ? WHERE symbol = ?")
      .bind(s.label, s.tone, s.score, s.price, now, canNotify ? now : prev.notified_at, JSON.stringify(s), trigAt, x.symbol),
    logStmt(env, x.symbol, now, s, prev.label),
  ]);
  if (canNotify) {
    const levels = s.tone === "up" && s.b1 !== null ? ` Buy level ${fmt(s.b1)}${s.stop !== null ? `, stop ${fmt(s.stop)}` : ""}.` : "";
    await pushAll(env, {
      title: `${tick(x.symbol)}: ${prev.label} → ${s.label}`,
      body: `Price ${fmt(s.price)}.${levels} ${s.text}`.slice(0, 240),
      url: `/#/quant/analysis/${encodeURIComponent(x.symbol)}`, tag: `signal-${x.symbol}`,
    }).catch((e) => console.warn("push failed", e));
  }
  return s;
}

const isArmed = (r: StateRow | undefined) => { const t = parse(r?.data ?? null)?.trigger?.state; return t === "armed" || t === "triggered"; };

/** Cron: check the most overdue couple of assets (armed ones more often). */
export async function watchSignals(env: Env) {
  const settings = await getSettings(env);
  const list = await universe(env, settings.includeHeld);
  if (!list.length) return;
  // Hourly open-interest snapshots for the crypto on the list (one Hyperliquid call).
  await snapshotPerps(env, list.filter((x) => x.type === "crypto").map((x) => perpCoin(x.symbol)).filter((c): c is string => !!c))
    .catch((e) => console.warn("perp snapshot failed", (e as Error).message));
  const { results } = await env.DB.prepare("SELECT * FROM signal_state").all<StateRow>();
  const state = new Map(results.map((r) => [r.symbol, r]));
  const now = Date.now();
  const due = (x: { symbol: string }) => { const r = state.get(x.symbol); return (r?.at ?? 0) + (isArmed(r) ? RECHECK_ARMED_MS : RECHECK_MS); };
  const todo = list.filter((x) => now >= due(x)).sort((a, b) => due(a) - due(b)).slice(0, PER_RUN);
  for (const x of todo) await checkOne(env, x, state.get(x.symbol), settings.notify, now);
  // Keep the log bounded (about a year of changes is plenty).
  await env.DB.prepare("DELETE FROM signal_log WHERE at < ?").bind(now - 400 * DAY).run();
}

function logStmt(env: Env, symbol: string, at: number, s: SignalNow, from: string | null) {
  return env.DB.prepare("INSERT INTO signal_log (symbol, at, from_label, label, tone, score, price, b1, stop, t1) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(symbol, at, from, s.label, s.tone, s.score, s.price, s.b1, s.stop, s.t1);
}

export const signals = new Hono<AppEnv>();

/**
 * Scanner: every watched asset with its live quote and latest signal. Assets never checked
 * before are analysed on the spot, a few per request; `missing` tells the app to ask again.
 */
signals.get("/", async (c) => {
  const settings = await getSettings(c.env);
  const list = await universe(c.env, settings.includeHeld);
  const { results } = await c.env.DB.prepare("SELECT * FROM signal_state").all<StateRow>();
  const state = new Map(results.map((r) => [r.symbol, r]));
  const now = Date.now();
  const fresh = list.filter((x) => !state.has(x.symbol)).slice(0, SCAN_FRESH_PER_REQUEST);
  for (const x of fresh) {
    const s = await checkOne(c.env, x, undefined, false, now);
    state.set(x.symbol, { symbol: x.symbol, label: s?.label ?? "No data", tone: s?.tone ?? "flat", score: s?.score ?? 0, price: s?.price ?? 0, pending: null, pending_n: 0, at: now, notified_at: null, data: s ? JSON.stringify(s) : null, trig_at: null });
  }
  const quotes = await getQuotes(c.env, list.map((x) => x.symbol));
  const items = list.map((x) => {
    const r = state.get(x.symbol), q = quotes[x.symbol];
    return {
      symbol: x.symbol, name: x.name, type: x.type, watched: x.watched, held: x.held,
      price: q?.price ?? r?.price ?? null, changePct: q?.changePct ?? null, spark: q?.spark ?? [],
      checkedAt: r?.at ?? null, pending: r?.pending ?? null,
      signal: r && r.label !== "No data" ? parse(r.data) ?? { label: r.label, tone: r.tone, score: r.score } : null,
      noData: r?.label === "No data",
    };
  });
  return c.json({ settings, items, missing: list.filter((x) => !state.has(x.symbol)).length });
});

/** Logged signal changes for one asset (newest first). */
signals.get("/:symbol", async (c) => {
  const symbol = c.req.param("symbol");
  const { results } = await c.env.DB.prepare("SELECT at, from_label, label, tone, score, price, b1, stop, t1 FROM signal_log WHERE symbol = ? ORDER BY at DESC LIMIT 50").bind(symbol).all();
  const st = await c.env.DB.prepare("SELECT label, tone, at, pending FROM signal_state WHERE symbol = ?").bind(symbol).first();
  return c.json({ state: st ?? null, log: results });
});
