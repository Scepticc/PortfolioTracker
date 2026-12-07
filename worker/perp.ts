// Crypto derivatives data from Hyperliquid's free public API (no key needed): funding rate,
// open interest, the order book's biggest walls and estimated liquidation clusters.
// Cached for a few minutes in memory / the edge cache (not KV, so no write pressure).
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { cached, getHistory, isMock } from "./prices";
import { liqMap, perpCoin, type Candle, type LiqMap } from "../src/quant/liq";

const HL = "https://api.hyperliquid.xyz/info";
const HOUR = 3_600_000;

export interface PerpData {
  coin: string; price: number; maxLeverage: number;
  funding: number; funding7d: number | null;          // hourly rates (0.0000125 = 0.00125% per hour)
  openInterest: number; openInterestUsd: number; dayVolumeUsd: number; premium: number | null;
  walls: { bid: { price: number; usd: number } | null; ask: { price: number; usd: number } | null };
  liq: LiqMap; asOf: number;
  oi: OiRead | null;
}

/** Open interest over time (from our own hourly snapshots) read against price. */
export interface OiRead {
  ch24: number | null; ch7d: number | null; px24: number | null; px7d: number | null;
  reading: string; tone: "up" | "down" | "flat"; points: { at: number; oi: number; price: number }[];
}

export function readOi(points: { at: number; oi: number; price: number }[], now: number): OiRead | null {
  if (points.length < 3) return null;
  const lastP = points[points.length - 1];
  const at = (ms: number) => { let best: typeof lastP | null = null; for (const p of points) if (p.at <= now - ms) best = p; return best; };
  const p24 = at(24 * HOUR), p7 = at(7 * 24 * HOUR);
  const ch = (a: number, b: number | undefined) => (b ? a / b - 1 : null);
  const ch24 = ch(lastP.oi, p24?.oi), px24 = ch(lastP.price, p24?.price);
  const ch7d = ch(lastP.oi, p7?.oi), px7d = ch(lastP.price, p7?.price);
  const oc = ch24 ?? ch7d, pc = px24 ?? px7d;
  let reading = "Not enough history yet: open interest is recorded every hour from now on.", tone: OiRead["tone"] = "flat";
  if (oc !== null && pc !== null) {
    const oiUp = oc > 0.03, oiDn = oc < -0.03, pxUp = pc > 0.01, pxDn = pc < -0.01;
    if (oiUp && pxUp) { reading = "Price and open interest rising: new longs are driving it (healthy, but watch for a flush if funding gets high)"; tone = "up"; }
    else if (oiUp && pxDn) { reading = "Price falling while open interest rises: new shorts piling in. Shorts at support are squeeze fuel if it holds"; tone = "up"; }
    else if (oiDn && pxDn) { reading = "Price and open interest falling: longs closing or getting liquidated. Selling often exhausts near support"; tone = "flat"; }
    else if (oiDn && pxUp) { reading = "Price rising while open interest falls: a short squeeze, not new buying. Rallies like this fade more easily"; tone = "down"; }
    else { reading = "Open interest steady: no big positioning change"; tone = "flat"; }
  }
  return { ch24, ch7d, px24, px7d, reading, tone, points: points.slice(-24 * 7) };
}

/** Cron: once an hour, record open interest, funding and price for watched crypto coins. */
export async function snapshotPerps(env: Env, coins: string[]) {
  if (!coins.length) return;
  const now = Date.now(), hour = Math.floor(now / HOUR) * HOUR;
  const done = await env.DB.prepare("SELECT 1 FROM perp_hist WHERE at = ? LIMIT 1").bind(hour).first();
  if (done) return;
  const rows: { coin: string; oi: number; funding: number; price: number }[] = [];
  if (isMock(env)) {
    for (const c of coins) rows.push({ coin: c, oi: 2e6 * (1 + 0.05 * Math.sin(hour / 7e6)), funding: 0.0000125, price: 100 });
  } else {
    const meta = await hl<Meta>({ type: "metaAndAssetCtxs" });
    meta[0].universe.forEach((u, i) => {
      const name = u.name.replace(/^k/, "");
      if (coins.includes(name) || coins.includes(u.name)) rows.push({ coin: name, oi: +meta[1][i].openInterest, funding: +meta[1][i].funding, price: +(meta[1][i].midPx ?? meta[1][i].markPx) });
    });
  }
  if (!rows.length) return;
  await env.DB.batch([
    ...rows.map((r) => env.DB.prepare("INSERT OR IGNORE INTO perp_hist (coin, at, oi, funding, price) VALUES (?, ?, ?, ?, ?)").bind(r.coin, hour, r.oi, r.funding, r.price)),
    env.DB.prepare("DELETE FROM perp_hist WHERE at < ?").bind(now - 30 * 24 * HOUR),
  ]);
}

async function oiFor(env: Env, coin: string) {
  const { results } = await env.DB.prepare("SELECT at, oi, price FROM perp_hist WHERE coin = ? AND at > ? ORDER BY at").bind(coin.replace(/^k/, ""), Date.now() - 8 * 24 * HOUR).all<{ at: number; oi: number; price: number }>();
  return readOi(results, Date.now());
}

