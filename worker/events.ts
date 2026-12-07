// Events calendar: earnings and ex-dividend dates for the stocks on the list (Yahoo Finance,
// with Nasdaq as a fallback for US tickers), the Fed's meeting calendar, and this/next week's
// big US macro releases from a free economic-calendar feed. Stored in D1 and refreshed by the
// cron a few assets at a time; pushes go out the day before an event that matters.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { UA, getHistory, isMock } from "./prices";
import { pushAll } from "./push";
import { getSettings, universe } from "./quant";
import { fomcEvents, parseMacroFeed, reactions, sessionOf, type EarnInfo, type EarnQuarter, type MarketEvent } from "../src/quant/events";

const DAY = 86_400_000, HOUR = 3_600_000;
const MACRO_EVERY = 6 * HOUR;           // economic-calendar feed refresh
const SYMBOL_EVERY = 20 * HOUR;         // earnings dates per stock
const PER_RUN = 3;                      // stocks refreshed per cron run
const FEEDS = ["https://nfs.faireconomy.media/ff_calendar_thisweek.json", "https://nfs.faireconomy.media/ff_calendar_nextweek.json"];

interface Row { id: string; kind: string; symbol: string | null; at: number; title: string; detail: string; impact: number; session: string | null; estimate: number; pushed: number | null }
const toEvent = (r: Row): MarketEvent => ({ id: r.id, kind: r.kind as MarketEvent["kind"], symbol: r.symbol, at: r.at, title: r.title, detail: r.detail, impact: r.impact as 1 | 2 | 3, session: (r.session ?? null) as MarketEvent["session"], estimate: !!r.estimate });

/** Stocks and ETFs on the list can have earnings / dividends; crypto, FX and indices can't. */
const hasCalendar = (x: { symbol: string; type: string }) => x.type !== "crypto" && !/=X$|=F$|^\^/.test(x.symbol);

function upsert(env: Env, e: MarketEvent) {
  return env.DB.prepare(`INSERT INTO events (id, kind, symbol, at, title, detail, impact, session, estimate) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET at = excluded.at, title = excluded.title, detail = excluded.detail, impact = excluded.impact, session = excluded.session, estimate = excluded.estimate,
    pushed = CASE WHEN events.at = excluded.at THEN events.pushed ELSE NULL END`)
    .bind(e.id, e.kind, e.symbol, e.at, e.title, e.detail, e.impact, e.session, e.estimate ? 1 : 0);
}

// ---------- Yahoo (needs a cookie + "crumb" since 2023) ----------
let auth: { cookie: string; crumb: string; exp: number } | null = null;
async function yahooAuth() {
  if (auth && auth.exp > Date.now()) return auth;
  const r = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA }, redirect: "manual" });
  const raw = r.headers.get("set-cookie") ?? "";
  const cookie = raw.split(/,(?=\s*[A-Za-z0-9_]+=)/).map((c) => c.split(";")[0].trim()).filter(Boolean).join("; ");
  if (!cookie) throw new Error("Yahoo: no cookie");
  const cr = await fetch("https://query2.finance.yahoo.com/v1/test/getcrumb", { headers: { "User-Agent": UA, Cookie: cookie } });
  const crumb = (await cr.text()).trim();
  if (!cr.ok || !crumb || crumb.length > 40 || crumb.includes("<")) throw new Error(`Yahoo crumb ${cr.status}`);
  auth = { cookie, crumb, exp: Date.now() + 6 * HOUR };
  return auth;
}

type Raw = { raw?: number } | undefined;
async function fromYahoo(symbol: string, stock: boolean) {
  const a = await yahooAuth();
  const modules = stock ? "calendarEvents,earningsHistory" : "calendarEvents";
  const res = await fetch(`https://query2.finance.yahoo.com/v10/finance/quoteSummary/${encodeURIComponent(symbol)}?modules=${modules}&crumb=${encodeURIComponent(a.crumb)}`, { headers: { "User-Agent": UA, Cookie: a.cookie, Accept: "application/json" } });
  if (res.status === 401 || res.status === 403) auth = null;
  if (!res.ok) throw new Error(`Yahoo calendar ${res.status}`);
  const body = (await res.json()) as any;
  const q = body?.quoteSummary?.result?.[0];
  if (!q) throw new Error("Yahoo: no calendar");
  const ce = q.calendarEvents ?? {};
  const dates: number[] = (ce.earnings?.earningsDate ?? []).map((d: Raw) => (d?.raw ?? 0) * 1000).filter((x: number) => x > 0);
  const history: EarnQuarter[] = (q.earningsHistory?.history ?? []).map((h: any) => ({
    q: (h.quarter?.raw ?? 0) * 1000, epsActual: h.epsActual?.raw ?? null, epsEstimate: h.epsEstimate?.raw ?? null,
    surprise: h.surprisePercent?.raw ?? null,
  })).filter((h: EarnQuarter) => h.q > 0);
  return {
    earnings: dates.length ? { at: Math.min(...dates), estimate: !!ce.earnings?.isEarningsDateEstimate || dates.length > 1, dateOnly: dates.length > 1 } : null,
    exDiv: (ce.exDividendDate as Raw)?.raw ? ce.exDividendDate.raw * 1000 : null,
    history,
  };
}

