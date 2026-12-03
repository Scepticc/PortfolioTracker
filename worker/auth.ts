// Authentication: first-run setup, passkeys (Face ID / Touch ID), password + TOTP,
// sessions, rate limiting, step-up re-auth and audit logging.
import { Hono, type Context, type MiddlewareHandler } from "hono";
import { getCookie, setCookie, deleteCookie } from "hono/cookie";
import {
  generateAuthenticationOptions,
  generateRegistrationOptions,
  verifyAuthenticationResponse,
  verifyRegistrationResponse,
} from "@simplewebauthn/server";
import type { AppEnv, Env, Session } from "./env";
import {
  b64url, base32Encode, fromB64url, hashPassword, randomBytes, randomToken,
  safeEqual, sha256, verifyPassword, verifyTotp,
} from "./lib/crypto";

const SESSION_COOKIE = "__Host-sid";
const CHALLENGE_COOKIE = "__Host-chal";
const SETUP_COOKIE = "__Host-setup";
const SESSION_MAX_AGE = 7 * 24 * 3600_000; // absolute lifetime
const STEP_UP_WINDOW = 5 * 60_000;          // sensitive actions need auth within 5 min
const FAIL_WINDOW = 15 * 60_000;
const MAX_FAILS_PER_IP = 5;
const MAX_FAILS_GLOBAL = 20;
const MIN_PASSWORD = 12;

type C = Context<AppEnv>;

const ip = (c: C) => c.req.header("CF-Connecting-IP") ?? "local";
const ua = (c: C) => (c.req.header("User-Agent") ?? "").slice(0, 200);
const rp = (c: C) => {
  const url = new URL(c.req.url);
  return { rpID: url.hostname, origin: url.origin };
};

function cookieOpts(maxAgeSec: number) {
  return { httpOnly: true, secure: true, sameSite: "Strict" as const, path: "/", maxAge: maxAgeSec };
}

export async function audit(env: Env, event: string, c?: C, detail?: unknown) {
  await env.DB.prepare("INSERT INTO audit_log (at, event, ip, user_agent, detail) VALUES (?,?,?,?,?)")
    .bind(Date.now(), event, c ? ip(c) : null, c ? ua(c) : null, detail ? JSON.stringify(detail) : null)
    .run();
}

async function getUser(env: Env) {
  return env.DB.prepare("SELECT * FROM users WHERE id = 1").first<{
    name: string; password_hash: string; password_salt: string; password_iter: number;
    totp_secret: string | null; totp_last_step: number; webauthn_user_id: string;
    currency: "EUR" | "USD"; autolock_minutes: number; created_at: number;
  }>();
}

// ---------- rate limiting ----------
async function checkRateLimit(c: C) {
  const since = Date.now() - FAIL_WINDOW;
  const row = await c.env.DB.prepare(
    "SELECT SUM(CASE WHEN ip = ? THEN 1 ELSE 0 END) AS mine, COUNT(*) AS total FROM login_failures WHERE at > ?",
  ).bind(ip(c), since).first<{ mine: number | null; total: number }>();
  if ((row?.mine ?? 0) >= MAX_FAILS_PER_IP || (row?.total ?? 0) >= MAX_FAILS_GLOBAL) {
    return c.json({ error: "Too many attempts. Try again in 15 minutes." }, 429);
  }
  return null;
}

async function recordFailure(c: C, event: string, detail?: unknown) {
  await c.env.DB.batch([
    c.env.DB.prepare("INSERT INTO login_failures (ip, at) VALUES (?, ?)").bind(ip(c), Date.now()),
    c.env.DB.prepare("DELETE FROM login_failures WHERE at < ?").bind(Date.now() - 24 * 3600_000),
  ]);
  await audit(c.env, event, c, detail);
}

