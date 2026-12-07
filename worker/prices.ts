// Market data: quotes, history, search and FX.
// Provider: Yahoo Finance public chart/search endpoints (no API key; covers stocks, ETFs on
// EU/US exchanges, crypto pairs and FX). Responses are cached in KV to stay well within limits.
// Set MOCK_PRICES=1 to use deterministic synthetic data (local dev / offline).
import type { Env } from "./env";

export type AssetType = "stock" | "etf" | "crypto";
export type Range = "1D" | "1W" | "1M" | "3M" | "1Y" | "2Y" | "ALL" | "H1";

export interface Quote {
  symbol: string;
  name: string;
  type: AssetType;
  currency: string;
  exchange: string;
  price: number;
  prevClose: number;
  change: number;
  changePct: number;
  time: number;
  spark: number[];
  /** True when live prices were unavailable and this is the last known price. */
  stale?: boolean;
}

export interface Series {
  t: number[];
  c: number[];
  /** OHLC + volume, when the provider has them (same length as `c`). */
  o?: number[];
  h?: number[];
  l?: number[];
  v?: number[];
  currency: string;
}

export interface SearchResult {
  symbol: string;
  name: string;
  type: AssetType;
  exchange: string;
}

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15";
export const YF = "https://query1.finance.yahoo.com";

const RANGE_MAP: Record<Range, { range: string; interval: string; ttl: number }> = {
  "1D": { range: "1d", interval: "5m", ttl: 120 },
  "1W": { range: "5d", interval: "30m", ttl: 600 },
  "1M": { range: "1mo", interval: "1d", ttl: 3 * 3600 },
  "3M": { range: "3mo", interval: "1d", ttl: 3 * 3600 },
  "1Y": { range: "1y", interval: "1d", ttl: 3 * 3600 },
  "2Y": { range: "2y", interval: "1d", ttl: 3 * 3600 },
  ALL: { range: "max", interval: "1wk", ttl: 6 * 3600 },
  // Hourly candles for the intraday chart (1H, and 4H built from it). Short cache: they move.
  H1: { range: "120d", interval: "60m", ttl: 600 },
};

function mapType(t: string | undefined): AssetType {
  const u = (t || "").toUpperCase();
  if (u.includes("CRYPTO")) return "crypto";
  if (u === "ETF" || u === "MUTUALFUND") return "etf";
  return "stock";
}

/** Yahoo quotes some LSE listings in pence (GBp). Normalize to major units. */
export function normCurrency(cur: string | undefined): { currency: string; factor: number } {
  if (!cur) return { currency: "USD", factor: 1 };
  if (cur === "GBp" || cur === "GBX") return { currency: "GBP", factor: 0.01 };
  if (cur === "ZAc") return { currency: "ZAR", factor: 0.01 };
  if (cur === "ILA") return { currency: "ILS", factor: 0.01 };
  return { currency: cur.toUpperCase(), factor: 1 };
}

// ---------- caching ----------
// Three tiers, cheapest first, so we stay inside the KV free tier (1,000 writes/day):
//  1. in-memory (per Worker instance)
//  2. Cloudflare's edge cache (Cache API, free & unlimited; a no-op on *.workers.dev)
//  3. KV, only for long-lived data (> 6 h) or when `durable` is set
// A failed cache write never fails the request.
const mem = new Map<string, { exp: number; val: unknown }>();
const SHORT_TTL = 6 * 3600;
const cacheUrl = (key: string) => `https://cache.vantage.internal/${encodeURIComponent(key)}`;

function memGet<T>(key: string): T | undefined {
  const e = mem.get(key);
  if (!e) return undefined;
  if (e.exp < Date.now()) { mem.delete(key); return undefined; }
  return e.val as T;
}
function memSet(key: string, val: unknown, ttl: number) {
  if (mem.size > 800) mem.delete(mem.keys().next().value as string);
  mem.set(key, { exp: Date.now() + ttl * 1000, val });
}
const edge = () => (typeof caches !== "undefined" ? (caches as unknown as { default: Cache }).default : null);

const SOURCE: Record<string, string> = { q: "prices", h2: "history", d: "history", s: "search", news: "news", div: "dividends", quant: "quant", perp: "hyperliquid" };
let reportError: ((env: Env, source: string, msg: string) => Promise<void>) | null = null;
/** Lets the health module record failures without a circular import. */
export const setErrorReporter = (fn: typeof reportError) => { reportError = fn; };

