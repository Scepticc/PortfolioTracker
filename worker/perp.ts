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
    walls: walls(book, price), liq: liqMap(cs, price, u.maxLeverage), asOf: now,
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
    liq: liqMap(cs, price, 10), asOf: Date.now(),
  };
}

export async function perpData(env: Env, symbol: string): Promise<PerpData | null> {
  const coin = perpCoin(symbol);
  if (!coin) return null;
  if (isMock(env)) return mock(env, symbol, coin);
  return cached(env, `perp:${coin}`, 300, () => live(coin));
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