// ---------- sessions ----------
async function createSession(c: C, method: string) {
  // Rotate: kill any existing session carried by this browser.
  const old = getCookie(c, SESSION_COOKIE);
  if (old) await c.env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(await sha256(old)).run();

  const token = randomToken(32);
  const now = Date.now();
  await c.env.DB.prepare(
    "INSERT INTO sessions (id_hash, created_at, last_seen_at, auth_at, expires_at, method, ip, user_agent) VALUES (?,?,?,?,?,?,?,?)",
  ).bind(await sha256(token), now, now, now, now + SESSION_MAX_AGE, method, ip(c), ua(c)).run();
  setCookie(c, SESSION_COOKIE, token, cookieOpts(SESSION_MAX_AGE / 1000));
  await audit(c.env, "login", c, { method });
}

/** Idle time before the app locks. 0 = never (only the 7-day sign-in), -1 = when the app is closed. */
function idleLimitMs(minutes: number) {
  if (minutes > 0) return minutes * 60_000;
  if (minutes === -1) return 5 * 60_000; // server-side backstop; the client locks on close
  return Infinity;
}

type SessionState =
  | { state: "ok"; session: Session }
  | { state: "locked"; idHash: string }
  | null;

/**
 * A session lives 7 days. Within that week it can be "locked" (idle too long, or locked by hand):
 * the cookie then only allows unlocking with Face ID / passkey or the PIN, nothing else.
 */
async function loadSessionState(c: C): Promise<SessionState> {
  const token = getCookie(c, SESSION_COOKIE);
  if (!token) return null;
  const idHash = await sha256(token);
  const row = await c.env.DB.prepare(
    "SELECT s.*, u.autolock_minutes FROM sessions s, users u WHERE s.id_hash = ? AND u.id = 1",
  ).bind(idHash).first<{ created_at: number; last_seen_at: number; auth_at: number; expires_at: number; method: string; autolock_minutes: number }>();
  if (!row) return null;
  const now = Date.now();
  if (row.expires_at < now) {
    await c.env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(idHash).run();
    return null;
  }
  // last_seen_at = 0 marks a session locked by hand ("Lock now" or closing the app).
  if (row.last_seen_at === 0 || now - row.last_seen_at > idleLimitMs(row.autolock_minutes)) {
    if (row.last_seen_at !== 0) await c.env.DB.prepare("UPDATE sessions SET last_seen_at = 0 WHERE id_hash = ?").bind(idHash).run();
    return { state: "locked", idHash };
  }
  if (now - row.last_seen_at > 30_000) {
    await c.env.DB.prepare("UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?").bind(now, idHash).run();
  }
  return { state: "ok", session: { idHash, createdAt: row.created_at, lastSeenAt: now, authAt: row.auth_at, method: row.method } };
}

export const requireAuth: MiddlewareHandler<AppEnv> = async (c, next) => {
  const st = await loadSessionState(c);
  if (!st || st.state !== "ok") {
    if (!st) deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
    return c.json({ error: "locked" }, 401);
  }
  c.set("session", st.session);
  await next();
};

// ---------- app PIN (stored hashed in KV) ----------
type PinRecord = { hash: string; salt: string; iter: number; len: number };
const PIN_KEY = "auth:pin";
const MAX_PIN_TRIES = 5;
// A 4–8 digit PIN can't be made brute-force-proof by hashing; the real protection is the
// 5-try limit and the PIN being stored server-side only. A light hash keeps unlocking instant.
const PIN_ITER = 5_000;
const getPin = (env: Env) => env.CACHE.get<PinRecord>(PIN_KEY, "json");

function weakPin(pin: string) {
  if (/^(\d)\1+$/.test(pin)) return true; // 0000, 111111
  const asc = "01234567890123456789", desc = "98765432109876543210";
  return asc.includes(pin) || desc.includes(pin); // 1234, 654321
}

function needsStepUp(c: C) {
  return Date.now() - c.get("session").authAt > STEP_UP_WINDOW;
}
const stepUpResponse = (c: C) => c.json({ error: "reauth", message: "Confirm it's you to continue." }, 403);

