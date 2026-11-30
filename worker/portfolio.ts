// Portfolio maths and data routes: holdings, valuation (USD + EUR), history, transactions, markets.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import {
  POPULAR, fxSymbol, getFx, getFxOn, getHistory, getQuote, getQuotes, search,
  type AssetType, type Quote, type Range, type Series,
} from "./prices";

export interface Tx {
  id: number; symbol: string; type: "buy" | "sell" | "transfer_in" | "transfer_out";
  quantity: number; price: number; fee: number; currency: string;
  rate_usd: number; rate_eur: number; date: number; note: string | null;
}
export interface AssetRow { symbol: string; name: string; type: AssetType; currency: string; exchange: string | null }
type Money = { usd: number; eur: number };

const SYMBOL_RE = /^[A-Za-z0-9.\-=^]{1,24}$/;
const RANGES: Range[] = ["1D", "1W", "1M", "3M", "1Y", "2Y", "ALL"];
const m = (usd = 0, eur = 0): Money => ({ usd, eur });

export async function ensureAsset(env: Env, symbol: string): Promise<AssetRow> {
  if (!SYMBOL_RE.test(symbol)) throw new Error("Invalid symbol");
  const row = await env.DB.prepare("SELECT * FROM assets WHERE symbol = ?").bind(symbol).first<AssetRow>();
  if (row) return row;
  const q = await getQuote(env, symbol);
  const a: AssetRow = { symbol, name: q.name, type: q.type, currency: q.currency, exchange: q.exchange };
  await env.DB.prepare("INSERT OR IGNORE INTO assets (symbol, name, type, currency, exchange) VALUES (?,?,?,?,?)")
    .bind(a.symbol, a.name, a.type, a.currency, a.exchange).run();
  return a;
}

/** Average-cost position from a symbol's transactions, tracked in both USD and EUR. */
export function position(txs: Tx[]) {
  let qty = 0;
  const cost = m(), realized = m(), invested = m();
  for (const t of [...txs].sort((a, b) => a.date - b.date || a.id - b.id)) {
    const gross = t.quantity * t.price;
    if (t.type === "buy" || t.type === "transfer_in") {
      const add = t.type === "buy" ? gross + t.fee : gross;
      cost.usd += add * t.rate_usd; cost.eur += add * t.rate_eur;
      if (t.type === "buy") { invested.usd += add * t.rate_usd; invested.eur += add * t.rate_eur; }
      qty += t.quantity;
    } else {
      const frac = qty > 0 ? Math.min(1, t.quantity / qty) : 0;
      const removed = m(cost.usd * frac, cost.eur * frac);
      if (t.type === "sell") {
        const proceeds = gross - t.fee;
        realized.usd += proceeds * t.rate_usd - removed.usd;
        realized.eur += proceeds * t.rate_eur - removed.eur;
      }
      cost.usd -= removed.usd; cost.eur -= removed.eur;
      qty -= t.quantity;
    }
  }
  if (Math.abs(qty) < 1e-12) { qty = 0; cost.usd = 0; cost.eur = 0; }
  return { qty, cost, realized, invested };
}

export async function loadAll(env: Env) {
  const [assets, txs] = await Promise.all([
    env.DB.prepare("SELECT * FROM assets").all<AssetRow>(),
    env.DB.prepare("SELECT * FROM transactions ORDER BY date, id").all<Tx>(),
  ]);
  const bySym = new Map<string, Tx[]>();
  for (const t of txs.results) bySym.set(t.symbol, [...(bySym.get(t.symbol) ?? []), t]);
  return { assets: new Map(assets.results.map((a) => [a.symbol, a])), bySym, txs: txs.results };
}

