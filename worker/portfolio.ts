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
  broker: string | null; cash_applied: number;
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

export interface CashRow { id: number; broker: string; currency: string; amount: number; updated_at: number }
const UNASSIGNED = "Unassigned";

async function buildPortfolio(env: Env) {
  const [{ assets, bySym }, cashRes] = await Promise.all([
    loadAll(env),
    env.DB.prepare("SELECT * FROM cash_accounts ORDER BY broker, currency").all<CashRow>(),
  ]);
  const cashRows = cashRes.results;
  const symbols = [...bySym.keys()];
  const [quotes, fx] = await Promise.all([
    getQuotes(env, symbols),
    getFx(env, [...symbols.map((s) => assets.get(s)!.currency), ...cashRows.map((r) => r.currency)]).catch((e) => {
      // Nothing to value yet: don't fail the page just because rates are unavailable.
      if (!symbols.length && !cashRows.length) return { USD: { usd: 1, eur: 1 / 1.08 }, EUR: { usd: 1.08, eur: 1 } } as Record<string, { usd: number; eur: number }>;
      throw e;
    }),
  ]);
  const totals = { value: m(), cost: m(), day: m(), realized: m(), unrealized: m(), cash: m() };
  type B = { name: string; value: Money; cost: Money; cash: Money; holdings: number; txs: number };
  const brokers = new Map<string, B>();
  const broker = (name: string) => {
    let b = brokers.get(name);
    if (!b) { b = { name, value: m(), cost: m(), cash: m(), holdings: 0, txs: 0 }; brokers.set(name, b); }
    return b;
  };
  const holdings = [];
  for (const sym of symbols) {
    const a = assets.get(sym)!;
    const txs = bySym.get(sym)!;
    const p = position(txs);
    totals.realized.usd += p.realized.usd; totals.realized.eur += p.realized.eur;
    const q = quotes[sym];
    const rate = fx[a.currency] ?? { usd: NaN, eur: NaN };
    const price = q?.price ?? NaN;
    // Per-broker split: each broker's own average-cost position for this asset.
    const groups = new Map<string, Tx[]>();
    for (const t of txs) {
      const k = t.broker || UNASSIGNED;
      groups.set(k, [...(groups.get(k) ?? []), t]);
    }
    const byBroker: Record<string, number> = {};
    for (const [name, list] of groups) {
      const bp = position(list);
      const b = broker(name);
      b.txs += list.length;
      if (bp.qty > 1e-12) {
        byBroker[name] = bp.qty;
        b.holdings += 1;
        const v = bp.qty * price;
        if (Number.isFinite(v)) { b.value.usd += v * rate.usd; b.value.eur += v * rate.eur; }
        b.cost.usd += bp.cost.usd; b.cost.eur += bp.cost.eur;
      }
    }
    if (p.qty <= 0) continue;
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
      byBroker,
      stale: !q,
    });
  }
  const cash = cashRows.map((r) => {
    const rate = fx[r.currency] ?? { usd: NaN, eur: NaN };
    const v = m(r.amount * rate.usd, r.amount * rate.eur);
    totals.cash.usd += v.usd || 0; totals.cash.eur += v.eur || 0;
    const b = broker(r.broker);
    b.cash.usd += v.usd || 0; b.cash.eur += v.eur || 0;
    return { ...r, value: v };
  });
  totals.unrealized = m(totals.value.usd - totals.cost.usd, totals.value.eur - totals.cost.eur);
  holdings.sort((x, y) => y.value.usd - x.value.usd);
  const prev = m(totals.value.usd - totals.day.usd, totals.value.eur - totals.day.eur);
  return {
    holdings,
    cash,
    brokers: [...brokers.values()]
      .map((b) => ({ ...b, pnl: m(b.value.usd - b.cost.usd, b.value.eur - b.cost.eur), total: m(b.value.usd + b.cash.usd, b.value.eur + b.cash.eur) }))
      .filter((b) => b.holdings > 0 || b.cash.usd !== 0 || b.txs > 0)
      .sort((a, b) => (a.name === UNASSIGNED ? 1 : b.name === UNASSIGNED ? -1 : b.total.usd - a.total.usd)),
    totals: {
      ...totals,
      total: m(totals.value.usd + totals.cash.usd, totals.value.eur + totals.cash.eur),
      dayPct: { usd: prev.usd ? (totals.day.usd / prev.usd) * 100 : 0, eur: prev.eur ? (totals.day.eur / prev.eur) * 100 : 0 },
    },
    eurUsd: fx.EUR.usd,
    updatedAt: Date.now(),
    // Assets shown with last known (not live) prices, and when those were taken.
    stale: Object.values(quotes).filter((q) => q.stale).map((q) => ({ symbol: q.symbol, time: q.time })),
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
  const r = c.req.query("range");
  return c.json(await getHistory(c.env, symbol, r === "H1" ? "H1" : parseRange(r)));
});