// ---------- challenges (stored in KV, bound to a cookie) ----------
async function putChallenge(c: C, challenge: string, kind: string) {
  const id = randomToken(16);
  await c.env.CACHE.put(`chal:${id}`, JSON.stringify({ challenge, kind }), { expirationTtl: 300 });
  setCookie(c, CHALLENGE_COOKIE, id, cookieOpts(300));
}
async function takeChallenge(c: C, kind: string): Promise<string | null> {
  const id = getCookie(c, CHALLENGE_COOKIE);
  if (!id) return null;
  const raw = await c.env.CACHE.get<{ challenge: string; kind: string }>(`chal:${id}`, "json");
  await c.env.CACHE.delete(`chal:${id}`); // single use
  deleteCookie(c, CHALLENGE_COOKIE, { path: "/", secure: true });
  return raw && raw.kind === kind ? raw.challenge : null;
}

// =================================================================================
export const auth = new Hono<AppEnv>();

async function statusPayload(c: C) {
  const user = await getUser(c.env);
  const st = user ? await loadSessionState(c) : null;
  const ok = st?.state === "ok";
  const [pk, pinRec] = user
    ? await Promise.all([c.env.DB.prepare("SELECT COUNT(*) AS n FROM passkeys").first<{ n: number }>(), getPin(c.env)])
    : [null, null];
  return {
    setupDone: !!user,
    authenticated: ok,
    locked: st?.state === "locked",
    pin: !!pinRec,
    pinLength: pinRec?.len,
    totp: user ? !!user.totp_secret : true,
    name: ok ? user!.name : undefined,
    passkeys: pk?.n ?? 0,
    currency: ok ? user!.currency : undefined,
    theme: ok ? ((user as { theme?: string }).theme ?? "black") : undefined,
    autolockMinutes: ok ? user!.autolock_minutes : undefined,
    memberSince: ok ? user!.created_at : undefined,
  };
}

auth.get("/status", async (c) => c.json(await statusPayload(c)));

/** Lock this device without signing out: data stays inaccessible until Face ID or the PIN. */
auth.post("/lock", async (c) => {
  const token = getCookie(c, SESSION_COOKIE);
  if (token) await c.env.DB.prepare("UPDATE sessions SET last_seen_at = 0 WHERE id_hash = ?").bind(await sha256(token)).run();
  return c.json({ ok: true });
});

/** Unlock a locked (but still valid) session on this device with the app PIN. */
auth.post("/unlock/pin", async (c) => {
  const limited = await checkRateLimit(c);
  if (limited) return limited;
  const st = await loadSessionState(c);
  if (!st) return c.json({ error: "Signed out. Use Face ID or your password." }, 401);
  const idHash = st.state === "ok" ? st.session.idHash : st.idHash;
  const rec = await getPin(c.env);
  if (!rec) return c.json({ error: "No PIN set" }, 400);
  const { pin } = await c.req.json<{ pin: string }>();
  const ok = /^\d{4,8}$/.test(pin ?? "") && (await verifyPassword(pin, rec.hash, rec.salt, rec.iter));
  const failKey = `pinfail:${idHash}`;
  if (!ok) {
    const tries = Number((await c.env.CACHE.get(failKey)) ?? 0) + 1;
    await recordFailure(c, "pin_failed", { tries });
    if (tries >= MAX_PIN_TRIES) {
      await c.env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(idHash).run();
      await c.env.CACHE.delete(failKey);
      deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
      await audit(c.env, "pin_lockout", c);
      return c.json({ error: "Too many wrong PINs. Sign in with Face ID or your password.", signedOut: true }, 401);
    }
    await c.env.CACHE.put(failKey, String(tries), { expirationTtl: 3600 });
    return c.json({ error: `Wrong PIN. ${MAX_PIN_TRIES - tries} ${MAX_PIN_TRIES - tries === 1 ? "try" : "tries"} left.` }, 401);
  }
  await Promise.all([
    c.env.CACHE.delete(failKey),
    c.env.DB.prepare("UPDATE sessions SET last_seen_at = ? WHERE id_hash = ?").bind(Date.now(), idHash).run(),
    audit(c.env, "unlock_pin", c),
    // Upgrade PINs saved with the older, slower hash setting.
    rec.iter > PIN_ITER
      ? hashPassword(pin, undefined, PIN_ITER).then((h) => c.env.CACHE.put(PIN_KEY, JSON.stringify({ ...rec, hash: h.hash, salt: h.salt, iter: h.iter })))
      : null,
  ]);
  // Return the app state so the client can open straight away without another request.
  return c.json({ ok: true, status: await statusPayload(c) });
});