async function buildPortfolio(env: Env) {
  const { assets, bySym } = await loadAll(env);
  const symbols = [...bySym.keys()];
  const [quotes, fx] = await Promise.all([
    getQuotes(env, symbols),
    getFx(env, symbols.map((s) => assets.get(s)!.currency)),
  ]);
  const totals = { value: m(), cost: m(), day: m(), realized: m(), unrealized: m() };
  const holdings = [];
  for (const sym of symbols) {
    const a = assets.get(sym)!;
    const p = position(bySym.get(sym)!);
    totals.realized.usd += p.realized.usd; totals.realized.eur += p.realized.eur;
    if (p.qty <= 0) continue;
    const q = quotes[sym];
    const rate = fx[a.currency] ?? { usd: NaN, eur: NaN };
    const price = q?.price ?? NaN;
    const value = m(p.qty * price * rate.usd, p.qty * price * rate.eur);
    const day = q ? m(p.qty * q.change * rate.usd, p.qty * q.change * rate.eur) : m();
    for (const k of ["usd", "eur"] as const) {
      totals.value[k] += value[k] || 0;
      totals.cost[k] += p.cost[k];
      totals.day[k] += day[k] || 0;
    }
    holdings.push({
      symbol: sym, name: a.name, type: a.type, currency: a.currency,
      quantity: p.qty, price, changePct: q?.changePct ?? 0, spark: q?.spark ?? [],
      value, cost: p.cost, day,
      pnl: m(value.usd - p.cost.usd, value.eur - p.cost.eur),
      stale: !q,
    });
  }
  totals.unrealized = m(totals.value.usd - totals.cost.usd, totals.value.eur - totals.cost.eur);
  holdings.sort((x, y) => y.value.usd - x.value.usd);
  const prev = m(totals.value.usd - totals.day.usd, totals.value.eur - totals.day.eur);
  return {
    holdings,
    totals: {
      ...totals,
      dayPct: { usd: prev.usd ? (totals.day.usd / prev.usd) * 100 : 0, eur: prev.eur ? (totals.day.eur / prev.eur) * 100 : 0 },
    },
    eurUsd: fx.EUR.usd,
    updatedAt: Date.now(),
  };
}

/** Value at time t from a series, forward-filled. Assumes ascending t. */
function at(s: Series, t: number, idx: { i: number }) {
  while (idx.i + 1 < s.t.length && s.t[idx.i + 1] <= t) idx.i++;
  return s.c[idx.i];
}

async function buildHistory(env: Env, range: Range, onlySymbol?: string) {
  const { assets, bySym } = await loadAll(env);
  const symbols = onlySymbol ? [onlySymbol] : [...bySym.keys()];
  if (!symbols.length) return [];
  const currencies = [...new Set(symbols.map((s) => assets.get(s)!.currency).concat("EUR"))].filter((c) => c !== "USD");
  const [series, fxSeries, quotes, fxNow] = await Promise.all([
    Promise.all(symbols.map((s) => getHistory(env, s, range).catch(() => null))),
    Promise.all(currencies.map((c) => getHistory(env, fxSymbol(c), range).catch(() => null))),
    getQuotes(env, symbols),
    getFx(env, currencies),
  ]);
  const fxMap = new Map(currencies.map((c, i) => [c, fxSeries[i]]));
  let grid = [...new Set(series.flatMap((s) => s?.t ?? []))].sort((a, b) => a - b);
  const firstTx = Math.min(...symbols.flatMap((s) => (bySym.get(s) ?? []).map((t) => t.date)));
  if (range === "ALL" && Number.isFinite(firstTx)) grid = grid.filter((t) => t >= firstTx - 7 * 86_400_000);
  if (grid.length > 240) {
    const stride = grid.length / 240;
    grid = Array.from({ length: 240 }, (_, i) => grid[Math.floor(i * stride)]);
  }

  const idx = series.map(() => ({ i: 0 }));
  const fxIdx = new Map(currencies.map((c) => [c, { i: 0 }]));
  const txIdx = symbols.map(() => 0);
  const txLists = symbols.map((s) => bySym.get(s) ?? []);
  const qty = symbols.map(() => 0);
  const usdPer = (cur: string, t: number) => {
    if (cur === "USD") return 1;
    const s = fxMap.get(cur);
    return s ? at(s, t, fxIdx.get(cur)!) : fxNow[cur]?.usd ?? NaN;
  };

  const points = grid.map((t) => {
    let usd = 0;
    symbols.forEach((sym, i) => {
      const list = txLists[i];
      while (txIdx[i] < list.length && list[txIdx[i]].date <= t) {
        const x = list[txIdx[i]++];
        qty[i] += x.type === "buy" || x.type === "transfer_in" ? x.quantity : -x.quantity;
      }
      const s = series[i];
      if (qty[i] > 0 && s) usd += qty[i] * at(s, t, idx[i]) * usdPer(assets.get(sym)!.currency, t);
    });
    return { t, usd, eur: usd / usdPer("EUR", t) };
  });

  // End on the live value.
  let liveUsd = 0;
  symbols.forEach((sym, i) => {
    const p = position(txLists[i]);
    const q: Quote | undefined = quotes[sym];
    if (p.qty > 0 && q) liveUsd += p.qty * q.price * (fxNow[assets.get(sym)!.currency]?.usd ?? NaN);
  });
  points.push({ t: Date.now(), usd: liveUsd, eur: liveUsd / fxNow.EUR.usd });
  return points.filter((p) => Number.isFinite(p.usd));
}