/** Nasdaq's analyst page: "Earnings announcement* for AAPL: Jan 29, 2026". US tickers only. */
async function fromNasdaq(symbol: string) {
  if (/[.=^-]/.test(symbol)) return null;
  const res = await fetch(`https://api.nasdaq.com/api/analyst/${encodeURIComponent(symbol)}/earnings-date`, { headers: { "User-Agent": UA, Accept: "application/json" } });
  if (!res.ok) throw new Error(`Nasdaq ${res.status}`);
  const body = (await res.json()) as any;
  const m = /:\s*([A-Z][a-z]{2} \d{1,2}, \d{4})/.exec(body?.data?.announcement ?? "");
  const at = m ? Date.parse(`${m[1]} 13:30:00 UTC`) : NaN;
  return { earnings: Number.isFinite(at) ? { at, estimate: /\*/.test(body?.data?.announcement ?? ""), dateOnly: true } : null, exDiv: null, history: [] as EarnQuarter[] };
}

/** Offline test data: a report somewhere in the next six weeks, four past quarters. */
function fromMock(symbol: string, stock: boolean) {
  let h = 0; for (const ch of symbol) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const now = Date.now(), d0 = Math.floor(now / DAY) * DAY;
  const inDays = [2, 5, 12, 26, 40][h % 5];
  const at = d0 + inDays * DAY + (h % 2 ? 21 * HOUR : 12 * HOUR); // after the close / before the open (UTC)
  const qEnd = (k: number) => d0 + inDays * DAY - 30 * DAY - k * 91 * DAY;
  return {
    earnings: stock ? { at, estimate: h % 3 === 0, dateOnly: false } : null,
    exDiv: d0 + ((h % 20) + 3) * DAY + 13.5 * HOUR,
    history: stock ? [0, 1, 2, 3].map((k) => ({ q: qEnd(k), epsActual: 1 + k / 10, epsEstimate: 1, surprise: ((h >> k) % 7 - 3) / 100 })) : [],
  };
}

/** Refresh one stock's calendar: next earnings, ex-dividend date, past quarters. */
export async function refreshSymbol(env: Env, x: { symbol: string; type: string; name?: string }) {
  const stock = x.type === "stock";
  let d: Awaited<ReturnType<typeof fromYahoo>> | null = null, source = "yahoo";
  if (isMock(env)) { d = fromMock(x.symbol, stock); source = "mock"; }
  else {
    try { d = await fromYahoo(x.symbol, stock); }
    catch (e) {
      console.warn("yahoo calendar failed", x.symbol, (e as Error).message);
      if (stock) { d = await fromNasdaq(x.symbol).catch(() => null); source = "nasdaq"; }
    }
  }
  const now = Date.now();
  const info: EarnInfo = { symbol: x.symbol, updated: now, source: d ? source : "none", history: d?.history ?? [] };
  const evs: MarketEvent[] = [];
  const tk = x.symbol.replace(/\..*$/, "");
  if (d?.earnings && stock) evs.push({
    id: `earn:${x.symbol}`, kind: "earnings", symbol: x.symbol, at: d.earnings.at, title: `${tk} earnings`,
    detail: `${x.name ?? tk} reports quarterly results.`, impact: 2, session: d.earnings.dateOnly ? null : sessionOf(d.earnings.at), estimate: d.earnings.estimate,
  });
  if (d?.exDiv && d.exDiv > now - DAY) evs.push({
    id: `exdiv:${x.symbol}`, kind: "exdiv", symbol: x.symbol, at: d.exDiv, title: `${tk} ex-dividend`,
    detail: "Buy before this date to receive the next dividend. The price drops by about the dividend on the day.", impact: 1, session: null, estimate: false,
  });
  await env.DB.batch([
    ...evs.map((e) => upsert(env, e)),
    // A report that already happened stays until the next date is known (for "reported yesterday").
    ...(!d?.earnings ? [env.DB.prepare("DELETE FROM events WHERE id = ? AND at < ?").bind(`earn:${x.symbol}`, now - 3 * DAY)] : []),
    env.DB.prepare("INSERT INTO earn_info (symbol, updated, data) VALUES (?, ?, ?) ON CONFLICT(symbol) DO UPDATE SET updated = excluded.updated, data = excluded.data").bind(x.symbol, now, JSON.stringify(info)),
  ]);
  return info;
}