// ---------- first-run setup ----------
auth.post("/setup/start", async (c) => {
  if (await getUser(c.env)) return c.json({ error: "Already set up" }, 409);
  const limited = await checkRateLimit(c);
  if (limited) return limited;
  const { token, name, password } = await c.req.json<{ token: string; name: string; password: string }>();
  if (!c.env.SETUP_TOKEN || !safeEqual(token ?? "", c.env.SETUP_TOKEN)) {
    await recordFailure(c, "setup_bad_token");
    return c.json({ error: "Invalid setup token" }, 403);
  }
  if (!name?.trim() || name.length > 60) return c.json({ error: "Enter your name" }, 400);
  if (!password || password.length < MIN_PASSWORD) return c.json({ error: `Password must be at least ${MIN_PASSWORD} characters` }, 400);

  const pw = await hashPassword(password);
  const totpSecret = base32Encode(randomBytes(20));
  const id = randomToken(16);
  await c.env.CACHE.put(`setup:${id}`, JSON.stringify({ name: name.trim(), pw, totpSecret }), { expirationTtl: 900 });
  setCookie(c, SETUP_COOKIE, id, cookieOpts(900));
  const label = encodeURIComponent(`${c.env.RP_NAME}:${name.trim()}`);
  return c.json({
    secret: totpSecret,
    otpauth: `otpauth://totp/${label}?secret=${totpSecret}&issuer=${encodeURIComponent(c.env.RP_NAME)}&algorithm=SHA1&digits=6&period=30`,
  });
});

auth.post("/setup/finish", async (c) => {
  if (await getUser(c.env)) return c.json({ error: "Already set up" }, 409);
  const id = getCookie(c, SETUP_COOKIE);
  const pending = id ? await c.env.CACHE.get<{ name: string; pw: { hash: string; salt: string; iter: number }; totpSecret: string }>(`setup:${id}`, "json") : null;
  if (!pending) return c.json({ error: "Setup expired, start again" }, 400);
  const { code } = await c.req.json<{ code: string }>();
  const step = await verifyTotp(pending.totpSecret, (code ?? "").trim());
  if (step === null) return c.json({ error: "Code doesn't match. Check your authenticator app." }, 400);

  await c.env.DB.prepare(
    "INSERT INTO users (id, name, password_hash, password_salt, password_iter, totp_secret, totp_last_step, webauthn_user_id, created_at) VALUES (1,?,?,?,?,?,?,?,?)",
  ).bind(pending.name, pending.pw.hash, pending.pw.salt, pending.pw.iter, pending.totpSecret, step, b64url(randomBytes(32)), Date.now()).run();
  await c.env.CACHE.delete(`setup:${id}`);
  deleteCookie(c, SETUP_COOKIE, { path: "/", secure: true });
  await audit(c.env, "setup_complete", c);
  await createSession(c, "setup");
  return c.json({ ok: true });
});

// ---------- password + TOTP login ----------
auth.post("/login/password", async (c) => {
  const user = await getUser(c.env);
  if (!user) return c.json({ error: "Not set up" }, 400);
  const limited = await checkRateLimit(c);
  if (limited) return limited;
  const { password, code } = await c.req.json<{ password: string; code?: string }>();
  const pwOk = await verifyPassword(password ?? "", user.password_hash, user.password_salt, user.password_iter);
  // The authenticator code is optional (Account → Security). When on, both factors are checked
  // before branching so timing doesn't reveal which one failed.
  const totpOn = !!user.totp_secret;
  const step = totpOn ? await verifyTotp(user.totp_secret!, (code ?? "").trim()) : null;
  const totpOk = !totpOn || (step !== null && step > user.totp_last_step);
  if (!pwOk || !totpOk) {
    await recordFailure(c, "login_failed", { method: "password" });
    return c.json({ error: totpOn ? "Wrong password or code" : "Wrong password" }, 401);
  }
  if (totpOn) await c.env.DB.prepare("UPDATE users SET totp_last_step = ? WHERE id = 1").bind(step).run();
  await createSession(c, "password");
  return c.json({ ok: true });
});