// =================================================================================
export const api = new Hono<AppEnv>();

const parseRange = (r?: string): Range => (RANGES.includes(r as Range) ? (r as Range) : "1M");

api.get("/portfolio", async (c) => c.json(await buildPortfolio(c.env)));

api.get("/portfolio/history", async (c) => c.json(await buildHistory(c.env, parseRange(c.req.query("range")))));

api.get("/fx", async (c) => c.json({ eurUsd: (await getFx(c.env, [])).EUR.usd }));

api.get("/search", async (c) => {
  const q = (c.req.query("q") ?? "").trim();
  if (q.length < 1 || q.length > 40) return c.json([]);
  return c.json(await search(c.env, q));
});

api.get("/markets", async (c) => {
  const [{ results: watch }, { results: held }] = await Promise.all([
    c.env.DB.prepare("SELECT symbol FROM watchlist ORDER BY added_at").all<{ symbol: string }>(),
    c.env.DB.prepare("SELECT DISTINCT symbol FROM transactions").all<{ symbol: string }>(),
  ]);
  const watchlist = watch.map((w) => w.symbol);
  const universe = [...new Set([...watchlist, ...held.map((h) => h.symbol), ...POPULAR])];
  const quotes = await getQuotes(c.env, universe);
  const fx = await getFx(c.env, Object.values(quotes).map((q) => q.currency)).catch(() => null);
  return c.json({
    watchlist,
    held: held.map((h) => h.symbol),
    quotes: universe.map((s) => quotes[s]).filter(Boolean),
    fx,
  });
});

api.post("/watchlist", async (c) => {
  const { symbol } = await c.req.json<{ symbol: string }>();
  await ensureAsset(c.env, symbol);
  await c.env.DB.prepare("INSERT OR IGNORE INTO watchlist (symbol, added_at) VALUES (?, ?)").bind(symbol, Date.now()).run();
  return c.json({ ok: true });
});

api.delete("/watchlist/:symbol", async (c) => {
  await c.env.DB.prepare("DELETE FROM watchlist WHERE symbol = ?").bind(c.req.param("symbol")).run();
  return c.json({ ok: true });
});

api.get("/assets/:symbol", async (c) => {
  const symbol = c.req.param("symbol");
  if (!SYMBOL_RE.test(symbol)) return c.json({ error: "Invalid symbol" }, 400);
  const quote = await getQuote(c.env, symbol);
  const [{ results: txs }, watched, { results: alerts }, fx] = await Promise.all([
    c.env.DB.prepare("SELECT * FROM transactions WHERE symbol = ? ORDER BY date DESC, id DESC").bind(symbol).all<Tx>(),
    c.env.DB.prepare("SELECT 1 FROM watchlist WHERE symbol = ?").bind(symbol).first(),
    c.env.DB.prepare("SELECT * FROM alerts WHERE symbol = ? ORDER BY created_at DESC").bind(symbol).all(),
    getFx(c.env, [quote.currency]),
  ]);
  const p = position(txs);
  const rate = fx[quote.currency];
  const value = m(p.qty * quote.price * rate.usd, p.qty * quote.price * rate.eur);
  return c.json({
    quote, rate, transactions: txs, watched: !!watched, alerts,
    position: { ...p, value, pnl: m(value.usd - p.cost.usd, value.eur - p.cost.eur) },
  });
});