async function hl<T>(body: unknown): Promise<T> {
  const res = await fetch(HL, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  if (!res.ok) throw new Error(`Hyperliquid ${res.status}`);
  return res.json() as Promise<T>;
}

type Meta = [{ universe: { name: string; maxLeverage: number; isDelisted?: boolean }[] }, { funding: string; openInterest: string; markPx: string; midPx: string | null; premium: string | null; dayNtlVlm: string }[]];

/** Biggest bid below / ask above the price in a coarse (2 significant figures) order book. */
function walls(book: { levels: { px: string; sz: string }[][] }, price: number) {
  const pick = (side: { px: string; sz: string }[]) => side.map((l) => ({ price: +l.px, usd: +l.px * +l.sz })).filter((l) => l.usd > 0).sort((a, b) => b.usd - a.usd)[0] ?? null;
  const [bids = [], asks = []] = book.levels ?? [];
  const bid = pick(bids), ask = pick(asks);
  return { bid: bid && bid.price < price ? bid : null, ask: ask && ask.price > price ? ask : null };
}

async function live(coin0: string): Promise<PerpData | null> {
  const meta = await hl<Meta>({ type: "metaAndAssetCtxs" });
  const names = meta[0].universe.map((u) => u.name);
  // Small-priced coins trade in thousands on Hyperliquid (kPEPE, kBONK…).
  const coin = names.includes(coin0) ? coin0 : names.includes(`k${coin0}`) ? `k${coin0}` : null;
  if (!coin) return null;
  const i = names.indexOf(coin), u = meta[0].universe[i], ctx = meta[1][i];
  if (u.isDelisted) return null;
  const now = Date.now();
  const [fh, candles, book] = await Promise.all([
    hl<{ fundingRate: string }[]>({ type: "fundingHistory", coin, startTime: now - 7 * 24 * HOUR }).catch(() => []),
    hl<{ t: number; h: string; l: string; c: string; v: string }[]>({ type: "candleSnapshot", req: { coin, interval: "1h", startTime: now - 21 * 24 * HOUR, endTime: now } }).catch(() => []),
    hl<{ levels: { px: string; sz: string }[][] }>({ type: "l2Book", coin, nSigFigs: 2 }).catch(() => ({ levels: [] })),
  ]);
  const price = +(ctx.midPx ?? ctx.markPx);
  const cs: Candle[] = candles.map((k) => ({ t: k.t, h: +k.h, l: +k.l, c: +k.c, v: +k.v }));
  const f7 = fh.map((x) => +x.fundingRate).filter(Number.isFinite);
  return {
    coin, price, maxLeverage: u.maxLeverage,
    funding: +ctx.funding, funding7d: f7.length ? f7.reduce((a, b) => a + b, 0) / f7.length : null,
    openInterest: +ctx.openInterest, openInterestUsd: +ctx.openInterest * price, dayVolumeUsd: +ctx.dayNtlVlm,
    premium: ctx.premium === null ? null : +ctx.premium,
    walls: walls(book, price), liq: liqMap(cs, price, u.maxLeverage), asOf: now, oi: null,
  };
}

/** Offline test data built from the mock hourly prices. */
async function mock(env: Env, symbol: string, coin: string): Promise<PerpData | null> {
  const h = await getHistory(env, symbol, "H1").catch(() => null);
  if (!h || h.c.length < 50) return null;
  const cut = h.t.length - 21 * 24;
  const cs: Candle[] = h.t.map((t, i) => ({ t, h: h.h![i], l: h.l![i], c: h.c[i], v: h.v![i] / 1e3 })).slice(Math.max(0, cut));
  const price = h.c[h.c.length - 1];
  return {
    coin, price, maxLeverage: 10, funding: 0.0000125, funding7d: 0.00001, openInterest: 2.1e6, openInterestUsd: 2.1e6 * price,
    dayVolumeUsd: 1.4e8, premium: 0.0002,
    walls: { bid: { price: Number((price * 0.95).toPrecision(2)), usd: 3.2e6 }, ask: { price: Number((price * 1.06).toPrecision(2)), usd: 2.4e6 } },
    liq: liqMap(cs, price, 10), asOf: Date.now(), oi: null,
  };
}

export async function perpData(env: Env, symbol: string): Promise<PerpData | null> {
  const coin = perpCoin(symbol);
  if (!coin) return null;
  const d = isMock(env) ? await mock(env, symbol, coin) : await cached(env, `perp:${coin}`, 300, () => live(coin));
  if (!d) return null;
  // Open interest history comes from our own snapshots (fresh on every request, not cached).
  return { ...d, oi: await oiFor(env, d.coin).catch(() => null) };
}

export const perp = new Hono<AppEnv>();
perp.get("/:symbol", async (c) => {
  const symbol = c.req.param("symbol");
  try {
    const d = await perpData(c.env, symbol);
    return d ? c.json(d) : c.json({ error: "No Hyperliquid market for this asset" }, 404);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
});