// ---------- transactions ----------
api.get("/transactions", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT t.*, a.name, a.type AS asset_type FROM transactions t JOIN assets a USING (symbol) ORDER BY date DESC, id DESC",
  ).all();
  return c.json(results);
});

type TxInput = {
  symbol: string; type: Tx["type"]; quantity: number; price: number; fee?: number;
  currency?: string; date?: number; note?: string; broker?: string | null; cashAdjust?: boolean;
};

const cleanBroker = (b: unknown) => {
  const s = typeof b === "string" ? b.trim().slice(0, 40) : "";
  return s || null;
};

/** Units can never go below zero at any point in time. */
export function sequenceOk(list: Tx[]) {
  let q = 0;
  for (const t of [...list].sort((a, b) => a.date - b.date || a.id - b.id)) {
    q += t.type === "buy" || t.type === "transfer_in" ? t.quantity : -t.quantity;
    if (q < -1e-9) return false;
  }
  return true;
}

/** Cash a trade moves at the broker, in the trade currency (buy spends, sell receives). */
export const cashDelta = (t: Pick<Tx, "type" | "quantity" | "price" | "fee">) =>
  t.type === "buy" ? -(t.quantity * t.price + t.fee) : t.type === "sell" ? t.quantity * t.price - t.fee : 0;

/** Adjust the broker's cash balance in that currency, if one is being tracked. Returns what was applied. */
async function applyCash(env: Env, broker: string | null, currency: string, delta: number) {
  if (!broker || !delta) return 0;
  const r = await env.DB.prepare("UPDATE cash_accounts SET amount = amount + ?, updated_at = ? WHERE broker = ? AND currency = ?")
    .bind(delta, Date.now(), broker, currency).run();
  return r.meta.changes > 0 ? delta : 0;
}

async function validateInput(c: { env: Env }, b: TxInput) {
  if (!["buy", "sell", "transfer_in", "transfer_out"].includes(b.type)) return { error: "Bad type" };
  const quantity = Number(b.quantity), price = Number(b.price), fee = Number(b.fee ?? 0);
  if (!(quantity > 0) || !(price >= 0) || !(fee >= 0) || !Number.isFinite(quantity + price + fee)) {
    return { error: "Quantity must be > 0, price and fee ≥ 0" };
  }
  const date = Number(b.date ?? Date.now());
  if (!Number.isFinite(date) || date > Date.now() + 86_400_000 || date < Date.UTC(1990, 0, 1)) return { error: "Bad date" };
  let asset: AssetRow;
  try {
    asset = await ensureAsset(c.env, b.symbol);
  } catch (e) {
    return { error: `Unknown asset: ${(e as Error).message}` };
  }
  const currency = (b.currency ?? asset.currency).toUpperCase();
  if (![asset.currency, "USD", "EUR"].includes(currency)) return { error: "Unsupported currency" };
  return { ok: { asset, quantity, price, fee, date, currency, type: b.type, note: b.note?.slice(0, 200) ?? null, broker: cleanBroker(b.broker) } };
}

