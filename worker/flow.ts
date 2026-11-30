// Order-flow for crypto pairs: live order book + recent trades from Kraken's public API.
import { Hono } from "hono";
import type { AppEnv } from "./env";
import { getQuote, isMock } from "./prices";

type Level = [number, number]; // price, size
interface Trade { p: number; v: number; t: number; side: "buy" | "sell" }

const SYMBOL_RE = /^[A-Z0-9]{2,10}-USD$/;
const krakenBase = (sym: string) => {
  const b = sym.replace(/-USD$/, "");
  return b === "BTC" ? "XBT" : b === "DOGE" ? "XDG" : b;
};

async function kraken(path: string) {
  const res = await fetch(`https://api.kraken.com/0/public/${path}`, { headers: { Accept: "application/json" } });
  const body = (await res.json()) as { error: string[]; result: Record<string, any> };
  if (body.error?.length) throw new Error(body.error.join(", "));
  return body.result;
}

function mockFlow(mid: number) {
  const tick = mid * 0.0005;
  const now = Date.now();
  const rnd = (i: number) => Math.abs(Math.sin(i * 12.9898 + Math.floor(now / 4000) * 0.1) * 43758.5453) % 1;
  const bids: Level[] = [], asks: Level[] = [];
  for (let i = 1; i <= 60; i++) {
    const wall = i === 17 || i === 41 ? 25 : 1;
    bids.push([mid - i * tick, (0.5 + rnd(i) * 6) * wall]);
    asks.push([mid + i * tick, (0.5 + rnd(i + 99) * 6) * (i === 23 ? 30 : 1)]);
  }
  const trades: Trade[] = Array.from({ length: 120 }, (_, i) => ({
    p: mid + (rnd(i + 7) - 0.5) * tick * 20,
    v: rnd(i + 3) ** 4 * 40,
    t: now - i * 4000,
    side: (rnd(i + 5) > 0.46 ? "buy" : "sell") as Trade["side"],
  })).reverse(); // oldest first, like Kraken
  return { bids, asks, trades };
}

export const flow = new Hono<AppEnv>();

flow.get("/:symbol", async (c) => {
  const symbol = c.req.param("symbol");
  if (!SYMBOL_RE.test(symbol)) return c.json({ error: "Order flow is available for crypto/USD pairs" }, 400);
  let bids: Level[], asks: Level[], trades: Trade[];
  if (isMock(c.env)) {
    ({ bids, asks, trades } = mockFlow((await getQuote(c.env, symbol)).price));
  } else {
    const pair = `${krakenBase(symbol)}USD`;
    try {
      const [depth, tr] = await Promise.all([kraken(`Depth?pair=${pair}&count=150`), kraken(`Trades?pair=${pair}&count=300`)]);
      const book = Object.values(depth)[0] as { bids: string[][]; asks: string[][] };
      bids = book.bids.map((l) => [Number(l[0]), Number(l[1])]);
      asks = book.asks.map((l) => [Number(l[0]), Number(l[1])]);
      const key = Object.keys(tr).find((k) => k !== "last")!;
      trades = (tr[key] as any[][]).map((x) => ({ p: Number(x[0]), v: Number(x[1]), t: Number(x[2]) * 1000, side: x[3] === "b" ? "buy" : "sell" }));
    } catch (e) {
      return c.json({ error: `Order book unavailable for ${symbol}: ${(e as Error).message}` }, 502);
    }
  }
  const mid = (bids[0][0] + asks[0][0]) / 2;
  const buys = trades.filter((t) => t.side === "buy");
  const sells = trades.filter((t) => t.side === "sell");
  const notional = (ts: Trade[]) => ts.reduce((s, t) => s + t.p * t.v, 0);
  const avg = [...bids, ...asks].reduce((s, l) => s + l[1], 0) / (bids.length + asks.length);
  const walls = [...bids.map((l) => ({ side: "bid", p: l[0], v: l[1] })), ...asks.map((l) => ({ side: "ask", p: l[0], v: l[1] }))]
    .filter((w) => w.v > avg * 4)
    .sort((a, b) => b.v - a.v)
    .slice(0, 5);
  return c.json({
    symbol, mid, time: Date.now(),
    bids: bids.slice(0, 80), asks: asks.slice(0, 80),
    netDelta: notional(buys) - notional(sells),
    buyCount: buys.length, sellCount: sells.length,
    walls,
    largest: [...trades].sort((a, b) => b.p * b.v - a.p * a.v).slice(0, 8),
    tape: trades.slice(-60).reverse(),
  });
});
