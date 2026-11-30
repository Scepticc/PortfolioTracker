// Push notification subscriptions (one per device) and delivery.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { recordError, recordOk } from "./health";
import { generateVapidKeys, sendPush, type PushMessage, type PushSubscriptionJSON, type VapidKeys } from "./lib/webpush";

type StoredSub = PushSubscriptionJSON & { device: string; created: number };
const SUBS = "push:subs", VAPID = "push:vapid", ORIGIN = "push:origin";

// Only real browser push services may be stored: the server POSTs to these URLs later.
const PUSH_HOSTS = [/\.push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^android\.googleapis\.com$/, /\.push\.services\.mozilla\.com$/, /\.notify\.windows\.com$/];
const validEndpoint = (u: string) => {
  try {
    const url = new URL(u);
    return url.protocol === "https:" && PUSH_HOSTS.some((re) => re.test(url.hostname));
  } catch { return false; }
};

async function vapid(env: Env): Promise<VapidKeys> {
  const k = await env.CACHE.get<VapidKeys>(VAPID, "json");
  if (k) return k;
  const fresh = await generateVapidKeys(); // created once, kept forever
  await env.CACHE.put(VAPID, JSON.stringify(fresh));
  return fresh;
}
const subs = async (env: Env) => (await env.CACHE.get<StoredSub[]>(SUBS, "json")) ?? [];

/** Send to every subscribed device; drops subscriptions the push service says are gone. */
export async function pushAll(env: Env, msg: PushMessage) {
  const list = await subs(env);
  if (!list.length) return [];
  const [keys, origin] = await Promise.all([vapid(env), env.CACHE.get(ORIGIN)]);
  const subject = origin && origin.startsWith("https://") ? origin : "mailto:alerts@example.invalid";
  const results = await Promise.all(list.map(async (s) => {
    try { return { device: s.device, endpoint: s.endpoint, status: await sendPush(s, msg, keys, subject) }; }
    catch (e) { return { device: s.device, endpoint: s.endpoint, status: 0, error: (e as Error).message }; }
  }));
  const gone = new Set(results.filter((r) => r.status === 404 || r.status === 410).map((r) => r.endpoint));
  if (gone.size) await env.CACHE.put(SUBS, JSON.stringify(list.filter((s) => !gone.has(s.endpoint))));
  const failed = results.filter((r) => !(r.status >= 200 && r.status < 300) && r.status !== 404 && r.status !== 410);
  if (failed.length) await recordError(env, "push", failed.map((f) => `${f.device}: ${"error" in f && f.error ? f.error : `HTTP ${f.status}`}`).join("; ")).catch(() => {});
  else if (results.length) await recordOk(env, "push").catch(() => {});
  return results.map((r) => ({ device: r.device, status: r.status, ok: r.status >= 200 && r.status < 300, error: "error" in r ? r.error : undefined }));
}

export const push = new Hono<AppEnv>();

push.get("/key", async (c) => {
  const [k, list] = await Promise.all([vapid(c.env), subs(c.env)]);
  return c.json({ publicKey: k.publicKey, devices: list.map((s) => ({ device: s.device, created: s.created, endpoint: s.endpoint })) });
});

push.post("/subscribe", async (c) => {
  const { subscription, device } = await c.req.json<{ subscription: PushSubscriptionJSON; device?: string }>();
  if (!subscription?.endpoint || !validEndpoint(subscription.endpoint) || !subscription.keys?.p256dh || !subscription.keys?.auth) {
    return c.json({ error: "Not a valid push subscription" }, 400);
  }
  const list = (await subs(c.env)).filter((s) => s.endpoint !== subscription.endpoint);
  if (list.length >= 20) list.shift();
  list.push({ endpoint: subscription.endpoint, keys: { p256dh: subscription.keys.p256dh, auth: subscription.keys.auth }, device: (device ?? "Device").slice(0, 40), created: Date.now() });
  await Promise.all([c.env.CACHE.put(SUBS, JSON.stringify(list)), c.env.CACHE.put(ORIGIN, new URL(c.req.url).origin)]);
  return c.json({ ok: true });
});

push.delete("/subscribe", async (c) => {
  const endpoint = c.req.query("endpoint") ?? "";
  const list = await subs(c.env);
  await c.env.CACHE.put(SUBS, JSON.stringify(list.filter((s) => s.endpoint !== endpoint)));
  return c.json({ ok: true });
});

push.post("/test", async (c) => {
  const results = await pushAll(c.env, { title: "Notifications are on", body: "You'll get your agent alerts here, even when the app is closed.", url: "/#/agents", tag: "test" });
  return c.json({ results });
});
