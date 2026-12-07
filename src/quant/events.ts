// Events that move prices: earnings, ex-dividend dates and the big US macro releases (Fed
// decisions, inflation, jobs). Shared by the Worker (calendar, pushes, signal watcher) and the
// app (checklist, plan panel). Pure functions only, so they are easy to test.

export type EventKind = "earnings" | "exdiv" | "fomc" | "cpi" | "jobs" | "macro";

export interface MarketEvent {
  id: string; kind: EventKind;
  symbol: string | null;          // null = macro (affects everything)
  at: number;                     // ms; for date-only events, 13:30 UTC (US open) that day
  title: string; detail: string;
  impact: 1 | 2 | 3;              // 3 = can move the whole market
  session: "pre" | "post" | "day" | null; // earnings: before the open / after the close
  estimate: boolean;              // date not yet confirmed by the company
}

/** Past quarters as reported (quarter end, EPS actual/estimate). */
export interface EarnQuarter { q: number; epsActual: number | null; epsEstimate: number | null; surprise: number | null }
export interface EarnInfo { symbol: string; updated: number; source: string; history: EarnQuarter[] }

/** How price reacted to past reports. */
export interface Reaction { q: number; at: number; move: number; surprise: number | null }

const DAY = 86_400_000;

/** Fed rate decisions (statement at 14:00 New York time), from the Fed's published calendar. */
export const FOMC: string[] = [
  "2026-01-28T19:00:00Z", "2026-03-18T18:00:00Z", "2026-04-29T18:00:00Z", "2026-06-17T18:00:00Z",
  "2026-07-29T18:00:00Z", "2026-09-16T18:00:00Z", "2026-10-28T18:00:00Z", "2026-12-09T19:00:00Z",
];

export function fomcEvents(): MarketEvent[] {
  return FOMC.map((iso) => ({
    id: `fomc:${iso.slice(0, 10)}`, kind: "fomc", symbol: null, at: Date.parse(iso),
    title: "Fed rate decision", detail: "FOMC statement and press conference. Rates, crypto and growth stocks often swing hard.",
    impact: 3, session: null, estimate: false,
  }));
}

/** Classify a macro-calendar headline (US releases). */
export function macroKind(title: string): { kind: EventKind; impact: 1 | 2 | 3; title: string; detail: string } | null {
  const t = title.toLowerCase();
  if (/federal funds rate|fomc statement|fomc press/.test(t)) return { kind: "fomc", impact: 3, title: "Fed rate decision", detail: "FOMC statement and press conference." };
  if (/^core cpi|^cpi /.test(t)) return { kind: "cpi", impact: 3, title: "US inflation (CPI)", detail: "Hotter than expected usually hits stocks and crypto; cooler helps." };
  if (/non-farm|nonfarm/.test(t)) return { kind: "jobs", impact: 3, title: "US jobs report", detail: "Non-farm payrolls and unemployment. Big surprises move rates and stocks." };
  if (/^core pce|^pce/.test(t)) return { kind: "macro", impact: 2, title: "US inflation (PCE)", detail: "The Fed's preferred inflation gauge." };
  if (/^ppi|^core ppi/.test(t)) return { kind: "macro", impact: 2, title: "US producer prices (PPI)", detail: "Early read on inflation pressure." };
  if (/gdp/.test(t)) return { kind: "macro", impact: 2, title: "US GDP", detail: "Economic growth estimate." };
  if (/retail sales/.test(t)) return { kind: "macro", impact: 2, title: "US retail sales", detail: "Consumer spending." };
  if (/ism .*pmi|ism manufacturing|ism services/.test(t)) return { kind: "macro", impact: 2, title: title.replace(/ m\/m$/i, ""), detail: "Business activity survey." };
  if (/fomc meeting minutes/.test(t)) return { kind: "macro", impact: 2, title: "Fed meeting minutes", detail: "Details from the last Fed meeting." };
  if (/fed chair|powell/.test(t)) return { kind: "macro", impact: 2, title: "Fed chair speaks", detail: "Comments can move rate expectations." };
  if (/unemployment claims/.test(t)) return { kind: "macro", impact: 1, title: "US jobless claims", detail: "Weekly labour-market reading." };
  return null;
}

/** One row of the weekly economic-calendar feed ({title, country, date, impact}). */
export function parseMacroFeed(rows: { title?: string; country?: string; date?: string; impact?: string }[]): MarketEvent[] {
  const out: MarketEvent[] = [];
  for (const r of rows ?? []) {
    if (r.country !== "USD" || !r.title || !r.date) continue;
    if (r.impact !== "High" && r.impact !== "Medium") continue;
    const k = macroKind(r.title);
    const at = Date.parse(r.date);
    if (!k || !Number.isFinite(at)) continue;
    const day = new Date(at).toISOString().slice(0, 10);
    out.push({ id: `${k.kind === "macro" ? `macro:${k.title}` : k.kind}:${day}`, kind: k.kind, symbol: null, at, title: k.title, detail: k.detail, impact: k.impact, session: null, estimate: false });
  }
  // Core and headline releases come at the same minute: keep one row per id.
  return [...new Map(out.map((e) => [e.id, e])).values()];
}

