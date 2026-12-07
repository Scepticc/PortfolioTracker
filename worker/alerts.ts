// "Agents": price alerts evaluated by a cron trigger every 5 minutes.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { getQuotes } from "./prices";
import { ensureAsset } from "./portfolio";
import { pushAll } from "./push";
import { analyze, type QuantResult } from "./quant";

interface Alert {
  id: number; symbol: string; condition: "above" | "below" | "change_up" | "change_down" | "quant_buy";
  threshold: number; note: string | null; status: "watching" | "triggered" | "paused";
  repeat: number; last_price: number | null; triggered_at: number | null; created_at: number;
}

const REPEAT_COOLDOWN = 60 * 60_000;
const QUANT_COOLDOWN = 24 * 60 * 60_000; // quant signals change at most daily
const MAX_FRESH_QUANT_PER_RUN = 2;       // stay inside the Workers CPU budget per cron run

export function describe(a: Pick<Alert, "symbol" | "condition" | "threshold">) {
  const s = a.symbol.replace(/-USD$/, "");
  switch (a.condition) {
    case "above": return `${s} rises above ${a.threshold}`;
    case "below": return `${s} drops below ${a.threshold}`;
    case "change_up": return `${s} is up ${a.threshold}% today`;
    case "change_down": return `${s} is down ${a.threshold}% today`;
    case "quant_buy": return `${s} gets a quant ${a.threshold >= 40 ? "Strong buy" : "Buy"} signal (score ≥ ${a.threshold})`;
  }
}

async function notify(env: Env, text: string) {
  if (!env.TELEGRAM_BOT_TOKEN || !env.TELEGRAM_CHAT_ID) return;
  await fetch(`https://api.telegram.org/bot${env.TELEGRAM_BOT_TOKEN}/sendMessage`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ chat_id: env.TELEGRAM_CHAT_ID, text }),
  }).catch((e) => console.warn("telegram failed", e));
}

export async function evaluateAlerts(env: Env) {
  const { results } = await env.DB.prepare("SELECT * FROM alerts WHERE status = 'watching'").all<Alert>();
  if (!results.length) return;
  const priceAlerts = results.filter((a) => a.condition !== "quant_buy");
  const quantAlerts = results.filter((a) => a.condition === "quant_buy");
  const quotes = await getQuotes(env, priceAlerts.map((a) => a.symbol));
  const now = Date.now();
  const stmts: D1PreparedStatement[] = [];
  for (const a of priceAlerts) {
    const q = quotes[a.symbol];
    if (!q) continue;
    const hit =
      (a.condition === "above" && q.price >= a.threshold) ||
      (a.condition === "below" && q.price <= a.threshold) ||
      (a.condition === "change_up" && q.changePct >= a.threshold) ||
      (a.condition === "change_down" && q.changePct <= -a.threshold);
    const cooling = a.repeat && a.triggered_at && now - a.triggered_at < REPEAT_COOLDOWN;
    if (hit && !cooling) {
      const body = `Now ${q.price.toFixed(2)} ${q.currency} (${q.changePct >= 0 ? "+" : ""}${q.changePct.toFixed(2)}% today)${a.note ? ` · ${a.note}` : ""}`;
      await Promise.all([
        notify(env, `🔔 ${describe(a)}\n${body}`),
        pushAll(env, { title: `${describe(a)}`, body, url: a.note?.startsWith("Plan ·") ? `/#/quant/analysis/${encodeURIComponent(a.symbol)}` : `/#/asset/${encodeURIComponent(a.symbol)}`, tag: `alert-${a.id}` }).catch((e) => console.warn("push failed", e)),
      ]);
      stmts.push(env.DB.prepare("UPDATE alerts SET status = ?, triggered_at = ?, last_price = ? WHERE id = ?")
        .bind(a.repeat ? "watching" : "triggered", now, q.price, a.id));
    } else {
      stmts.push(env.DB.prepare("UPDATE alerts SET last_price = ? WHERE id = ?").bind(q.price, a.id));
    }
  }

  // Quant agents: use the cached daily analysis; compute at most a couple of fresh ones per run.
  let fresh = 0;
  for (const a of quantAlerts) {
    if (a.repeat && a.triggered_at && now - a.triggered_at < QUANT_COOLDOWN) continue;
    const cachedHit = await env.CACHE.get(`quant:v1:${a.symbol}`);
    if (!cachedHit) {
      if (fresh >= MAX_FRESH_QUANT_PER_RUN) continue;
      fresh++;
    }
    const asset = await env.DB.prepare("SELECT name, type, currency FROM assets WHERE symbol = ?").bind(a.symbol).first<{ name: string; type: string; currency: string }>();
    if (!asset) continue;
    let r: QuantResult | null = null;
    try { r = await analyze(env, a.symbol, asset.name, asset.type, asset.currency); } catch (e) { console.warn("quant agent failed", a.symbol, (e as Error).message); }
    if (!r) continue;
    if (r.score >= a.threshold) {
      const L = r.levels;
      const f = (v: number) => v.toFixed(v < 10 ? 3 : 2);
      const body = `${r.label} · score ${r.score} · entry ${f(L.entryLow)}–${f(L.entryHigh)} ${r.currency}, stop ${f(L.stop)}, target ${f(L.target)}${a.note ? ` · ${a.note}` : ""}`;
      const title = `${a.symbol.replace(/-USD$/, "")}: quant ${r.label} signal`;
      await Promise.all([
        notify(env, `📈 ${title}\n${body}`),
        pushAll(env, { title, body, url: "/#/agents", tag: `quant-${a.id}` }).catch((e) => console.warn("push failed", e)),
      ]);
      stmts.push(env.DB.prepare("UPDATE alerts SET status = ?, triggered_at = ?, last_price = ? WHERE id = ?")
        .bind(a.repeat ? "watching" : "triggered", now, r.score, a.id));
    } else {
      stmts.push(env.DB.prepare("UPDATE alerts SET last_price = ? WHERE id = ?").bind(r.score, a.id));
    }
  }
  if (stmts.length) await env.DB.batch(stmts);
}

