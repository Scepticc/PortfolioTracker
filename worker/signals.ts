// Signal watcher: runs the same deep analysis as the Quant chart in the background (a couple
// of assets per cron run, to stay inside the Workers CPU budget) and sends one push when an
// asset's signal changes, e.g. "HYPE: Neutral → Buy zone: active". Every confirmed change is
// logged, which gives each asset a live track record.
//
// Mechanical signals, not financial advice.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { getHistory, getQuote } from "./prices";
import { pushAll } from "./push";
import { universe, getSettings } from "./quant";
import { deepAnalyze } from "../src/quant/deep";
import { withLivePrice } from "../src/quant/live";

const DAY = 86_400_000;
const PER_RUN = 2;                 // assets analysed per 5-minute cron run
const RECHECK_MS = 20 * 60_000;    // don't re-analyse an asset more often than this
const CONFIRM = 2;                 // a new signal must show up this many checks in a row
const NOTIFY_GAP_MS = 20 * 3_600_000; // at most one push per asset per day

export interface SignalNow {
  label: string; tone: "up" | "flat" | "down"; score: number; text: string;
  price: number; b1: number | null; stop: number | null; t1: number | null;
}

/** The chart's verdict for one asset, computed on the server with the live price. */
export async function signalFor(env: Env, symbol: string, type: string): Promise<SignalNow | null> {
  const benchSym = type === "crypto" ? (symbol === "BTC-USD" ? "^GSPC" : "BTC-USD") : "^GSPC";
  const [d0, w0, b, q] = await Promise.all([
    getHistory(env, symbol, "2Y"),
    getHistory(env, symbol, "ALL").catch(() => null),
    getHistory(env, benchSym, "2Y").catch(() => null),
    getQuote(env, symbol).catch(() => null),
  ]);
  const d = withLivePrice(d0, q?.price, q?.time, DAY);
  const w = w0 ? withLivePrice(w0, q?.price, q?.time, 7 * DAY) : null;
  const r = deepAnalyze(d, w, b, benchSym === "^GSPC" ? "S&P 500" : "Bitcoin");
  if (!r) return null;
  const b1 = r.plan.tiers.find((t) => !t.now)?.limit ?? r.plan.tiers[0]?.limit ?? null;
  return {
    label: r.verdict.label, tone: r.verdict.tone, score: r.verdict.score, text: r.verdict.text,
    price: r.price, b1, stop: r.plan.stop, t1: r.plan.targets[0]?.price ?? null,
  };
}

interface StateRow {
  symbol: string; label: string; tone: string; score: number; price: number;
  pending: string | null; pending_n: number; at: number; notified_at: number | null;
}

const fmt = (v: number) => v.toLocaleString("en-US", { maximumFractionDigits: v < 10 ? 4 : v < 1000 ? 2 : 0 });
const tick = (s: string) => s.replace(/\d*-USD$/, "");