export async function cached<T>(env: Env, key: string, ttl: number, fn: () => Promise<T>, opts: { durable?: boolean } = {}): Promise<T> {
  const m = memGet<T>(key);
  if (m !== undefined) return m;
  const useKv = opts.durable || ttl > SHORT_TTL;
  const ec = edge();
  try {
    if (useKv) {
      const hit = await env.CACHE.get(key, "json");
      if (hit !== null) { memSet(key, hit, Math.min(ttl, 300)); return hit as T; }
    } else if (ec) {
      const res = await ec.match(cacheUrl(key));
      if (res) { const v = (await res.json()) as T; memSet(key, v, Math.min(ttl, 300)); return v; }
    }
  } catch { /* cache read problems fall through to a fresh fetch */ }

  let val: T;
  try {
    val = await fn();
  } catch (e) {
    const src = SOURCE[key.split(":")[0]] ?? "other";
    reportError?.(env, src, (e as Error).message).catch(() => {});
    throw e;
  }
  memSet(key, val, ttl);
  try {
    if (useKv) await env.CACHE.put(key, JSON.stringify(val), { expirationTtl: Math.max(60, ttl) });
    else if (ec) await ec.put(cacheUrl(key), new Response(JSON.stringify(val), { headers: { "Content-Type": "application/json", "Cache-Control": `max-age=${Math.max(60, ttl)}` } }));
  } catch (e) {
    reportError?.(env, "kv", `cache write failed: ${(e as Error).message}`).catch(() => {});
  }
  return val;
}

export async function yfChart(sym: string, params: string) {
  const res = await fetch(`${YF}/v8/finance/chart/${encodeURIComponent(sym)}?${params}&includePrePost=false`, {
    headers: { "User-Agent": UA, Accept: "application/json" },
  });
  if (!res.ok) throw new Error(`Price provider error ${res.status} for ${sym}`);
  const body = (await res.json()) as any;
  const r = body?.chart?.result?.[0];
  if (!r) throw new Error(`No data for ${sym}`);
  return r;
}

// ---------------- Mock provider ----------------
export const MOCK: Record<string, { name: string; type: AssetType; currency: string; exchange: string; base: number; vol: number }> = {
  "AAPL": { name: "Apple Inc.", type: "stock", currency: "USD", exchange: "NASDAQ", base: 238, vol: 0.015 },
  "NVDA": { name: "NVIDIA Corporation", type: "stock", currency: "USD", exchange: "NASDAQ", base: 182, vol: 0.03 },
  "MU": { name: "Micron Technology", type: "stock", currency: "USD", exchange: "NASDAQ", base: 931, vol: 0.03 },
  "MSFT": { name: "Microsoft Corporation", type: "stock", currency: "USD", exchange: "NASDAQ", base: 512, vol: 0.015 },
  "GD": { name: "General Dynamics", type: "stock", currency: "USD", exchange: "NYSE", base: 370, vol: 0.012 },
  "PLTR": { name: "Palantir Technologies", type: "stock", currency: "USD", exchange: "NASDAQ", base: 196, vol: 0.04 },
  "ASML.AS": { name: "ASML Holding", type: "stock", currency: "EUR", exchange: "Amsterdam", base: 842, vol: 0.02 },
  "VWCE.DE": { name: "Vanguard FTSE All-World UCITS ETF", type: "etf", currency: "EUR", exchange: "XETRA", base: 142, vol: 0.008 },
  "IWDA.AS": { name: "iShares Core MSCI World UCITS ETF", type: "etf", currency: "EUR", exchange: "Amsterdam", base: 104, vol: 0.008 },
  "VOO": { name: "Vanguard S&P 500 ETF", type: "etf", currency: "USD", exchange: "NYSE Arca", base: 590, vol: 0.009 },
  "BTC-USD": { name: "Bitcoin", type: "crypto", currency: "USD", exchange: "CCC", base: 97412, vol: 0.025 },
  "ETH-USD": { name: "Ethereum", type: "crypto", currency: "USD", exchange: "CCC", base: 3620, vol: 0.035 },
  "XMR-USD": { name: "Monero", type: "crypto", currency: "USD", exchange: "CCC", base: 630, vol: 0.04 },
  "SOL-USD": { name: "Solana", type: "crypto", currency: "USD", exchange: "CCC", base: 241, vol: 0.045 },
  "^IXIC": { name: "Nasdaq Composite", type: "stock", currency: "USD", exchange: "Index", base: 19800, vol: 0.013 },
  "^AEX": { name: "AEX", type: "stock", currency: "EUR", exchange: "Index", base: 905, vol: 0.009 },
  "^STOXX50E": { name: "Euro Stoxx 50", type: "stock", currency: "EUR", exchange: "Index", base: 4950, vol: 0.01 },
  "GC=F": { name: "Gold", type: "stock", currency: "USD", exchange: "COMEX", base: 2650, vol: 0.008 },
  "^TNX": { name: "US 10-year yield", type: "stock", currency: "USD", exchange: "Index", base: 4.3, vol: 0.015 },
  "^GSPC": { name: "S&P 500", type: "stock", currency: "USD", exchange: "Index", base: 6050, vol: 0.01 },
  "URTH": { name: "iShares MSCI World ETF", type: "etf", currency: "USD", exchange: "NYSE Arca", base: 168, vol: 0.009 },
  "EURUSD=X": { name: "EUR/USD", type: "stock", currency: "USD", exchange: "FX", base: 1.085, vol: 0.003 },
  "GBPUSD=X": { name: "GBP/USD", type: "stock", currency: "USD", exchange: "FX", base: 1.27, vol: 0.003 },
};