/** The big US releases for this week and next, plus the Fed calendar. */
export async function refreshMacro(env: Env, force = false) {
  const now = Date.now();
  const last = await env.DB.prepare("SELECT updated FROM earn_info WHERE symbol = '__macro'").first<{ updated: number }>();
  if (!force && last && now - last.updated < MACRO_EVERY) return;
  let evs: MarketEvent[] = fomcEvents();
  if (isMock(env)) evs = evs.concat(mockMacro(now));
  else {
    for (const url of FEEDS) {
      try {
        const res = await fetch(url, { headers: { "User-Agent": UA, Accept: "application/json" } });
        if (res.ok) evs = evs.concat(parseMacroFeed((await res.json()) as any[]));
      } catch (e) { console.warn("macro feed failed", url, (e as Error).message); }
    }
  }
  // The fixed Fed calendar and the feed both list the decision: keep one per day.
  const seen = new Set<string>();
  evs = evs.filter((e) => { const k = e.kind === "fomc" ? `fomc:${new Date(e.at).toISOString().slice(0, 10)}` : e.id; if (seen.has(k)) return false; seen.add(k); return true; })
    .map((e) => (e.kind === "fomc" ? { ...e, id: `fomc:${new Date(e.at).toISOString().slice(0, 10)}` } : e));
  await env.DB.batch([
    ...evs.filter((e) => e.at > now - 7 * DAY).map((e) => upsert(env, e)),
    env.DB.prepare("DELETE FROM events WHERE at < ?").bind(now - 45 * DAY),
    env.DB.prepare("INSERT INTO earn_info (symbol, updated, data) VALUES ('__macro', ?, '{}') ON CONFLICT(symbol) DO UPDATE SET updated = excluded.updated").bind(now),
  ]);
}

function mockMacro(now: number): MarketEvent[] {
  const d0 = Math.floor(now / DAY) * DAY;
  const mk = (kind: MarketEvent["kind"], title: string, days: number, hour: number, impact: 1 | 2 | 3, detail: string): MarketEvent =>
    ({ id: `${kind === "macro" ? `macro:${title}` : kind}:${new Date(d0 + days * DAY).toISOString().slice(0, 10)}`, kind, symbol: null, at: d0 + days * DAY + hour * HOUR, title, detail, impact, session: null, estimate: false });
  return [
    mk("cpi", "US inflation (CPI)", 3, 13.5, 3, "Hotter than expected usually hits stocks and crypto; cooler helps."),
    mk("jobs", "US jobs report", 11, 13.5, 3, "Non-farm payrolls and unemployment."),
    mk("macro", "US retail sales", 6, 13.5, 2, "Consumer spending."),
    mk("macro", "US jobless claims", 4, 13.5, 1, "Weekly labour-market reading."),
  ];
}

const fmtIn = (ms: number) => { const h = Math.round(ms / HOUR); return h < 1 ? "within the hour" : h < 36 ? `in ${h}h` : `in ${Math.round(h / 24)} days`; };
const sess = (s: string | null) => (s === "pre" ? "before the open" : s === "post" ? "after the close" : "");

/** Cron: keep the calendar fresh, then push the day before events that matter. */
export async function watchEvents(env: Env) {
  await refreshMacro(env).catch((e) => console.warn("macro refresh failed", (e as Error).message));
  const settings = await getSettings(env);
  const list = (await universe(env, true)).filter(hasCalendar);
  const { results: info } = await env.DB.prepare("SELECT symbol, updated FROM earn_info").all<{ symbol: string; updated: number }>();
  const upd = new Map(info.map((r) => [r.symbol, r.updated]));
  const now = Date.now();
  const todo = list.filter((x) => now - (upd.get(x.symbol) ?? 0) >= SYMBOL_EVERY).sort((a, b) => (upd.get(a.symbol) ?? 0) - (upd.get(b.symbol) ?? 0)).slice(0, PER_RUN);
  for (const x of todo) await refreshSymbol(env, x).catch((e) => console.warn("calendar failed", x.symbol, (e as Error).message));

  // Pushes: earnings for assets you hold or watch, and the market-moving macro releases.
  // Sent from about a day ahead, during waking hours in Europe and the US (06–21 UTC).
  if (!settings.notify) return;
  const h = new Date(now).getUTCHours();
  if (h < 6 || h > 21) return;
  const syms = new Set(list.map((x) => x.symbol));
  const { results } = await env.DB.prepare("SELECT * FROM events WHERE pushed IS NULL AND at > ? AND at < ? ORDER BY at LIMIT 20").bind(now, now + 26 * HOUR).all<Row>();
  const due = results.filter((r) => (r.kind === "earnings" && r.symbol && syms.has(r.symbol)) || (r.symbol === null && r.impact >= 3)).slice(0, 3);
  for (const r of due) {
    const tk = r.symbol?.replace(/\..*$/, "") ?? "";
    const held = r.symbol ? list.find((x) => x.symbol === r.symbol)?.held : false;
    const body = r.kind === "earnings"
      ? `${tk} reports ${fmtIn(r.at - now)}${sess(r.session) ? `, ${sess(r.session)}` : ""}${r.estimate ? " (date estimated)" : ""}. ${held ? "You hold it: the price can gap past your stop." : "Expect a gap; new buys are a gamble until after the report."}`
      : `${r.title} ${fmtIn(r.at - now)}. ${r.detail}`;
    await pushAll(env, { title: r.kind === "earnings" ? `${tk}: earnings ${r.at - now < 18 * HOUR ? "today" : "tomorrow"}` : r.title, body: body.slice(0, 240), url: r.symbol ? `/#/quant/watchlist/${encodeURIComponent(r.symbol)}` : "/#/quant/calendar", tag: `event-${r.id}` })
      .catch((e) => console.warn("push failed", e));
    await env.DB.prepare("UPDATE events SET pushed = ? WHERE id = ?").bind(now, r.id).run();
  }
}

