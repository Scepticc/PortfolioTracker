// Self-upgrading database schema.
// New columns/tables are added at runtime (idempotently) so updates never require
// pasting SQL into the D1 console. Runs once per Worker instance.
import type { Env } from "./env";

let ready: Promise<void> | null = null;

async function upgrade(env: Env) {
  const cols = await env.DB.prepare("PRAGMA table_info(transactions)").all<{ name: string }>();
  const has = new Set(cols.results.map((c) => c.name));
  const stmts: D1PreparedStatement[] = [];
  // v2: broker per transaction + the cash amount a transaction moved (so edits/deletes can undo it).
  if (!has.has("broker")) stmts.push(env.DB.prepare("ALTER TABLE transactions ADD COLUMN broker TEXT"));
  if (!has.has("cash_applied")) stmts.push(env.DB.prepare("ALTER TABLE transactions ADD COLUMN cash_applied REAL NOT NULL DEFAULT 0"));
  // v3: app colour theme ("black" or "meridian").
  const ucols = await env.DB.prepare("PRAGMA table_info(users)").all<{ name: string }>();
  if (ucols.results.length && !ucols.results.some((c) => c.name === "theme")) stmts.push(env.DB.prepare("ALTER TABLE users ADD COLUMN theme TEXT NOT NULL DEFAULT 'black'"));
  // v2: uninvested cash per broker and currency.
  stmts.push(env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS cash_accounts (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      broker TEXT NOT NULL,
      currency TEXT NOT NULL,
      amount REAL NOT NULL DEFAULT 0,
      updated_at INTEGER NOT NULL,
      UNIQUE (broker, currency)
    )`,
  ));
  // v4: data-source health (last success / last error per source, cron heartbeats).
  stmts.push(env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS health (
      source TEXT PRIMARY KEY,
      last_ok INTEGER,
      last_err INTEGER,
      err_msg TEXT,
      err_count INTEGER NOT NULL DEFAULT 0,
      ms INTEGER
    )`,
  ));
  // v4: last known good quote per symbol (fallback when live prices are unavailable).
  stmts.push(env.DB.prepare("CREATE TABLE IF NOT EXISTS last_prices (symbol TEXT PRIMARY KEY, data TEXT NOT NULL, at INTEGER NOT NULL)"));
  // v5: background signal watcher (current signal per asset + a log of confirmed changes).
  stmts.push(env.DB.prepare(`CREATE TABLE IF NOT EXISTS signal_state (
    symbol TEXT PRIMARY KEY, label TEXT NOT NULL, tone TEXT NOT NULL, score INTEGER NOT NULL, price REAL NOT NULL,
    pending TEXT, pending_n INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, notified_at INTEGER
  )`));
  stmts.push(env.DB.prepare(`CREATE TABLE IF NOT EXISTS signal_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, symbol TEXT NOT NULL, at INTEGER NOT NULL, from_label TEXT, label TEXT NOT NULL,
    tone TEXT NOT NULL, score INTEGER NOT NULL, price REAL NOT NULL, b1 REAL, stop REAL, t1 REAL
  )`));
  stmts.push(env.DB.prepare("CREATE INDEX IF NOT EXISTS signal_log_sym ON signal_log (symbol, at)"));
  await env.DB.batch(stmts);
  // v6: the watcher keeps the full signal (levels, trigger, timeframes) for the scanner.
  const scols = await env.DB.prepare("PRAGMA table_info(signal_state)").all<{ name: string }>();
  const sHas = new Set(scols.results.map((c) => c.name));
  const more: D1PreparedStatement[] = [];
  if (!sHas.has("data")) more.push(env.DB.prepare("ALTER TABLE signal_state ADD COLUMN data TEXT"));
  if (!sHas.has("trig_at")) more.push(env.DB.prepare("ALTER TABLE signal_state ADD COLUMN trig_at INTEGER"));
  // v7: hourly open-interest snapshots for crypto perps.
  more.push(env.DB.prepare("CREATE TABLE IF NOT EXISTS perp_hist (coin TEXT NOT NULL, at INTEGER NOT NULL, oi REAL NOT NULL, funding REAL NOT NULL, price REAL NOT NULL, PRIMARY KEY (coin, at))"));
  // v8: events calendar (earnings, ex-dividend, macro) and per-stock earnings history.
  more.push(env.DB.prepare(`CREATE TABLE IF NOT EXISTS events (
    id TEXT PRIMARY KEY, kind TEXT NOT NULL, symbol TEXT, at INTEGER NOT NULL, title TEXT NOT NULL, detail TEXT NOT NULL,
    impact INTEGER NOT NULL, session TEXT, estimate INTEGER NOT NULL DEFAULT 0, pushed INTEGER
  )`));
  more.push(env.DB.prepare("CREATE INDEX IF NOT EXISTS events_at ON events (at)"));
  more.push(env.DB.prepare("CREATE TABLE IF NOT EXISTS earn_info (symbol TEXT PRIMARY KEY, updated INTEGER NOT NULL, data TEXT NOT NULL)"));
  await env.DB.batch(more);

  // v3: alerts can be "quant agents" (condition quant_buy). SQLite can't alter a CHECK
  // constraint, so rebuild the table once, copying every existing alert.
  const alertsSql = await env.DB.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'alerts'").first<{ sql: string }>();
  if (alertsSql && !alertsSql.sql.includes("quant_buy")) {
    await env.DB.batch([
      env.DB.prepare(`CREATE TABLE alerts_v3 (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        symbol TEXT NOT NULL REFERENCES assets(symbol),
        condition TEXT NOT NULL CHECK (condition IN ('above','below','change_up','change_down','quant_buy')),
        threshold REAL NOT NULL,
        note TEXT,
        status TEXT NOT NULL DEFAULT 'watching' CHECK (status IN ('watching','triggered','paused')),
        repeat INTEGER NOT NULL DEFAULT 0,
        last_price REAL,
        triggered_at INTEGER,
        created_at INTEGER NOT NULL
      )`),
      env.DB.prepare("INSERT INTO alerts_v3 (id, symbol, condition, threshold, note, status, repeat, last_price, triggered_at, created_at) SELECT id, symbol, condition, threshold, note, status, repeat, last_price, triggered_at, created_at FROM alerts"),
      env.DB.prepare("DROP TABLE alerts"),
      env.DB.prepare("ALTER TABLE alerts_v3 RENAME TO alerts"),
    ]);
  }
}

export function ensureSchema(env: Env) {
  if (!ready) ready = upgrade(env).catch((e) => { ready = null; throw e; });
  return ready;
}