function seeded(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}
function hashStr(s: string) {
  let h = 2166136261;
  for (const ch of s) h = Math.imul(h ^ ch.charCodeAt(0), 16777619) >>> 0;
  return h;
}
/** Smooth deterministic noise in [-1, 1] (value noise with smoothstep). */
function vnoise(x: number, seed: number) {
  const r = (i: number) => { const v = Math.sin(i * 127.1 + seed * 0.0001 * 311.7) * 43758.5453; return (v - Math.floor(v)) * 2 - 1; };
  const i = Math.floor(x), f = x - i, s = f * f * (3 - 2 * f);
  return r(i) + (r(i + 1) - r(i)) * s;
}
/** Deterministic price for a symbol at time t: a smooth random walk with trends, swings and noise. */
function mockPrice(sym: string, t: number) {
  const m = MOCK[sym];
  const h = hashStr(sym) % 100000;
  const d = t / 86_400_000;
  const drift = 1 + 0.35 * Math.sin(d / 97 + h) * m.vol * 10;
  const wave = 1 + m.vol * (3.2 * vnoise(d / 40, h) + 1.8 * vnoise(d / 12, h + 7) + 0.9 * vnoise(d / 4, h + 13) + 0.5 * vnoise(d, h + 29));
  return m.base * drift * wave;
}
function mockSeries(sym: string, range: Range): Series {
  const cfg = RANGE_MAP[range];
  const now = Date.now();
  const span = { "1D": 1, "1W": 7, "1M": 30, "3M": 91, "1Y": 365, "2Y": 730, ALL: 365 * 5, H1: 120 }[range] * 86_400_000;
  const step = { "5m": 300_000, "30m": 1_800_000, "60m": 3_600_000, "1d": 86_400_000, "1wk": 7 * 86_400_000 }[cfg.interval]!;
  const ts: number[] = [];
  for (let x = now - span; x < now; x += step) ts.push(x);
  ts.push(now);
  const rnd = seeded(hashStr(sym + range));
  const vol = MOCK[sym].vol;
  const t: number[] = [], o: number[] = [], h: number[] = [], l: number[] = [], c: number[] = [], v: number[] = [];
  ts.forEach((x, i) => {
    const close = mockPrice(sym, x);
    const open = i ? c[i - 1] : mockPrice(sym, x - step);
    const wick = close * vol * 0.6 * rnd();
    t.push(x); o.push(open); c.push(close);
    h.push(Math.max(open, close) + wick);
    l.push(Math.min(open, close) - close * vol * 0.6 * rnd());
    v.push(Math.round(1e6 * (0.4 + rnd()) * (1 + (Math.abs(close - open) / open) * 40)));
  });
  return { t, o, h, l, c, v, currency: MOCK[sym].currency };
}

// ---------------- Public API ----------------
export function isMock(env: Env) {
  return env.MOCK_PRICES === "1" || env.MOCK_PRICES === "true";
}