/** Upcoming events and earnings info for the server's signal check. */
export async function eventsFor(env: Env, symbol: string) {
  const [{ results }, inf] = await Promise.all([
    env.DB.prepare("SELECT * FROM events WHERE (symbol = ? OR symbol IS NULL) AND at > ? ORDER BY at").bind(symbol, Date.now() - DAY).all<Row>(),
    env.DB.prepare("SELECT data FROM earn_info WHERE symbol = ?").bind(symbol).first<{ data: string }>(),
  ]);
  let info: EarnInfo | null = null;
  try { info = inf ? JSON.parse(inf.data) : null; } catch { /* ignore */ }
  return { events: results.map(toEvent), info };
}

export const events = new Hono<AppEnv>();

/**
 * The calendar: macro releases plus the events of every asset on the list, from yesterday to
 * `days` ahead. Stocks never looked up are fetched on the spot (a couple per request).
 */
events.get("/", async (c) => {
  const days = Math.min(60, Math.max(1, Number(c.req.query("days") ?? 30)));
  const only = c.req.query("symbol") ?? null;
  const list = await universe(c.env, true);
  await refreshMacro(c.env).catch(() => {});
  const { results: inf } = await c.env.DB.prepare("SELECT symbol, updated, data FROM earn_info WHERE symbol != '__macro'").all<{ symbol: string; updated: number; data: string }>();
  const infos = new Map(inf.map((r) => [r.symbol, r]));
  const want = only ? [list.find((x) => x.symbol === only) ?? { symbol: only, type: "stock", name: only }] : list;
  const missing = want.filter(hasCalendar).filter((x) => !infos.has(x.symbol) || (only && Date.now() - infos.get(x.symbol)!.updated > SYMBOL_EVERY));
  for (const x of missing.slice(0, only ? 1 : 2)) {
    const i = await refreshSymbol(c.env, x).catch(() => null);
    if (i) infos.set(x.symbol, { symbol: x.symbol, updated: i.updated, data: JSON.stringify(i) });
  }
  const now = Date.now();
  const { results } = await c.env.DB.prepare("SELECT * FROM events WHERE at > ? AND at < ? ORDER BY at").bind(now - DAY, now + days * DAY).all<Row>();
  const syms = new Set(list.map((x) => x.symbol));
  if (only) syms.add(only);
  const evs = results.filter((r) => r.symbol === null || syms.has(r.symbol)).filter((r) => !only || r.symbol === null || r.symbol === only).map(toEvent);

  // Past earnings reactions (from the daily prices) for the assets asked about.
  const info: Record<string, EarnInfo & { reactions: ReturnType<typeof reactions>; avgMove: number | null }> = {};
  const forInfo = only ? [only] : [...infos.keys()].filter((s) => syms.has(s));
  await Promise.all(forInfo.map(async (s) => {
    const row = infos.get(s);
    if (!row) return;
    let i: EarnInfo; try { i = JSON.parse(row.data); } catch { return; }
    if (!i.history.length) { info[s] = { ...i, reactions: [], avgMove: null }; return; }
    const h = await getHistory(c.env, s, "2Y").catch(() => null);
    const rx = h ? reactions(h.t, h.c, i.history) : [];
    info[s] = { ...i, reactions: rx, avgMove: rx.length ? rx.reduce((a, r) => a + Math.abs(r.move), 0) / rx.length : null };
  }));
  return c.json({
    events: evs, info, missing: Math.max(0, missing.length - (only ? 1 : 2)),
    names: Object.fromEntries(list.map((x) => [x.symbol, { name: x.name, held: x.held, type: x.type }])),
  });
});