/** Cron: check the stalest couple of assets; confirm and announce signal changes. */
export async function watchSignals(env: Env) {
  const settings = await getSettings(env);
  const list = await universe(env, settings.includeHeld);
  if (!list.length) return;
  const { results } = await env.DB.prepare("SELECT * FROM signal_state").all<StateRow>();
  const state = new Map(results.map((r) => [r.symbol, r]));
  const now = Date.now();
  const todo = list
    .filter((x) => now - (state.get(x.symbol)?.at ?? 0) >= RECHECK_MS)
    .sort((a, b) => (state.get(a.symbol)?.at ?? 0) - (state.get(b.symbol)?.at ?? 0))
    .slice(0, PER_RUN);

  for (const x of todo) {
    let s: SignalNow | null = null;
    try { s = await signalFor(env, x.symbol, x.type); } catch (e) { console.warn("signal failed", x.symbol, (e as Error).message); }
    const prev = state.get(x.symbol);
    if (!s) {
      // Not enough history: remember we looked, so the asset doesn't block the queue.
      if (prev) await env.DB.prepare("UPDATE signal_state SET at = ? WHERE symbol = ?").bind(now, x.symbol).run();
      else await env.DB.prepare("INSERT INTO signal_state (symbol, label, tone, score, price, pending, pending_n, at) VALUES (?, 'No data', 'flat', 0, 0, NULL, 0, ?)").bind(x.symbol, now).run();
      continue;
    }
    if (!prev || prev.label === "No data") {
      // First look: store the current signal (and log it as the starting point), no push.
      await env.DB.batch([
        env.DB.prepare("INSERT INTO signal_state (symbol, label, tone, score, price, pending, pending_n, at) VALUES (?, ?, ?, ?, ?, NULL, 0, ?) ON CONFLICT(symbol) DO UPDATE SET label = excluded.label, tone = excluded.tone, score = excluded.score, price = excluded.price, pending = NULL, pending_n = 0, at = excluded.at")
          .bind(x.symbol, s.label, s.tone, s.score, s.price, now),
        logStmt(env, x.symbol, now, s, null),
      ]);
      continue;
    }
    if (s.label === prev.label) {
      await env.DB.prepare("UPDATE signal_state SET score = ?, price = ?, pending = NULL, pending_n = 0, at = ? WHERE symbol = ?").bind(s.score, s.price, now, x.symbol).run();
      continue;
    }
    const n = prev.pending === s.label ? prev.pending_n + 1 : 1;
    if (n < CONFIRM) {
      await env.DB.prepare("UPDATE signal_state SET pending = ?, pending_n = ?, at = ? WHERE symbol = ?").bind(s.label, n, now, x.symbol).run();
      continue;
    }
    // Confirmed change.
    const canNotify = settings.notify && (!prev.notified_at || now - prev.notified_at >= NOTIFY_GAP_MS);
    await env.DB.batch([
      env.DB.prepare("UPDATE signal_state SET label = ?, tone = ?, score = ?, price = ?, pending = NULL, pending_n = 0, at = ?, notified_at = ? WHERE symbol = ?")
        .bind(s.label, s.tone, s.score, s.price, now, canNotify ? now : prev.notified_at, x.symbol),
      logStmt(env, x.symbol, now, s, prev.label),
    ]);
    if (canNotify) {
      const levels = s.tone === "up" && s.b1 !== null ? ` Buy level ${fmt(s.b1)}${s.stop !== null ? `, stop ${fmt(s.stop)}` : ""}.` : "";
      await pushAll(env, {
        title: `${tick(x.symbol)}: ${prev.label} → ${s.label}`,
        body: `Price ${fmt(s.price)}.${levels} ${s.text}`.slice(0, 240),
        url: `/#/quant/analysis/${encodeURIComponent(x.symbol)}`,
        tag: `signal-${x.symbol}`,
      }).catch((e) => console.warn("push failed", e));
    }
  }
  // Keep the log bounded (about a year of changes is plenty).
  await env.DB.prepare("DELETE FROM signal_log WHERE at < ?").bind(now - 400 * DAY).run();
}

function logStmt(env: Env, symbol: string, at: number, s: SignalNow, from: string | null) {
  return env.DB.prepare("INSERT INTO signal_log (symbol, at, from_label, label, tone, score, price, b1, stop, t1) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
    .bind(symbol, at, from, s.label, s.tone, s.score, s.price, s.b1, s.stop, s.t1);
}

export const signals = new Hono<AppEnv>();

/** Logged signal changes for one asset (newest first), with how price has moved since. */
signals.get("/:symbol", async (c) => {
  const symbol = c.req.param("symbol");
  const { results } = await c.env.DB.prepare("SELECT at, from_label, label, tone, score, price, b1, stop, t1 FROM signal_log WHERE symbol = ? ORDER BY at DESC LIMIT 50").bind(symbol).all();
  const st = await c.env.DB.prepare("SELECT label, tone, at, pending FROM signal_state WHERE symbol = ?").bind(symbol).first();
  return c.json({ state: st ?? null, log: results });
});