export async function getQuote(env: Env, symbol: string): Promise<Quote> {
  if (isMock(env)) {
    const m = MOCK[symbol];
    if (!m) throw new Error(`Unknown symbol ${symbol}`);
    const now = Date.now();
    const s = mockSeries(symbol, "1D");
    const price = mockPrice(symbol, now);
    const prevClose = mockPrice(symbol, now - 86_400_000);
    return {
      symbol, name: m.name, type: m.type, currency: m.currency, exchange: m.exchange,
      price, prevClose, change: price - prevClose, changePct: ((price - prevClose) / prevClose) * 100,
      time: now, spark: s.c.filter((_, i) => i % 6 === 0),
    };
  }
  try {
    const q = await liveQuote(env, symbol);
    rememberQuote(env, q);
    return q;
  } catch (e) {
    // Live source down or blocked: fall back to the last known price so the app keeps working.
    const last = await env.DB.prepare("SELECT data FROM last_prices WHERE symbol = ?").bind(symbol).first<{ data: string }>().catch(() => null);
    if (last) {
      try { return { ...(JSON.parse(last.data) as Quote), stale: true }; } catch { /* corrupt row: ignore */ }
    }
    throw e;
  }
}

const remembered = new Map<string, number>();
/** Keep the last good quote per symbol in D1 (at most every 10 minutes per symbol). */
function rememberQuote(env: Env, q: Quote) {
  const now = Date.now();
  if (now - (remembered.get(q.symbol) ?? 0) < 10 * 60_000) return;
  remembered.set(q.symbol, now);
  env.DB.prepare("INSERT INTO last_prices (symbol, data, at) VALUES (?, ?, ?) ON CONFLICT(symbol) DO UPDATE SET data = excluded.data, at = excluded.at")
    .bind(q.symbol, JSON.stringify({ ...q, spark: q.spark.slice(-30) }), now).run().catch(() => {});
}

async function liveQuote(env: Env, symbol: string): Promise<Quote> {
  return cached(env, `q:${symbol}`, 60, async () => {
    const r = await yfChart(symbol, "range=1d&interval=15m");
    const meta = r.meta;
    const { currency, factor } = normCurrency(meta.currency);
    const price = (meta.regularMarketPrice ?? 0) * factor;
    const prevClose = (meta.chartPreviousClose ?? meta.previousClose ?? meta.regularMarketPrice) * factor;
    const closes: number[] = (r.indicators?.quote?.[0]?.close ?? []).filter((x: number | null) => x != null).map((x: number) => x * factor);
    return {
      symbol,
      name: meta.longName || meta.shortName || symbol,
      type: mapType(meta.instrumentType),
      currency,
      exchange: meta.fullExchangeName || meta.exchangeName || "",
      price,
      prevClose,
      change: price - prevClose,
      changePct: prevClose ? ((price - prevClose) / prevClose) * 100 : 0,
      time: (meta.regularMarketTime ?? Date.now() / 1000) * 1000,
      spark: closes.length ? closes : [prevClose, price],
    } satisfies Quote;
  });
}

/** Quotes for many symbols; failures are omitted rather than failing the whole request. */
export async function getQuotes(env: Env, symbols: string[]): Promise<Record<string, Quote>> {
  const out: Record<string, Quote> = {};
  await Promise.all(
    [...new Set(symbols)].map(async (s) => {
      try {
        out[s] = await getQuote(env, s);
      } catch (e) {
        console.warn("quote failed", s, (e as Error).message);
      }
    }),
  );
  return out;
}

export async function getHistory(env: Env, symbol: string, range: Range): Promise<Series> {
  if (isMock(env)) {
    if (!MOCK[symbol]) throw new Error(`Unknown symbol ${symbol}`);
    return mockSeries(symbol, range);
  }
  const cfg = RANGE_MAP[range];
  return cached(env, `h2:${symbol}:${range}`, cfg.ttl, async () => {
    const r = await yfChart(symbol, `range=${cfg.range}&interval=${cfg.interval}`);
    const { currency, factor } = normCurrency(r.meta.currency);
    const ts: number[] = r.timestamp ?? [];
    const q = r.indicators?.quote?.[0] ?? {};
    const cl: (number | null)[] = q.close ?? [];
    const t: number[] = [], o: number[] = [], h: number[] = [], l: number[] = [], c: number[] = [], v: number[] = [];
    ts.forEach((x, i) => {
      const close = cl[i];
      if (close == null) return;
      t.push(x * 1000);
      c.push(close * factor);
      o.push((q.open?.[i] ?? close) * factor);
      h.push((q.high?.[i] ?? close) * factor);
      l.push((q.low?.[i] ?? close) * factor);
      v.push(q.volume?.[i] ?? 0);
    });
    return { t, o, h, l, c, v, currency };
  });
}