// ---------- passkey login (Face ID / Touch ID) ----------
auth.post("/login/passkey/options", async (c) => {
  if (!(await getUser(c.env))) return c.json({ error: "Not set up" }, 400);
  const limited = await checkRateLimit(c);
  if (limited) return limited;
  const { results } = await c.env.DB.prepare("SELECT id, transports FROM passkeys").all<{ id: string; transports: string | null }>();
  if (!results.length) return c.json({ error: "No passkeys registered" }, 400);
  const options = await generateAuthenticationOptions({
    rpID: rp(c).rpID,
    userVerification: "required", // forces Face ID / Touch ID / device PIN
    allowCredentials: results.map((r) => ({ id: r.id, transports: r.transports ? JSON.parse(r.transports) : undefined })),
  });
  await putChallenge(c, options.challenge, "auth");
  return c.json(options);
});

auth.post("/login/passkey/verify", async (c) => {
  const limited = await checkRateLimit(c);
  if (limited) return limited;
  const body = await c.req.json<any>();
  const challenge = await takeChallenge(c, "auth");
  const pk = await c.env.DB.prepare("SELECT * FROM passkeys WHERE id = ?").bind(body?.id ?? "").first<{
    id: string; public_key: string; counter: number; transports: string | null; name: string;
  }>();
  if (!challenge || !pk) {
    await recordFailure(c, "login_failed", { method: "passkey", reason: "unknown credential or challenge" });
    return c.json({ error: "Passkey not recognised" }, 401);
  }
  const { rpID, origin } = rp(c);
  try {
    const v = await verifyAuthenticationResponse({
      response: body,
      expectedChallenge: challenge,
      expectedOrigin: origin,
      expectedRPID: rpID,
      requireUserVerification: true,
      credential: {
        id: pk.id,
        publicKey: fromB64url(pk.public_key),
        counter: pk.counter,
        transports: pk.transports ? JSON.parse(pk.transports) : undefined,
      },
    });
    if (!v.verified) throw new Error("not verified");
    await c.env.DB.prepare("UPDATE passkeys SET counter = ?, last_used_at = ? WHERE id = ?")
      .bind(v.authenticationInfo.newCounter, Date.now(), pk.id).run();
  } catch (e) {
    await recordFailure(c, "login_failed", { method: "passkey", reason: (e as Error).message });
    return c.json({ error: "Passkey verification failed" }, 401);
  }
  await createSession(c, `passkey:${pk.name}`);
  return c.json({ ok: true });
});

// ---------- everything below requires a session ----------
auth.use("/logout", requireAuth);
auth.use("/me/*", requireAuth);

auth.post("/logout", async (c) => {
  await c.env.DB.prepare("DELETE FROM sessions WHERE id_hash = ?").bind(c.get("session").idHash).run();
  deleteCookie(c, SESSION_COOKIE, { path: "/", secure: true });
  await audit(c.env, "logout", c);
  return c.json({ ok: true });
});

auth.patch("/me/settings", async (c) => {
  const { currency, autolockMinutes, name, theme } = await c.req.json<{ currency?: string; autolockMinutes?: number; name?: string; theme?: string }>();
  if (theme !== undefined && !["black", "meridian"].includes(theme)) return c.json({ error: "Bad theme" }, 400);
  if (currency && !["EUR", "USD"].includes(currency)) return c.json({ error: "Bad currency" }, 400);
  if (autolockMinutes !== undefined && (!Number.isInteger(autolockMinutes) || autolockMinutes < -1 || autolockMinutes > 60)) {
    return c.json({ error: "Auto-lock must be -1 (on close), 0 (never) or 1–60 minutes" }, 400);
  }
  if (name !== undefined && (!name.trim() || name.length > 60)) return c.json({ error: "Bad name" }, 400);
  await c.env.DB.prepare(
    "UPDATE users SET currency = COALESCE(?, currency), autolock_minutes = COALESCE(?, autolock_minutes), name = COALESCE(?, name), theme = COALESCE(?, theme) WHERE id = 1",
  ).bind(currency ?? null, autolockMinutes ?? null, name?.trim() ?? null, theme ?? null).run();
  return c.json({ ok: true });
});

