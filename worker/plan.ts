// Planning endpoints: Dutch Box 3 reference-date values and rebalancing targets.
import { Hono } from "hono";
import type { AppEnv } from "./env";
import { getFxOn, getPriceOn } from "./prices";
import { loadAll, position } from "./portfolio";

export const plan = new Hono<AppEnv>();

/**
 * Box 3 uses the value of your assets on 1 January (the "peildatum").
 * For each 1 January since your first transaction we value holdings at the last close before it.
 */
plan.get("/box3", async (c) => {
  const { assets, bySym, txs } = await loadAll(c.env);
  if (!txs.length) return c.json({ years: [] });
  const first = new Date(Math.min(...txs.map((t) => t.date))).getUTCFullYear();
  const now = new Date();
  const years: number[] = [];
  for (let y = first + 1; y <= now.getUTCFullYear(); y++) years.push(y);
  // Also show the coming 1 January as a live estimate.
  const upcoming = now.getUTCFullYear() + 1;

  const valueAt = async (at: number) => {
    const rows = await Promise.all([...bySym.entries()].map(async ([sym, list]) => {
      const p = position(list.filter((t) => t.date <= at));
      if (p.qty <= 1e-12) return null;
      const a = assets.get(sym)!;
      try {
        const [price, fx] = await Promise.all([getPriceOn(c.env, sym, at), getFxOn(c.env, a.currency, at)]);
        if (price === null) return { symbol: sym, name: a.name, type: a.type, qty: p.qty, eur: null, usd: null };
        return { symbol: sym, name: a.name, type: a.type, qty: p.qty, eur: p.qty * price * fx.eur, usd: p.qty * price * fx.usd };
      } catch {
        return { symbol: sym, name: a.name, type: a.type, qty: p.qty, eur: null, usd: null };
      }
    }));
    const items = rows.filter(Boolean) as { symbol: string; name: string; type: string; qty: number; eur: number | null; usd: number | null }[];
    return { items, totalEur: items.reduce((s, i) => s + (i.eur ?? 0), 0), complete: items.every((i) => i.eur !== null) };
  };

  const out = await Promise.all(years.map(async (y) => ({ year: y, date: Date.UTC(y, 0, 1), estimate: false, ...(await valueAt(Date.UTC(y, 0, 1) - 1)) })));
  const live = await valueAt(Date.now());
  // Cash balances are only known for today, so they're added to the coming 1 January estimate.
  const { results: cash } = await c.env.DB.prepare("SELECT broker, currency, amount FROM cash_accounts WHERE amount != 0").all<{ broker: string; currency: string; amount: number }>();
  for (const r of cash) {
    try {
      const fx = await getFxOn(c.env, r.currency, Date.now());
      live.items.push({ symbol: `CASH:${r.broker}:${r.currency}`, name: `Cash at ${r.broker} (${r.currency})`, type: "cash", qty: r.amount, eur: r.amount * fx.eur, usd: r.amount * fx.usd });
      live.totalEur += r.amount * fx.eur;
    } catch { /* skip currencies without a rate */ }
  }
  out.push({ year: upcoming, date: Date.UTC(upcoming, 0, 1), estimate: true, ...live });
  return c.json({ years: out.reverse() });
});

// ---------- rebalancing targets (stored in KV, no expiry) ----------
type Targets = { mode: "type" | "asset"; weights: Record<string, number> };
const KEY = "settings:targets";

plan.get("/targets", async (c) => {
  const t = await c.env.CACHE.get<Targets>(KEY, "json");
  return c.json(t ?? { mode: "type", weights: { etf: 60, stock: 25, crypto: 15 } });
});

plan.put("/targets", async (c) => {
  const b = await c.req.json<Targets>();
  if (!["type", "asset"].includes(b.mode) || typeof b.weights !== "object" || !b.weights) return c.json({ error: "Bad targets" }, 400);
  const entries = Object.entries(b.weights);
  if (entries.length > 60) return c.json({ error: "Too many targets" }, 400);
  for (const [k, v] of entries) {
    if (!/^[A-Za-z0-9.\-=^]{1,24}$/.test(k) || typeof v !== "number" || !(v >= 0 && v <= 100)) return c.json({ error: `Bad weight for ${k}` }, 400);
  }
  const sum = entries.reduce((s, [, v]) => s + v, 0);
  if (Math.abs(sum - 100) > 0.5) return c.json({ error: `Targets must add up to 100% (now ${sum.toFixed(1)}%)` }, 400);
  await c.env.CACHE.put(KEY, JSON.stringify({ mode: b.mode, weights: b.weights }));
  return c.json({ ok: true });
});

// ---------- personal goal (stored in KV, no expiry) ----------
export type Goal = { target: number; currency: "EUR" | "USD"; start: number | null; startCapital: number | null; deadline: number | null; title: string };
const GOAL_KEY = "settings:goal";
const DEFAULT_GOAL: Goal = { target: 1_000_000, currency: "EUR", start: null, startCapital: null, deadline: null, title: "Road to a million" };

plan.get("/goal", async (c) => {
  const g = await c.env.CACHE.get<Goal>(GOAL_KEY, "json");
  return c.json({ ...DEFAULT_GOAL, ...(g ?? {}), saved: !!g });
});

plan.put("/goal", async (c) => {
  const b = await c.req.json<Partial<Goal>>();
  const okNum = (v: unknown, max: number) => typeof v === "number" && Number.isFinite(v) && v >= 0 && v <= max;
  const okTime = (v: unknown) => v === null || (typeof v === "number" && v > Date.UTC(1990, 0, 1) && v < Date.UTC(2100, 0, 1));
  if (!okNum(b.target, 1e12) || !(b.target! > 0)) return c.json({ error: "Goal amount must be a positive number" }, 400);
  if (b.currency !== "EUR" && b.currency !== "USD") return c.json({ error: "Currency must be EUR or USD" }, 400);
  if (!okTime(b.start ?? null) || !okTime(b.deadline ?? null)) return c.json({ error: "Bad date" }, 400);
  if (b.startCapital !== null && b.startCapital !== undefined && !okNum(b.startCapital, 1e12)) return c.json({ error: "Bad starting capital" }, 400);
  const title = typeof b.title === "string" ? b.title.trim().slice(0, 60) : DEFAULT_GOAL.title;
  const g: Goal = { target: b.target!, currency: b.currency, start: b.start ?? null, startCapital: b.startCapital ?? null, deadline: b.deadline ?? null, title: title || DEFAULT_GOAL.title };
  await c.env.CACHE.put(GOAL_KEY, JSON.stringify(g));
  return c.json({ ok: true, goal: g });
});