/** Close price of a symbol on (or just before) a given day. */
export async function getPriceOn(env: Env, symbol: string, date: number): Promise<number | null> {
  if (Date.now() - date < 36 * 3600_000) return (await getQuote(env, symbol)).price;
  if (isMock(env)) return MOCK[symbol] ? mockPrice(symbol, date) : null;
  const day = Math.floor(date / 86_400_000) * 86_400;
  return cached(env, `d:${symbol}:${day}`, 30 * 86_400, async () => {
    const r = await yfChart(symbol, `period1=${day - 6 * 86_400}&period2=${day + 86_400}&interval=1d`);
    const { factor } = normCurrency(r.meta.currency);
    const cl: (number | null)[] = r.indicators?.quote?.[0]?.close ?? [];
    for (let i = cl.length - 1; i >= 0; i--) if (cl[i] != null) return (cl[i] as number) * factor;
    return null;
  });
}

export const fxSymbol = (cur: string) => `${cur}USD=X`;

/** USD and EUR value of one unit of each currency, now. */
export async function getFx(env: Env, currencies: string[]): Promise<Record<string, { usd: number; eur: number }>> {
  const need = [...new Set(["EUR", ...currencies])].filter((c) => c !== "USD");
  const quotes = await getQuotes(env, need.map(fxSymbol));
  const usdPer = (c: string) => (c === "USD" ? 1 : quotes[fxSymbol(c)]?.price);
  const eurUsd = usdPer("EUR");
  if (!eurUsd) throw new Error("Exchange rates unavailable (live source down and no earlier rate saved yet)");
  const out: Record<string, { usd: number; eur: number }> = {};
  for (const c of ["USD", ...need]) {
    const u = usdPer(c);
    if (u) out[c] = { usd: u, eur: u / eurUsd };
  }
  return out;
}

/** Historical FX for a transaction date. */
export async function getFxOn(env: Env, currency: string, date: number) {
  const eurUsd = await getPriceOn(env, fxSymbol("EUR"), date);
  const usd = currency === "USD" ? 1 : await getPriceOn(env, fxSymbol(currency), date);
  if (!eurUsd || !usd) throw new Error(`No FX rate for ${currency}`);
  return { usd, eur: usd / eurUsd };
}

export async function search(env: Env, q: string): Promise<SearchResult[]> {
  if (isMock(env)) {
    const ql = q.toLowerCase();
    return Object.entries(MOCK)
      .filter(([s, m]) => !s.includes("=X") && (s.toLowerCase().includes(ql) || m.name.toLowerCase().includes(ql)))
      .map(([s, m]) => ({ symbol: s, name: m.name, type: m.type, exchange: m.exchange }));
  }
  // Search-as-you-type creates many keys: keep it out of KV (edge cache only).
  return cached(env, `s:${q.toLowerCase()}`, SHORT_TTL, async () => {
    const res = await fetch(`${YF}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=12&newsCount=0&listsCount=0`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
    });
    if (!res.ok) throw new Error(`Search failed ${res.status}`);
    const body = (await res.json()) as any;
    return (body.quotes ?? [])
      .filter((x: any) => ["EQUITY", "ETF", "CRYPTOCURRENCY", "MUTUALFUND"].includes(x.quoteType))
      .map((x: any) => ({
        symbol: x.symbol,
        name: x.longname || x.shortname || x.symbol,
        type: mapType(x.quoteType),
        exchange: x.exchDisp || x.exchange || "",
      }));
  });
}

/** Default "browse" universe for the Markets tab. */
export const POPULAR = [
  "BTC-USD", "ETH-USD", "SOL-USD", "XMR-USD",
  "AAPL", "NVDA", "MSFT", "MU", "GD", "PLTR", "ASML.AS",
  "VWCE.DE", "IWDA.AS", "VOO",
];
