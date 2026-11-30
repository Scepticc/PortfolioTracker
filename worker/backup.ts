// Backup & restore of your portfolio data (not of login secrets).
// Manual: download a JSON file / restore from it. Automatic: a weekly copy kept in KV (last 8).
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { audit } from "./auth";

const VERSION = 2;
const AUTO_PREFIX = "backup:auto:";
const KEEP = 8;
const WEEK = 7 * 86_400_000;

export interface Backup {
  app: "portfolio-tracker"; version: number; exportedAt: number;
  assets: Record<string, unknown>[]; transactions: Record<string, unknown>[]; watchlist: Record<string, unknown>[];
  alerts: Record<string, unknown>[]; cash: Record<string, unknown>[];
  settings: { currency?: string; autolock_minutes?: number; targets?: unknown };
}

export async function makeBackup(env: Env): Promise<Backup> {
  const all = (sql: string) => env.DB.prepare(sql).all<Record<string, unknown>>().then((r) => r.results);
  const [assets, transactions, watchlist, alerts, cash, user, targets] = await Promise.all([
    all("SELECT * FROM assets"), all("SELECT * FROM transactions ORDER BY id"), all("SELECT * FROM watchlist"),
    all("SELECT * FROM alerts ORDER BY id"), all("SELECT * FROM cash_accounts ORDER BY id"),
    env.DB.prepare("SELECT currency, autolock_minutes FROM users WHERE id = 1").first<{ currency: string; autolock_minutes: number }>(),
    env.CACHE.get("settings:targets", "json"),
  ]);
  return {
    app: "portfolio-tracker", version: VERSION, exportedAt: Date.now(),
    assets, transactions, watchlist, alerts, cash,
    settings: { currency: user?.currency, autolock_minutes: user?.autolock_minutes, targets: targets ?? undefined },
  };
}

const COLS = {
  assets: ["symbol", "name", "type", "currency", "exchange"],
  transactions: ["id", "symbol", "type", "quantity", "price", "fee", "currency", "rate_usd", "rate_eur", "date", "note", "broker", "cash_applied", "created_at"],
  watchlist: ["symbol", "added_at"],
  alerts: ["id", "symbol", "condition", "threshold", "note", "status", "repeat", "last_price", "triggered_at", "created_at"],
  cash_accounts: ["id", "broker", "currency", "amount", "updated_at"],
} as const;

function validate(b: unknown): b is Backup {
  const x = b as Backup;
  return !!x && x.app === "portfolio-tracker" && typeof x.version === "number" && x.version <= VERSION &&
    [x.assets, x.transactions, x.watchlist, x.alerts].every(Array.isArray) && (x.cash === undefined || Array.isArray(x.cash)) &&
    x.transactions.length <= 50_000;
}

async function restore(env: Env, b: Backup) {
  const insert = (table: keyof typeof COLS, rows: Record<string, unknown>[]) => rows.map((r) => {
    const cols = COLS[table].filter((k) => k in r);
    return env.DB.prepare(`INSERT INTO ${table} (${cols.join(",")}) VALUES (${cols.map(() => "?").join(",")})`)
      .bind(...cols.map((k) => (r[k] === undefined ? null : (r[k] as string | number | null))));
  });
  // One atomic batch: either everything is replaced or nothing changes.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM alerts"), env.DB.prepare("DELETE FROM watchlist"), env.DB.prepare("DELETE FROM transactions"),
    env.DB.prepare("DELETE FROM cash_accounts"), env.DB.prepare("DELETE FROM assets"),
    ...insert("assets", b.assets), ...insert("transactions", b.transactions), ...insert("watchlist", b.watchlist),
    ...insert("alerts", b.alerts), ...insert("cash_accounts", b.cash ?? []),
    ...(b.settings?.currency && ["EUR", "USD"].includes(b.settings.currency) ? [env.DB.prepare("UPDATE users SET currency = ? WHERE id = 1").bind(b.settings.currency)] : []),
  ]);
  if (b.settings?.targets) await env.CACHE.put("settings:targets", JSON.stringify(b.settings.targets));
}

/** Called by the cron: one automatic backup per week, keeping the last 8. */
export async function autoBackup(env: Env) {
  const last = Number((await env.CACHE.get("backup:last")) ?? 0);
  if (Date.now() - last < WEEK) return;
  const user = await env.DB.prepare("SELECT 1 FROM users WHERE id = 1").first();
  if (!user) return;
  const b = await makeBackup(env);
  const key = `${AUTO_PREFIX}${new Date(b.exportedAt).toISOString().slice(0, 10)}`;
  await env.CACHE.put(key, JSON.stringify(b), { metadata: { at: b.exportedAt, transactions: b.transactions.length } });
  await env.CACHE.put("backup:last", String(b.exportedAt));
  const list = await env.CACHE.list({ prefix: AUTO_PREFIX });
  const old = list.keys.map((k) => k.name).sort().slice(0, Math.max(0, list.keys.length - KEEP));
  await Promise.all(old.map((k) => env.CACHE.delete(k)));
}

export const backup = new Hono<AppEnv>();

backup.get("/", async (c) => {
  const b = await makeBackup(c.env);
  await audit(c.env, "backup_downloaded", c);
  return new Response(JSON.stringify(b, null, 1), {
    headers: {
      "Content-Type": "application/json",
      "Content-Disposition": `attachment; filename="portfolio-backup-${new Date(b.exportedAt).toISOString().slice(0, 10)}.json"`,
    },
  });
});

backup.get("/auto", async (c) => {
  const list = await c.env.CACHE.list<{ at: number; transactions: number }>({ prefix: AUTO_PREFIX });
  return c.json({
    last: Number((await c.env.CACHE.get("backup:last")) ?? 0) || null,
    backups: list.keys.map((k) => ({ key: k.name.slice(AUTO_PREFIX.length), at: k.metadata?.at ?? null, transactions: k.metadata?.transactions ?? null })).reverse(),
  });
});

backup.get("/auto/:key", async (c) => {
  const key = c.req.param("key");
  if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return c.json({ error: "Bad key" }, 400);
  const raw = await c.env.CACHE.get(`${AUTO_PREFIX}${key}`);
  if (!raw) return c.json({ error: "Not found" }, 404);
  return new Response(raw, { headers: { "Content-Type": "application/json", "Content-Disposition": `attachment; filename="portfolio-backup-${key}.json"` } });
});

/** Make a backup right now (also stored as the latest automatic one). */
backup.post("/auto", async (c) => {
  await c.env.CACHE.put("backup:last", "0");
  await autoBackup(c.env);
  return c.json({ ok: true });
});

backup.post("/restore", async (c) => {
  const s = c.get("session");
  if (Date.now() - s.authAt > 5 * 60_000) return c.json({ error: "reauth", message: "Confirm it's you to continue." }, 403);
  const { backup: body, key } = await c.req.json<{ backup?: unknown; key?: string }>();
  let b: unknown = body;
  if (key) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(key)) return c.json({ error: "Bad key" }, 400);
    b = await c.env.CACHE.get(`${AUTO_PREFIX}${key}`, "json");
  }
  if (!validate(b)) return c.json({ error: "This file isn't a valid portfolio backup" }, 400);
  // Safety net: keep a copy of the current data before replacing it.
  await c.env.CACHE.put("backup:before-restore", JSON.stringify(await makeBackup(c.env)), { expirationTtl: 30 * 86_400 });
  await restore(c.env, b);
  await audit(c.env, "backup_restored", c, { transactions: b.transactions.length, from: key ?? "file" });
  return c.json({ ok: true, transactions: b.transactions.length });
});