auth.post("/me/password", async (c) => {
  if (needsStepUp(c)) return stepUpResponse(c);
  const { current, next } = await c.req.json<{ current: string; next: string }>();
  const user = (await getUser(c.env))!;
  if (!(await verifyPassword(current ?? "", user.password_hash, user.password_salt, user.password_iter))) {
    await audit(c.env, "password_change_failed", c);
    return c.json({ error: "Current password is wrong" }, 400);
  }
  if (!next || next.length < MIN_PASSWORD) return c.json({ error: `Password must be at least ${MIN_PASSWORD} characters` }, 400);
  const pw = await hashPassword(next);
  await c.env.DB.batch([
    c.env.DB.prepare("UPDATE users SET password_hash = ?, password_salt = ?, password_iter = ? WHERE id = 1").bind(pw.hash, pw.salt, pw.iter),
    c.env.DB.prepare("DELETE FROM sessions WHERE id_hash != ?").bind(c.get("session").idHash), // sign out everywhere else
  ]);
  await audit(c.env, "password_changed", c);
  return c.json({ ok: true });
});

// Two-factor code (authenticator app): optional
auth.delete("/me/totp", async (c) => {
  if (needsStepUp(c)) return stepUpResponse(c);
  await c.env.DB.prepare("UPDATE users SET totp_secret = NULL, totp_last_step = 0 WHERE id = 1").run();
  await audit(c.env, "totp_disabled", c);
  return c.json({ ok: true });
});

auth.post("/me/totp/start", async (c) => {
  if (needsStepUp(c)) return stepUpResponse(c);
  const user = (await getUser(c.env))!;
  const secret = base32Encode(randomBytes(20));
  await c.env.CACHE.put("totp:pending", secret, { expirationTtl: 900 });
  const label = encodeURIComponent(`${c.env.RP_NAME}:${user.name}`);
  return c.json({ secret, otpauth: `otpauth://totp/${label}?secret=${secret}&issuer=${encodeURIComponent(c.env.RP_NAME)}&algorithm=SHA1&digits=6&period=30` });
});

auth.post("/me/totp/confirm", async (c) => {
  if (needsStepUp(c)) return stepUpResponse(c);
  const secret = await c.env.CACHE.get("totp:pending");
  if (!secret) return c.json({ error: "Expired, start again" }, 400);
  const { code } = await c.req.json<{ code: string }>();
  const step = await verifyTotp(secret, (code ?? "").trim());
  if (step === null) return c.json({ error: "Code doesn't match" }, 400);
  await c.env.DB.prepare("UPDATE users SET totp_secret = ?, totp_last_step = ? WHERE id = 1").bind(secret, step).run();
  await c.env.CACHE.delete("totp:pending");
  await audit(c.env, "totp_enabled", c);
  return c.json({ ok: true });
});

// App PIN
auth.put("/me/pin", async (c) => {
  if (needsStepUp(c)) return stepUpResponse(c);
  const { pin } = await c.req.json<{ pin: string }>();
  if (!/^\d{4,8}$/.test(pin ?? "")) return c.json({ error: "PIN must be 4 to 8 digits" }, 400);
  if (weakPin(pin)) return c.json({ error: "That PIN is too easy to guess" }, 400);
  const h = await hashPassword(pin, undefined, PIN_ITER);
  await c.env.CACHE.put(PIN_KEY, JSON.stringify({ hash: h.hash, salt: h.salt, iter: h.iter, len: pin.length }));
  await audit(c.env, "pin_set", c);
  return c.json({ ok: true });
});

auth.delete("/me/pin", async (c) => {
  if (needsStepUp(c)) return stepUpResponse(c);
  await c.env.CACHE.delete(PIN_KEY);
  await audit(c.env, "pin_removed", c);
  return c.json({ ok: true });
});