export const alerts = new Hono<AppEnv>();

alerts.get("/", async (c) => {
  const { results } = await c.env.DB.prepare(
    "SELECT al.*, a.name FROM alerts al JOIN assets a USING (symbol) ORDER BY CASE status WHEN 'triggered' THEN 0 WHEN 'watching' THEN 1 ELSE 2 END, created_at DESC",
  ).all<Alert & { name: string }>();
  const quotes = await getQuotes(c.env, results.map((a) => a.symbol));
  const quantInfo = Object.fromEntries(await Promise.all(results.filter((a) => a.condition === "quant_buy").map(async (a) => {
    const r = await c.env.CACHE.get<QuantResult>(`quant:v1:${a.symbol}`, "json");
    return [a.id, r ? { score: r.score, label: r.label, signal: r.signal, asOf: r.asOf } : null] as const;
  })));
  return c.json({
    telegram: !!(c.env.TELEGRAM_BOT_TOKEN && c.env.TELEGRAM_CHAT_ID),
    pushDevices: ((await c.env.CACHE.get<unknown[]>("push:subs", "json")) ?? []).length,
    alerts: results.map((a) => ({ ...a, text: describe(a), quote: quotes[a.symbol] ?? null, quant: quantInfo[a.id] ?? null })),
  });
});

alerts.post("/", async (c) => {
  const b = await c.req.json<{ symbol: string; condition: Alert["condition"]; threshold: number; note?: string; repeat?: boolean }>();
  if (!["above", "below", "change_up", "change_down", "quant_buy"].includes(b.condition)) return c.json({ error: "Bad condition" }, 400);
  const threshold = Number(b.threshold);
  if (b.condition === "quant_buy") {
    if (!Number.isFinite(threshold) || threshold < -100 || threshold > 100) return c.json({ error: "Score must be between −100 and 100" }, 400);
  } else if (!(threshold > 0) || !Number.isFinite(threshold)) return c.json({ error: "Threshold must be > 0" }, 400);
  const count = await c.env.DB.prepare("SELECT COUNT(*) AS n FROM alerts").first<{ n: number }>();
  if ((count?.n ?? 0) >= 100) return c.json({ error: "Alert limit reached" }, 400);
  try {
    await ensureAsset(c.env, b.symbol);
  } catch (e) {
    return c.json({ error: (e as Error).message }, 400);
  }
  await c.env.DB.prepare("INSERT INTO alerts (symbol, condition, threshold, note, repeat, created_at) VALUES (?,?,?,?,?,?)")
    .bind(b.symbol, b.condition, threshold, b.note?.slice(0, 200) ?? null, b.repeat ? 1 : 0, Date.now()).run();
  return c.json({ ok: true });
});

alerts.patch("/:id", async (c) => {
  const { status } = await c.req.json<{ status: Alert["status"] }>();
  if (!["watching", "paused"].includes(status)) return c.json({ error: "Bad status" }, 400);
  await c.env.DB.prepare("UPDATE alerts SET status = ? WHERE id = ?").bind(status, Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});

alerts.delete("/:id", async (c) => {
  await c.env.DB.prepare("DELETE FROM alerts WHERE id = ?").bind(Number(c.req.param("id"))).run();
  return c.json({ ok: true });
});
