import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { auth, requireAuth } from "./auth";
import { api } from "./portfolio";
import { alerts, evaluateAlerts } from "./alerts";
import { flow } from "./flow";
import { analytics } from "./analytics";
import { plan } from "./plan";
import { news } from "./news";
import { push } from "./push";
import { ensureSchema } from "./schema";
import { autoBackup, backup } from "./backup";
import { dailyQuant, quant } from "./quant";
import { signals, watchSignals } from "./signals";
import { perp } from "./perp";
import { events, watchEvents } from "./events";
import { health, recordError, recordOk } from "./health";
import { verifyAccessJwt } from "./lib/access";

const app = new Hono<AppEnv>().basePath("/api");

// Security headers on every API response.
app.use("*", async (c, next) => {
  await next();
  c.header("Cache-Control", "no-store");
  c.header("X-Content-Type-Options", "nosniff");
  c.header("Referrer-Policy", "no-referrer");
  c.header("X-Frame-Options", "DENY");
  c.header("Strict-Transport-Security", "max-age=63072000; includeSubDomains; preload");
});

// Optional: enforce Cloudflare Access at the Worker too.
app.use("*", async (c, next) => {
  if (c.env.ACCESS_TEAM_DOMAIN && c.env.ACCESS_AUD) {
    const jwt = c.req.header("Cf-Access-Jwt-Assertion");
    if (!jwt || !(await verifyAccessJwt(jwt, c.env.ACCESS_TEAM_DOMAIN, c.env.ACCESS_AUD))) {
      return c.json({ error: "Cloudflare Access required" }, 403);
    }
  }
  await next();
});

// CSRF: state-changing requests must come from our own origin with a JSON body.
app.use("*", async (c, next) => {
  if (!["GET", "HEAD", "OPTIONS"].includes(c.req.method)) {
    const origin = c.req.header("Origin");
    if (!origin || origin !== new URL(c.req.url).origin) return c.json({ error: "Bad origin" }, 403);
    const ct = c.req.header("Content-Type") ?? "";
    if (c.req.method !== "DELETE" && !ct.startsWith("application/json")) return c.json({ error: "JSON required" }, 415);
  }
  await next();
});

// Bring the database schema up to date (no-op after the first request per instance).
app.use("*", async (c, next) => {
  await ensureSchema(c.env);
  await next();
});

app.route("/auth", auth);

const priv = new Hono<AppEnv>();
priv.use("*", requireAuth);
priv.route("/", api);
priv.route("/alerts", alerts);
priv.route("/flow", flow);
priv.route("/analytics", analytics);
priv.route("/plan", plan);
priv.route("/news", news);
priv.route("/push", push);
priv.route("/backup", backup);
priv.route("/quant/signals", signals);
priv.route("/quant/perp", perp);
priv.route("/quant/events", events);
priv.route("/quant", quant);
priv.route("/health", health);
app.route("/", priv);

app.notFound((c) => c.json({ error: "Not found" }, 404));
app.onError((err, c) => {
  console.error(err);
  return c.json({ error: "Something went wrong", detail: err.message }, 500);
});

export default {
  async fetch(request: Request, env: Env, ctx: ExecutionContext) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/assets/")) {
      const res = await env.ASSETS.fetch(request);
      // Never answer a missing script/stylesheet with the HTML page.
      if ((res.headers.get("Content-Type") ?? "").includes("text/html")) {
        return new Response("Not found", { status: 404, headers: { "Content-Type": "text/plain", "Cache-Control": "no-store" } });
      }
      return res;
    }
    return app.fetch(request, env, ctx);
  },
  async scheduled(_event: ScheduledController, env: Env, ctx: ExecutionContext) {
    await ensureSchema(env);
    // Each job reports its own success/failure to the health log (shown in Account → Data health).
    const job = (name: string, p: Promise<unknown>) =>
      p.then(() => recordOk(env, `cron:${name}`)).catch((e) => {
        console.error(`${name} failed`, e);
        return recordError(env, `cron:${name}`, (e as Error).message);
      });
    ctx.waitUntil(
      Promise.all([
        recordOk(env, "cron"),
        job("alerts", evaluateAlerts(env)),
        job("backup", autoBackup(env)),
        job("quant", dailyQuant(env)),
        job("signals", watchSignals(env)),
        job("events", watchEvents(env)),
        // Housekeeping: drop expired sessions and old audit entries.
        env.DB.prepare("DELETE FROM sessions WHERE expires_at < ?").bind(Date.now()).run(),
        env.DB.prepare("DELETE FROM audit_log WHERE at < ?").bind(Date.now() - 180 * 86_400_000).run(),
      ]),
    );
  },
} satisfies ExportedHandler<Env>;