api.post("/transactions", async (c) => {
  const b = await c.req.json<TxInput>();
  const v = await validateInput(c, b);
  if (!v.ok) return c.json({ error: v.error }, 400);
  const t = v.ok;
  const { results } = await c.env.DB.prepare("SELECT * FROM transactions WHERE symbol = ?").bind(t.asset.symbol).all<Tx>();
  const probe = { ...t, id: Number.MAX_SAFE_INTEGER, symbol: t.asset.symbol } as unknown as Tx;
  if (!sequenceOk([...results, probe])) return c.json({ error: "You don't hold that many units on that date" }, 400);
  let rate;
  try { rate = await getFxOn(c.env, t.currency, t.date); } catch (e) { return c.json({ error: (e as Error).message }, 502); }
  const applied = b.cashAdjust ? await applyCash(c.env, t.broker, t.currency, cashDelta(t)) : 0;
  const r = await c.env.DB.prepare(
    "INSERT INTO transactions (symbol, type, quantity, price, fee, currency, rate_usd, rate_eur, date, note, broker, cash_applied, created_at) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?) RETURNING id",
  ).bind(t.asset.symbol, t.type, t.quantity, t.price, t.fee, t.currency, rate.usd, rate.eur, t.date, t.note, t.broker, applied, Date.now()).first<{ id: number }>();
  return c.json({ ok: true, id: r?.id, cashApplied: applied });
});

api.put("/transactions/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const old = await c.env.DB.prepare("SELECT * FROM transactions WHERE id = ?").bind(id).first<Tx>();
  if (!old) return c.json({ error: "Not found" }, 404);
  const b = await c.req.json<TxInput>();
  const v = await validateInput(c, { ...b, symbol: old.symbol });
  if (!v.ok) return c.json({ error: v.error }, 400);
  const t = v.ok;
  const { results } = await c.env.DB.prepare("SELECT * FROM transactions WHERE symbol = ? AND id != ?").bind(old.symbol, id).all<Tx>();
  if (!sequenceOk([...results, { ...old, ...t, id } as unknown as Tx])) {
    return c.json({ error: "That would sell more units than you held at some point. Check the dates and quantities." }, 400);
  }
  // Re-fetch the exchange rate only when date or currency changed.
  let rate = { usd: old.rate_usd, eur: old.rate_eur };
  if (t.currency !== old.currency || Math.floor(t.date / 86_400_000) !== Math.floor(old.date / 86_400_000)) {
    try { rate = await getFxOn(c.env, t.currency, t.date); } catch (e) { return c.json({ error: (e as Error).message }, 502); }
  }
  // Undo the old cash movement, then apply the new one (if requested or previously applied).
  if (old.cash_applied) await applyCash(c.env, old.broker, old.currency, -old.cash_applied);
  const wantCash = b.cashAdjust ?? old.cash_applied !== 0;
  const applied = wantCash ? await applyCash(c.env, t.broker, t.currency, cashDelta(t)) : 0;
  await c.env.DB.prepare(
    "UPDATE transactions SET type = ?, quantity = ?, price = ?, fee = ?, currency = ?, rate_usd = ?, rate_eur = ?, date = ?, note = ?, broker = ?, cash_applied = ? WHERE id = ?",
  ).bind(t.type, t.quantity, t.price, t.fee, t.currency, rate.usd, rate.eur, t.date, t.note, t.broker, applied, id).run();
  return c.json({ ok: true, cashApplied: applied });
});

api.delete("/transactions/:id", async (c) => {
  const id = Number(c.req.param("id"));
  const tx = await c.env.DB.prepare("SELECT * FROM transactions WHERE id = ?").bind(id).first<Tx>();
  if (!tx) return c.json({ error: "Not found" }, 404);
  const { results } = await c.env.DB.prepare("SELECT * FROM transactions WHERE symbol = ? AND id != ?").bind(tx.symbol, id).all<Tx>();
  if (!sequenceOk(results)) return c.json({ error: "Delete the later sell first — it depends on this transaction" }, 400);
  if (tx.cash_applied) await applyCash(c.env, tx.broker, tx.currency, -tx.cash_applied);
  await c.env.DB.prepare("DELETE FROM transactions WHERE id = ?").bind(id).run();
  return c.json({ ok: true });
});

