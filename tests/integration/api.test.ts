// End-to-end API tests: the real Worker handler against a local D1 database and KV
// (Wrangler's platform proxy), with mock market data. Covers security, money logic and backups.
import { readFileSync } from "node:fs";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { getPlatformProxy } from "wrangler";
import worker from "../../worker/index";
import type { Env } from "../../worker/env";
import { totpNow } from "../../worker/lib/crypto";

const ORIGIN = "https://vantage.test";
const SETUP_TOKEN = "test-setup-token-123";
const PASSWORD = "correct horse battery staple";

let proxy: Awaited<ReturnType<typeof getPlatformProxy<Env>>>;
let env: Env;
let cookies: Record<string, string> = {};

async function call(method: string, path: string, body?: unknown, opts: { origin?: string; jar?: boolean } = {}) {
  const headers: Record<string, string> = { Origin: opts.origin ?? ORIGIN };
  if (body !== undefined) headers["Content-Type"] = "application/json";
  if (opts.jar !== false) headers.Cookie = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
  const req = new Request(`${ORIGIN}/api${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  const res = await worker.fetch(req as never, env, proxy.ctx as never);
  for (const c of res.headers.getSetCookie?.() ?? []) {
    const [kv] = c.split(";");
    const [k, v] = kv.split("=");
    if (/Max-Age=0|expires=Thu, 01 Jan 1970/i.test(c) || v === "") delete cookies[k];
    else cookies[k] = v;
  }
  const text = await res.text();
  let json: any = text;
  try { json = JSON.parse(text); } catch { /* not JSON */ }
  return { status: res.status, body: json };
}

let totpSecret = "";
/** Current TOTP code. */
const code = () => totpNow(totpSecret, Date.now());
/**
 * Fresh password sign-in for tests that need one. Codes can't be reused, so the test resets the
 * "last used step" first, and clears earlier deliberate failures so the rate limiter doesn't kick in.
 */
async function signIn() {
  await env.DB.prepare("UPDATE users SET totp_last_step = 0 WHERE id = 1").run();
  await env.DB.prepare("DELETE FROM login_failures").run();
  const r = await call("POST", "/auth/login/password", { password: PASSWORD, code: await code() });
  expect(r.status).toBe(200);
}

beforeAll(async () => {
  proxy = await getPlatformProxy<Env>({ configPath: "wrangler.jsonc", persist: false });
  env = { ...proxy.env, SETUP_TOKEN, MOCK_PRICES: "1", RP_NAME: "Meridian", ACCESS_TEAM_DOMAIN: "", ACCESS_AUD: "" } as Env;
  // Apply the initial migration (the Worker adds everything newer by itself).
  const sql = readFileSync("migrations/0001_init.sql", "utf8").replace(/--[^\n]*/g, "");
  for (const stmt of sql.split(";").map((s) => s.trim()).filter(Boolean)) await env.DB.prepare(stmt).run();
});

afterAll(async () => { await proxy?.dispose(); });

describe("first-run setup and sign-in", () => {
  it("reports not set up", async () => {
    const r = await call("GET", "/auth/status");
    expect(r.status).toBe(200);
    expect(r.body.setupDone).toBe(false);
  });

  it("refuses setup with a wrong token", async () => {
    const r = await call("POST", "/auth/setup/start", { token: "nope", name: "Owner", password: PASSWORD });
    expect(r.status).toBe(403);
  });

  it("sets up with the token, a password and a TOTP code", async () => {
    const start = await call("POST", "/auth/setup/start", { token: SETUP_TOKEN, name: "Owner", password: PASSWORD });
    expect(start.status).toBe(200);
    totpSecret = start.body.secret;
    const fin = await call("POST", "/auth/setup/finish", { code: await code() });
    await env.DB.prepare("DELETE FROM login_failures").run(); // forget the deliberate bad-token attempt
    expect(fin.status).toBe(200);
    expect(cookies["__Host-sid"]).toBeTruthy();
    const st = await call("GET", "/auth/status");
    expect(st.body).toMatchObject({ setupDone: true, authenticated: true, name: "Owner" });
  });

  it("can't be set up twice", async () => {
    const r = await call("POST", "/auth/setup/start", { token: SETUP_TOKEN, name: "Intruder", password: "another long password" });
    expect(r.status).toBe(409);
  });

  it("rejects requests from another origin (CSRF)", async () => {
    const r = await call("POST", "/watchlist", { symbol: "AAPL" }, { origin: "https://evil.example" });
    expect(r.status).toBe(403);
  });

  it("refuses data without a session", async () => {
    const r = await call("GET", "/portfolio", undefined, { jar: false });
    expect(r.status).toBe(401);
  });

  it("rejects a wrong password and a replayed code", async () => {
    await env.DB.prepare("UPDATE users SET totp_last_step = 0 WHERE id = 1").run();
    const c = await code();
    const ok = await call("POST", "/auth/login/password", { password: PASSWORD, code: c });
    expect(ok.status).toBe(200);
    const replay = await call("POST", "/auth/login/password", { password: PASSWORD, code: c });
    expect(replay.status).toBe(401);
    const wrong = await call("POST", "/auth/login/password", { password: "wrong password!!", code: await code() });
    expect(wrong.status).toBe(401);
    await signIn();
  });

  it("blocks after 5 failed attempts (rate limit)", async () => {
    await env.DB.prepare("DELETE FROM login_failures").run();
    for (let i = 0; i < 5; i++) await call("POST", "/auth/login/password", { password: "wrong password!!", code: "000000" });
    const r = await call("POST", "/auth/login/password", { password: PASSWORD, code: await code() });
    expect(r.status).toBe(429);
    await signIn();
  });
});

describe("transactions, brokers and cash", () => {
  let buyId = 0;
  const day = 86_400_000;

  it("records a buy and values the portfolio", async () => {
    const r = await call("POST", "/transactions", { symbol: "NVDA", type: "buy", quantity: 10, price: 100, fee: 1, currency: "USD", date: Date.now() - 30 * day, broker: "Saxo" });
    expect(r.status).toBe(200);
    buyId = r.body.id;
    const pf = await call("GET", "/portfolio");
    expect(pf.body.holdings).toHaveLength(1);
    expect(pf.body.holdings[0].quantity).toBe(10);
    expect(pf.body.totals.cost.usd).toBeCloseTo(1001);
    expect(pf.body.brokers.map((b: { name: string }) => b.name)).toContain("Saxo");
  });

  it("refuses to sell more than held", async () => {
    const r = await call("POST", "/transactions", { symbol: "NVDA", type: "sell", quantity: 11, price: 100, fee: 0, currency: "USD", date: Date.now() - day });
    expect(r.status).toBe(400);
  });

  it("refuses an edit that would break a later sale", async () => {
    const sell = await call("POST", "/transactions", { symbol: "NVDA", type: "sell", quantity: 5, price: 150, fee: 0, currency: "USD", date: Date.now() - day });
    expect(sell.status).toBe(200);
    const edit = await call("PUT", `/transactions/${buyId}`, { type: "buy", quantity: 2, price: 100, fee: 1, currency: "USD", date: Date.now() - 30 * day, broker: "Saxo" });
    expect(edit.status).toBe(400);
  });

  it("moves cash on buys, and undoes it on edit and delete", async () => {
    expect((await call("PUT", "/cash", { broker: "Bolero", currency: "USD", amount: 1000 })).status).toBe(200);
    const usd = async () => (await call("GET", "/cash")).body.find((c: { broker: string }) => c.broker === "Bolero").amount;
    const add = await call("POST", "/transactions", { symbol: "AAPL", type: "buy", quantity: 2, price: 100, fee: 2, currency: "USD", date: Date.now() - day, broker: "Bolero", cashAdjust: true });
    expect(add.body.cashApplied).toBe(-202);
    expect(await usd()).toBeCloseTo(798);
    await call("PUT", `/transactions/${add.body.id}`, { type: "buy", quantity: 3, price: 100, fee: 2, currency: "USD", date: Date.now() - day, broker: "Bolero" });
    expect(await usd()).toBeCloseTo(698);
    await call("DELETE", `/transactions/${add.body.id}`);
    expect(await usd()).toBeCloseTo(1000);
  });

  it("includes cash in the total", async () => {
    const pf = (await call("GET", "/portfolio")).body;
    expect(pf.totals.cash.usd).toBeCloseTo(1000);
    expect(pf.totals.total.usd).toBeCloseTo(pf.totals.value.usd + 1000);
  });
});

describe("app lock and PIN", () => {
  it("locks the session and refuses data until unlocked with the PIN", async () => {
    // Fresh password sign-in so the PIN can be set (sensitive change).
    await signIn();
    expect((await call("PUT", "/auth/me/pin", { pin: "1234" })).status).toBe(400); // too easy
    expect((await call("PUT", "/auth/me/pin", { pin: "481516" })).status).toBe(200);
    await call("POST", "/auth/lock", {});
    expect((await call("GET", "/portfolio")).status).toBe(401);
    expect((await call("GET", "/auth/status")).body).toMatchObject({ locked: true, pin: true, pinLength: 6 });
    expect((await call("POST", "/auth/unlock/pin", { pin: "000000" })).status).toBe(401);
    const ok = await call("POST", "/auth/unlock/pin", { pin: "481516" });
    expect(ok.status).toBe(200);
    expect(ok.body.status.authenticated).toBe(true);
    expect((await call("GET", "/portfolio")).status).toBe(200);
  });
});

describe("backup and restore", () => {
  it("round-trips all data and never includes secrets", async () => {
    const b = await call("GET", "/backup");
    expect(b.status).toBe(200);
    expect(JSON.stringify(b.body)).not.toMatch(/password_hash|totp_secret|public_key/);
    const before = (await call("GET", "/transactions")).body.length;
    const any = (await call("GET", "/transactions")).body.find((t: { type: string }) => t.type === "sell");
    await call("DELETE", `/transactions/${any.id}`);
    expect((await call("GET", "/transactions")).body.length).toBe(before - 1);
    await signIn(); // restore needs a fresh sign-in
    const r = await call("POST", "/backup/restore", { backup: b.body });
    expect(r.status).toBe(200);
    expect((await call("GET", "/transactions")).body.length).toBe(before);
  });

  it("rejects a file that isn't a backup", async () => {
    expect((await call("POST", "/backup/restore", { backup: { hello: "world" } })).status).toBe(400);
  });
});

describe("analytics, quant and health (mock prices)", () => {
  it("computes analytics", async () => {
    const r = await call("GET", "/analytics?range=3M");
    expect(r.status).toBe(200);
    expect(r.body.empty).toBe(false);
    expect(r.body.t.length).toBeGreaterThan(10);
  });

  it("scores a watchlist asset", async () => {
    await call("POST", "/watchlist", { symbol: "SOL-USD" });
    const r = await call("GET", "/quant/item/SOL-USD");
    expect(r.status).toBe(200);
    expect(r.body.score).toBeGreaterThanOrEqual(-100);
    expect(r.body.score).toBeLessThanOrEqual(100);
    expect(["strong_buy", "buy", "hold", "weak", "avoid"]).toContain(r.body.signal);
    expect(r.body.levels.stop).toBeLessThan(r.body.levels.entryHigh);
  });

  it("accepts a quant agent and rejects an out-of-range score", async () => {
    expect((await call("POST", "/alerts", { symbol: "SOL-USD", condition: "quant_buy", threshold: 15 })).status).toBe(200);
    expect((await call("POST", "/alerts", { symbol: "SOL-USD", condition: "quant_buy", threshold: 500 })).status).toBe(400);
  });

  it("reports data health", async () => {
    const r = await call("GET", "/health");
    expect(r.status).toBe(200);
    expect(r.body.mock).toBe(true);
    expect(r.body.probes.every((p: { ok: boolean }) => p.ok)).toBe(true);
  });
});
