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
  await env.DB.batch(stmts);
}

export function ensureSchema(env: Env) {
  if (!ready) ready = upgrade(env).catch((e) => { ready = null; throw e; });
  return ready;
}