/** New York hour of a timestamp (handles daylight saving). */
export function nyHour(ms: number): number {
  const p = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "numeric", hour12: false }).formatToParts(new Date(ms));
  const h = +(p.find((x) => x.type === "hour")?.value ?? 0) % 24, m = +(p.find((x) => x.type === "minute")?.value ?? 0);
  return h + m / 60;
}

/** Before the open / after the close / unknown, from a report timestamp. */
export function sessionOf(ms: number): MarketEvent["session"] {
  const h = nyHour(ms);
  if (h === 0) return null;            // a bare date
  if (h < 9.5) return "pre";
  if (h >= 16) return "post";
  return "day";
}

/**
 * Price reaction to past reports. Companies report a few weeks after the quarter ends, so the
 * biggest one-day move 2–11 weeks after each quarter end is taken as the earnings reaction
 * (for after-close reports that is the next day's gap, which is what a holder feels).
 */
export function reactions(t: number[], c: number[], history: EarnQuarter[]): Reaction[] {
  const out: Reaction[] = [];
  for (const h of history) {
    let best = -1, bm = 0;
    for (let i = 1; i < t.length; i++) {
      if (t[i] < h.q + 14 * DAY || t[i] > h.q + 80 * DAY) continue;
      const mv = c[i] / c[i - 1] - 1;
      if (Math.abs(mv) > Math.abs(bm)) { bm = mv; best = i; }
    }
    if (best > 0) out.push({ q: h.q, at: t[best], move: bm, surprise: h.surprise });
  }
  return out.sort((a, b) => b.at - a.at);
}

export interface EventRisk {
  next: MarketEvent | null;       // next earnings for this asset
  days: number | null;            // calendar days until it
  avgMove: number | null;         // average absolute reaction to past reports
  macro: MarketEvent[];           // big macro releases in the next 3 days
  level: "high" | "watch" | "clear" | "unknown";
  text: string;
}

const sessTxt = (s: MarketEvent["session"]) => (s === "pre" ? "before the open" : s === "post" ? "after the close" : s === "day" ? "during the session" : "time not set");
const dayTxt = (ms: number) => new Date(ms).toLocaleDateString("en-GB", { weekday: "short", day: "numeric", month: "short", timeZone: "UTC" });
const pctTxt = (v: number) => `${(v * 100).toFixed(1)}%`;

/**
 * Event risk for one asset: earnings close by mean the price can gap straight through a stop,
 * so the plan's risk numbers stop being reliable. Macro releases are shown but not scored
 * (there are several every month and they hit everything at once).
 */
export function eventRisk(events: MarketEvent[], symbol: string, opts: { now?: number; hasEarnings?: boolean; avgMove?: number | null } = {}): EventRisk {
  const now = opts.now ?? Date.now();
  const mine = events.filter((e) => e.symbol === symbol && e.kind === "earnings" && e.at > now - 12 * 3_600_000).sort((a, b) => a.at - b.at);
  const macro = events.filter((e) => e.symbol === null && e.impact === 3 && e.at > now && e.at < now + 3 * DAY).sort((a, b) => a.at - b.at);
  const next = mine[0] ?? null;
  const days = next ? Math.max(0, (next.at - now) / DAY) : null;
  const avg = opts.avgMove ?? null;
  const mv = avg !== null ? `; past reports moved it ±${pctTxt(avg)} on average` : "";
  let level: EventRisk["level"], text: string;
  if (!opts.hasEarnings) { level = "unknown"; text = macro.length ? `${macro[0].title} ${dayTxt(macro[0].at)}` : "No scheduled events"; }
  else if (next && days !== null && days <= 7) {
    level = "high";
    text = `Earnings ${days < 1 ? "today" : days < 2 ? "tomorrow" : `in ${Math.round(days)} days`} (${dayTxt(next.at)}, ${sessTxt(next.session)}${next.estimate ? ", estimated" : ""})${mv}. Price can gap past the stop.`;
  } else if (next && days !== null && days <= 21) { level = "watch"; text = `Earnings on ${dayTxt(next.at)} (in ${Math.round(days)} days)${mv}`; }
  else if (next) { level = "clear"; text = `No earnings for ${Math.round(days!)} days (next ${dayTxt(next.at)})`; }
  else { level = "unknown"; text = "Next earnings date not known"; }
  return { next, days, avgMove: avg, macro, level, text };
}