/** Tag many transactions with a broker at once (e.g. all untagged ones). */
api.post("/transactions/assign-broker", async (c) => {
  const { ids, broker, onlyUnassigned } = await c.req.json<{ ids?: number[]; broker: string; onlyUnassigned?: boolean }>();
  const name = cleanBroker(broker);
  if (!name) return c.json({ error: "Enter a broker name" }, 400);
  if (onlyUnassigned) {
    const r = await c.env.DB.prepare("UPDATE transactions SET broker = ? WHERE broker IS NULL OR broker = ''").bind(name).run();
    return c.json({ ok: true, changed: r.meta.changes });
  }
  const list = (ids ?? []).map(Number).filter((n) => Number.isInteger(n)).slice(0, 1000);
  if (!list.length) return c.json({ error: "Nothing selected" }, 400);
  const r = await c.env.DB.prepare(`UPDATE transactions SET broker = ? WHERE id IN (${list.map(() => "?").join(",")})`).bind(name, ...list).run();
  return c.json({ ok: true, changed: r.meta.changes });
});

// ---------- cash balances (per broker and currency) ----------
const CASH_CURRENCIES = ["EUR", "USD", "GBP", "CHF", "DKK", "SEK", "NOK", "PLN", "JPY", "CAD", "AUD"];

api.get("/cash", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT * FROM cash_accounts ORDER BY broker, currency").all<CashRow>();
  return c.json(results);
});

api.put("/cash", async (c) => {
  const { broker, currency, amount } = await c.req.json<{ broker: string; currency: string; amount: number }>();
  const name = cleanBroker(broker);
  const cur = String(currency ?? "").toUpperCase();
  const amt = Number(amount);
  if (!name) return c.json({ error: "Enter a broker name" }, 400);
  if (!CASH_CURRENCIES.includes(cur)) return c.json({ error: "Unsupported currency" }, 400);
  if (!Number.isFinite(amt) || Math.abs(amt) > 1e12) return c.json({ error: "Enter a valid amount" }, 400);
  await c.env.DB.prepare(
    "INSERT INTO cash_accounts (broker, currency, amount, updated_at) VALUES (?,?,?,?) ON CONFLICT(broker, currency) DO UPDATE SET amount = excluded.amount, updated_at = excluded.updated_at",
  ).bind(name, cur, amt, Date.now()).run();
  return c.json({ ok: true });
});

api.delete("/cash/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM cash_accounts WHERE id = ?").bind(Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

api.get("/brokers", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT broker FROM transactions WHERE broker IS NOT NULL AND broker != '' UNION SELECT broker FROM cash_accounts ORDER BY broker",
  ).all<{ broker: string }>();
  return c.json(results.map((r) => r.broker));
});

api.get("/transactions.csv", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT t.date, t.symbol, a.name, t.type, t.quantity, t.price, t.currency, t.fee, t.rate_usd, t.rate_eur, t.broker, t.note FROM transactions t JOIN assets a USING (symbol) ORDER BY date",
  ).all<Record<string, unknown>>();
  const esc = (v: unknown) => {
    let s = v == null ? "" : String(v);
    if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; // neutralise spreadsheet formula injection
    return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
  };
  const header = ["date", "symbol", "name", "type", "quantity", "price", "currency", "fee", "rate_usd", "rate_eur", "broker", "note"];
  const lines = results.map((r) => header.map((h) => esc(h === "date" ? new Date(r.date as number).toISOString() : r[h])).join(","));
  return new Response([header.join(","), ...lines].join("\n"), {
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": `attachment; filename="portfolio-transactions-${new Date().toISOString().slice(0, 10)}.csv"`,
    },
  });
});
