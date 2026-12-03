// Data health: live probes of every external source and internal service, a log of recent
// real-world failures (from the price cache, cron jobs, push), and cron heartbeats.
// Health is stored in D1 (100k writes/day on the free plan) rather than KV (1k/day).
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { UA, YF, isMock, getQuote, getHistory, search, setErrorReporter } from "./prices";

const lastWrite = new Map<string, number>();

/** Record a failure (throttled to one write per source per minute). */
export async function recordError(env: Env, source: string, msg: string) {
  const now = Date.now();
  if (now - (lastWrite.get(source) ?? 0) < 60_000) return;
  lastWrite.set(source, now);
  await env.DB.prepare(
    "INSERT INTO health (source, last_err, err_msg, err_count) VALUES (?, ?, ?, 1) ON CONFLICT(source) DO UPDATE SET last_err = excluded.last_err, err_msg = excluded.err_msg, err_count = err_count + 1",
  ).bind(source, now, msg.slice(0, 300)).run();
}

export async function recordOk(env: Env, source: string, ms?: number) {
  await env.DB.prepare(
    "INSERT INTO health (source, last_ok, ms) VALUES (?, ?, ?) ON CONFLICT(source) DO UPDATE SET last_ok = excluded.last_ok, ms = COALESCE(excluded.ms, ms)",
  ).bind(source, Date.now(), ms ?? null).run();
}

setErrorReporter(recordError);

type Probe = { source: string; label: string; ok: boolean; ms: number; detail: string; warn?: boolean };

async function timed(source: string, label: string, fn: () => Promise<string>, slowMs = 3000): Promise<Probe> {
  const t0 = Date.now();
  try {
    const detail = await Promise.race([
      fn(),
      new Promise<string>((_, rej) => setTimeout(() => rej(new Error("timed out after 8 s")), 8000)),
    ]);
    const ms = Date.now() - t0;
    return { source, label, ok: true, ms, detail, warn: ms > slowMs };
  } catch (e) {
    return { source, label, ok: false, ms: Date.now() - t0, detail: (e as Error).message };
  }
}

async function yf(path: string) {
  const res = await fetch(`${YF}${path}`, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`HTTP ${res.status}${res.status === 429 ? " (rate limited)" : res.status === 401 || res.status === 403 ? " (blocked)" : ""}`);
  return res.json() as Promise<any>;
}

async function runProbes(env: Env): Promise<Probe[]> {
  const mock = isMock(env);
  const price = (sym: string) => async () => {
    if (mock) { const q = await getQuote(env, sym); return `${q.price.toFixed(2)} ${q.currency} (mock data)`; }
    const r = (await yf(`/v8/finance/chart/${encodeURIComponent(sym)}?range=1d&interval=1d`)).chart?.result?.[0];
    if (!r?.meta?.regularMarketPrice) throw new Error("no price in response");
    return `${r.meta.regularMarketPrice} ${r.meta.currency}`;
  };
  return Promise.all([
    timed("db", "Database (D1)", async () => {
      const r = await env.DB.prepare("SELECT (SELECT COUNT(*) FROM transactions) AS tx, (SELECT COUNT(*) FROM alerts) AS al").first<{ tx: number; al: number }>();
      return `${r?.tx ?? 0} transactions, ${r?.al ?? 0} agents`;
    }, 1000),
    timed("kv", "Cache & settings (KV)", async () => {
      const k = await env.CACHE.list({ limit: 1 });
      return `reachable${k.keys.length ? "" : " (empty)"}`;
    }, 1000),
    timed("prices", "Stock prices (Yahoo)", price("AAPL")),
    timed("prices-eu", "European ETF prices", price("VWCE.DE")),
    timed("crypto", "Crypto prices", price("BTC-USD")),
    timed("fx", "Exchange rate EUR/USD", price("EURUSD=X")),
    timed("benchmarks", "Benchmarks (S&P 500, MSCI World)", async () => `${await price("^GSPC")()} · ${await price("URTH")()}`),
    timed("history", "Price history (charts, analytics)", async () => {
      const h = await getHistory(env, "AAPL", "1M");
      if (h.c.length < 5) throw new Error("too few data points");
      return `${h.c.length} daily points`;
    }),
    timed("search", "Asset search", async () => `${(await search(env, "apple")).length} results`),
    timed("news", "News headlines", async () => {
      if (mock) return "mock data";
      const b = await yf(`/v1/finance/search?q=stock%20market&quotesCount=0&newsCount=5`);
      const n = (b.news ?? []).length;
      if (!n) throw new Error("no headlines returned");
      return `${n} headlines`;
    }),
    timed("dividends", "Dividend data", async () => {
      if (mock) return "mock data";
      const r = (await yf(`/v8/finance/chart/AAPL?range=2y&interval=1mo&events=div`)).chart?.result?.[0];
      return `${Object.keys(r?.events?.dividends ?? {}).length} payouts found for AAPL`;
    }),
    timed("kraken", "Order book (Kraken, Flow)", async () => {
      if (mock) return "mock data";
      const res = await fetch("https://api.kraken.com/0/public/Depth?pair=XBTUSD&count=5");
      const b = (await res.json()) as { error: string[] };
      if (b.error?.length) throw new Error(b.error.join(", "));
      return "order book reachable";
    }),
    timed("push", "Push notifications", async () => {
      const subs = ((await env.CACHE.get<unknown[]>("push:subs", "json")) ?? []).length;
      return subs ? `${subs} device${subs === 1 ? "" : "s"} subscribed` : "no devices yet (turn on in Agents)";
    }, 1000),
  ]);
}

export const health = new Hono<AppEnv>();

health.get("/", async (c) => {
  const [probes, log] = await Promise.all([
    runProbes(c.env),
    c.env.DB.prepare("SELECT * FROM health ORDER BY source").all<{ source: string; last_ok: number | null; last_err: number | null; err_msg: string | null; err_count: number; ms: number | null }>(),
  ]);
  // Remember successful probes too, so "last OK" is meaningful.
  c.executionCtx.waitUntil(Promise.all(probes.filter((p) => p.ok).map((p) => recordOk(c.env, p.source, p.ms))).catch(() => {}));
  return c.json({
    mock: isMock(c.env),
    checkedAt: Date.now(),
    probes,
    log: log.results,
    telegram: !!(c.env.TELEGRAM_BOT_TOKEN && c.env.TELEGRAM_CHAT_ID),
    access: !!(c.env.ACCESS_TEAM_DOMAIN && c.env.ACCESS_AUD),
  });
});

/** A crash in the app (from the error boundary), so it shows up under Data health. */
health.post("/client-error", async (c) => {
  const b = await c.req.json<{ message?: string; where?: string }>().catch(() => ({} as { message?: string; where?: string }));
  const msg = `${String(b.where ?? "app").slice(0, 40)}: ${String(b.message ?? "unknown error").slice(0, 240)}`;
  await recordError(c.env, "app", msg);
  return c.json({ ok: true });
});

health.post("/clear", async (c) => {
  await c.env.DB.prepare("UPDATE health SET err_count = 0, last_err = NULL, err_msg = NULL").run();
  return c.json({ ok: true });
});