// Passkeys
auth.get("/me/passkeys", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT id, name, created_at, last_used_at FROM passkeys ORDER BY created_at").all();
  return c.json(results);
});

auth.post("/me/passkeys/options", async (c) => {
  // Right after setup the session is fresh, so this naturally passes for the first passkey.
  if (needsStepUp(c)) return stepUpResponse(c);
  const user = (await getUser(c.env))!;
  const { results } = await c.env.DB.prepare("SELECT id, transports FROM passkeys").all<{ id: string; transports: string | null }>();
  const options = await generateRegistrationOptions({
    rpName: c.env.RP_NAME,
    rpID: rp(c).rpID,
    userName: user.name,
    userDisplayName: user.name,
    userID: fromB64url(user.webauthn_user_id),
    attestationType: "none",
    excludeCredentials: results.map((r) => ({ id: r.id, transports: r.transports ? JSON.parse(r.transports) : undefined })),
    authenticatorSelection: { residentKey: "preferred", userVerification: "required" },
  });
  await putChallenge(c, options.challenge, "reg");
  return c.json(options);
});

auth.post("/me/passkeys/verify", async (c) => {
  if (needsStepUp(c)) return stepUpResponse(c);
  const { response, name } = await c.req.json<{ response: any; name?: string }>();
  const challenge = await takeChallenge(c, "reg");
  if (!challenge) return c.json({ error: "Challenge expired, try again" }, 400);
  const { rpID, origin } = rp(c);
  try {
    const v = await verifyRegistrationResponse({
      response, expectedChallenge: challenge, expectedOrigin: origin, expectedRPID: rpID, requireUserVerification: true,
    });
    if (!v.verified) throw new Error("not verified");
    const cred = v.registrationInfo.credential;
    const label = (name ?? "").trim().slice(0, 40) || "Passkey";
    await c.env.DB.prepare("INSERT INTO passkeys (id, public_key, counter, transports, name, created_at) VALUES (?,?,?,?,?,?)")
      .bind(cred.id, b64url(cred.publicKey), cred.counter, JSON.stringify(cred.transports ?? []), label, Date.now()).run();
    await audit(c.env, "passkey_added", c, { name: label });
    return c.json({ ok: true });
  } catch (e) {
    return c.json({ error: `Could not register passkey: ${(e as Error).message}` }, 400);
  }
});

auth.delete("/me/passkeys/:id", async (c) => {
  if (needsStepUp(c)) return stepUpResponse(c);
  const r = await c.env.DB.prepare("DELETE FROM passkeys WHERE id = ?").bind(c.req.param("id")).run();
  await audit(c.env, "passkey_removed", c);
  return c.json({ ok: r.meta.changes > 0 });
});

// Sessions
auth.get("/me/sessions", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT id_hash, created_at, last_seen_at, method, ip, user_agent FROM sessions ORDER BY last_seen_at DESC",
  ).all<{ id_hash: string; created_at: number; last_seen_at: number; method: string; ip: string; user_agent: string }>();
  const cur = c.get("session").idHash;
  return c.json(results.map((r) => ({ ...r, id: r.id_hash.slice(0, 16), id_hash: undefined, current: r.id_hash === cur })));
});

auth.delete("/me/sessions/:id", async (c) => {
  const id = c.req.param("id");
  if (!/^[\w-]{16}$/.test(id)) return c.json({ error: "Bad id" }, 400);
  await c.env.DB.prepare("DELETE FROM sessions WHERE substr(id_hash, 1, 16) = ? AND id_hash != ?").bind(id, c.get("session").idHash).run();
  await audit(c.env, "session_revoked", c);
  return c.json({ ok: true });
});

auth.post("/me/sessions/revoke-others", async (c) => {
  await c.env.DB.prepare("DELETE FROM sessions WHERE id_hash != ?").bind(c.get("session").idHash).run();
  await audit(c.env, "sessions_revoked_all", c);
  return c.json({ ok: true });
});

auth.get("/me/audit", async (c) => {
  const { results } = await c.env.DB.prepare("SELECT at, event, ip, user_agent, detail FROM audit_log ORDER BY at DESC LIMIT 100").all();
  return c.json(results);
});