api.get("/assets/:symbol/history", async (c) => {
  const symbol = c.req.param("symbol");
  if (!SYMBOL_RE.test(symbol)) return c.json({ error: "Invalid symbol" }, 400);
  return c.json(await getHistory(c.env, symbol, parseRange(c.req.query("range"))));
});

// ---------- transactions ----------
api.get("/transactions", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT t.*, a.name, a.type AS asset_type FROM transactions t JOIN assets a USING (symbol) ORDER BY date DESC, id DESC",
  ).all();
  return c.json(results);
});

api.post("/transactions", async (c) => {
  const b = await c.req.json<{
    symbol: string; type: Tx["type"]; quantity: number; price: number; fee?: number;
    currency?: string; date?: number; note?: string;
  }>();
  if (!["buy", "sell", "transfer_in", "transfer_out"].includes(b.type)) return c.json({ error: "Bad type" }, 400);
  const quantity = Number(b.quantity), price = Number(b.price), fee = Number(b.fee ?? 0);
  if (!(quantity > 0) || !(price >= 0) || !(fee >= 0) || !Number.isFinite(quantity + price + fee)) {
    return c.json({ error: "Quantity must be > 0, price and fee ≥ 0" }, 400);
  }
  const date = Number(b.date ?? Date.now());
  if (!Number.isFinite(date) || date > Date.now() + 86_400_000 || date < Date.UTC(1990, 0, 1)) return c.json({ error: "Bad date" }, 400);

  let asset: AssetRow;
  try {
    asset = await ensureAsset(c.env, b.symbol);
  } catch (e) {
    return c.json({ error: `Unknown asset: ${(e as Error).message}` }, 400);
  }
  const currency = (b.currency ?? asset.currency).toUpperCase();
  if (![asset.currency, "USD", "EUR"].includes(currency)) return c.json({ error: "Unsupported currency" }, 400);

  if (b.type === "sell" || b.type === "transfer_out") {
    const { results } = await c.env.DB.prepare("SELECT * FROM transactions WHERE symbol = ? AND date <= ?").bind(asset.symbol, date).all<Tx>();
    if (position(results).qty + 1e-9 < quantity) return c.json({ error: "You don't hold that many units on that date" }, 400);
  }
  let rate;
  try {
    rate = await getFxOn(c.env, currency, date);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 502);
  }
  const r = await c.env.DB.prepare(
    "INSERT INTO transactions (symbol, type, quantity, price, fee, currency, rate_usd, rate_eur, date, note, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
  ).bind(asset.symbol, b.type, quantity, price, fee, currency, rate.usd, rate.eur, date, b.note?.slice(0, 200) ?? null, Date.now()).first<{ id: number }>();
  return c.json({ ok: true, id: r?.id });
});

api.delete("/transactions/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const tx = await c.env.DB.prepare("SELECT * FROM transactions WHERE id = ?").bind(id).first<Tx>();
  if (!tx) return c.json({ error: "Not found" }, 404);
  // Don't allow deleting a buy that later sells depend on.
  const { results } = await c.env.DB.prepare("SELECT * FROM transactions WHERE symbol = ? AND id != ? ORDER BY date, id").bind(tx.symbol, id).all<Tx>();
  let q = 0;
  for (const t of results) {
    q += t.type === "buy" || t.type === "transfer_in" ? t.quantity : -t.quantity;
    if (q < -1e-9) return c.json({ error: "Delete the later sell first — it depends on this transaction" }, 400);
  }
  await c.env.DB.prepare("DELETE FROM transactions WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

api.get("/transactions.csv", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT t.date, t.symbol, a.name, t.type, t.quantity, t.price, t.currency, t.fee, t.rate_usd, t.rate_eur, t.note FROM transactions t JOIN assets a USING (symbol) ORDER BY date",
  ).all<Record<string, unknown>>();
  const esc = (v: unknown) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ["date", "symbol", "name", "type", "quantity", "price", "currency", "fee", "rate_usd", "rate_eur", "note"];
  const lines = results.map((r) => header.map((h) => esc(h === "date" ? new Date(r.date as number).toISOString() : r[h])).join(","));
  return new Response([header.join(","), ...lines].join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="portfolio-transactions-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
});
