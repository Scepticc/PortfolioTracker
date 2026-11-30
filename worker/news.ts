// News & events: headlines for your holdings and watchlist, general market news,
// a market snapshot, and computed events (big moves, 52-week extremes, dividends, fired alerts).
// Source: Yahoo Finance's public search + chart endpoints (no API key), cached in KV.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { MOCK, UA, YF, cached, getHistory, getQuotes, isMock, normCurrency, yfChart } from "./prices";
import { loadAll, position } from "./portfolio";

export interface NewsItem {
  id: string;
  title: string;
  publisher: string;
  link: string;
  time: number;
  thumb: string | null;
  tickers: string[];
}

const SNAPSHOT = ["^GSPC", "^IXIC", "^AEX", "^STOXX50E", "BTC-USD", "EURUSD=X", "GC=F", "^TNX"];
const GENERAL_QUERIES = ["stock market", "economy interest rates", "crypto market", "European stocks"];
const DAY = 86_400_000;

const safeLink = (u: unknown) => (typeof u === "string" && /^https:\/\//i.test(u) ? u : null);

function mockNews(q: string, n = 6): NewsItem[] {
  const now = Date.now();
  const sym = q.toUpperCase();
  const name = MOCK[q]?.name ?? q;
  const heads = [
    `${name} shares move as investors weigh latest outlook`,
    `Analysts revise targets on ${name} after strong quarter`,
    `What the latest rate decision means for ${name}`,
    `${name}: three things to watch this week`,
    `Is ${name} still a buy after this year's run?`,
    `${name} volume spikes amid sector rotation`,
  ];
  return heads.slice(0, n).map((title, i) => ({
    id: `${q}-${i}`, title, publisher: ["Reuters", "Bloomberg", "Yahoo Finance", "CoinDesk", "MarketWatch", "Barron's"][i % 6],
    link: `https://finance.yahoo.com/quote/${encodeURIComponent(q)}`, time: now - (i * 5 + (q.length % 4)) * 3_600_000,
    thumb: null, tickers: MOCK[q] ? [sym] : [],
  }));
}

/** Headlines for one query (a ticker or a topic), cached for 15 minutes. */
async function searchNews(env: Env, q: string, count = 8): Promise<NewsItem[]> {
  if (isMock(env)) return mockNews(q, Math.min(count, 6));
  return cached(env, `news:${q.toLowerCase()}:${count}`, 900, async () => {
    const res = await fetch(`${YF}/v1/finance/search?q=${encodeURIComponent(q)}&quotesCount=0&newsCount=${count}&listsCount=0`, {
      headers: { "User-Agent": UA, Accept: "application/json" },
    });
    if (!res.ok) return [];
    const body = (await res.json()) as any;
    return (body.news ?? []).map((n: any) => {
      const link = safeLink(n.link);
      if (!link || !n.title) return null;
      const res2 = n.thumbnail?.resolutions ?? [];
      const thumb = safeLink((res2.find((r: any) => r.tag === "140x140") ?? res2[res2.length - 1])?.url);
      return {
        id: String(n.uuid ?? link), title: String(n.title).slice(0, 300), publisher: String(n.publisher ?? "").slice(0, 60),
        link, time: (n.providerPublishTime ?? 0) * 1000, thumb, tickers: (n.relatedTickers ?? []).slice(0, 8).map(String),
      } satisfies NewsItem;
    }).filter(Boolean);
  });
}

function mergeNews(lists: NewsItem[][], cap: number) {
  const seen = new Set<string>();
  const out: NewsItem[] = [];
  for (const n of lists.flat().sort((a, b) => b.time - a.time)) {
    const key = n.title.toLowerCase().replace(/\W+/g, " ").trim();
    if (seen.has(n.id) || seen.has(key)) continue;
    seen.add(n.id); seen.add(key);
    out.push(n);
    if (out.length >= cap) break;
  }
  return out;
}

/** Past dividends (last 2 years) and an estimate of the next one. */
async function dividends(env: Env, symbol: string) {
  if (isMock(env)) {
    const m = MOCK[symbol];
    if (!m || m.type === "crypto") return null;
    const now = Date.now();
    return { last: { date: now - 40 * DAY, amount: +(m.base * 0.004).toFixed(2) }, next: now + 50 * DAY, perYear: 4, currency: m.currency };
  }
  return cached(env, `div:${symbol}`, 12 * 3600, async () => {
    try {
      const r = await yfChart(symbol, "range=2y&interval=1mo&events=div");
      const { currency, factor } = normCurrency(r.meta.currency);
      const divs = Object.values(r.events?.dividends ?? {}).map((d: any) => ({ date: d.date * 1000, amount: d.amount * factor }))
        .sort((a, b) => a.date - b.date);
      if (!divs.length) return null;
      const gaps = divs.slice(1).map((d, i) => d.date - divs[i].date).sort((a, b) => a - b);
      const gap = gaps.length ? gaps[Math.floor(gaps.length / 2)] : 365 * DAY;
      const last = divs[divs.length - 1];
      let next = last.date + gap;
      while (next < Date.now() - 7 * DAY) next += gap;
      return { last, next, perYear: Math.max(1, Math.round((365 * DAY) / gap)), currency };
    } catch {
      return null;
    }
  });
}

export const news = new Hono<AppEnv>();

news.get("/holdings", async (c) => {
  const { assets, bySym } = await loadAll(c.env);
  const { results: watch } = await c.env.DB.prepare("SELECT symbol FROM watchlist").all<{ symbol: string }>();
  const held = [...bySym.entries()].filter(([, txs]) => position(txs).qty > 0).map(([s]) => s);
  const symbols = [...new Set([...held, ...watch.map((w) => w.symbol)])].slice(0, 25);

  const [lists, quotes, hists, divs, alerts] = await Promise.all([
    Promise.all(symbols.map((s) => searchNews(c.env, s, 8).catch(() => []))),
    getQuotes(c.env, symbols),
    Promise.all(held.map((s) => getHistory(c.env, s, "1Y").catch(() => null))),
    Promise.all(held.map((s) => (assets.get(s)?.type === "crypto" ? null : dividends(c.env, s)))),
    c.env.DB.prepare("SELECT symbol, condition, threshold, triggered_at FROM alerts WHERE triggered_at > ? ORDER BY triggered_at DESC LIMIT 10")
      .bind(Date.now() - 7 * DAY).all<{ symbol: string; condition: string; threshold: number; triggered_at: number }>(),
  ]);

  // Tag each article with the holdings it came from, so the client can filter.
  const tagged = lists.map((list, i) => list.map((n) => ({ ...n, tickers: [...new Set([symbols[i], ...n.tickers])] })));
  const items = mergeNews(tagged, 80);

  type Ev = { kind: "move" | "high" | "low" | "dividend" | "alert"; symbol: string; title: string; detail: string; value?: number; time: number };
  const events: Ev[] = [];
  const now = Date.now();
  for (const s of held) {
    const q = quotes[s];
    if (q && Math.abs(q.changePct) >= 3) {
      events.push({ kind: "move", symbol: s, title: `${q.changePct > 0 ? "Up" : "Down"} ${Math.abs(q.changePct).toFixed(1)}% today`, detail: q.name, value: q.changePct, time: now });
    }
  }
  held.forEach((s, i) => {
    const h = hists[i], q = quotes[s];
    if (!h || !q || h.c.length < 20) return;
    const hi = Math.max(...h.c), lo = Math.min(...h.c);
    if (q.price >= hi * 0.98) events.push({ kind: "high", symbol: s, title: "Near its 1-year high", detail: `${q.name} · high ${hi.toFixed(2)} ${q.currency}`, time: now });
    else if (q.price <= lo * 1.02) events.push({ kind: "low", symbol: s, title: "Near its 1-year low", detail: `${q.name} · low ${lo.toFixed(2)} ${q.currency}`, time: now });
  });
  held.forEach((s, i) => {
    const d = divs[i];
    if (!d) return;
    const name = assets.get(s)?.name ?? s;
    if (now - d.last.date < 30 * DAY) events.push({ kind: "dividend", symbol: s, title: `Paid ${d.last.amount.toFixed(4).replace(/0+$/, "").replace(/\.$/, "")} ${d.currency} per share`, detail: `${name} · ${new Date(d.last.date).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`, time: d.last.date });
    if (d.next > now && d.next - now < 120 * DAY) events.push({ kind: "dividend", symbol: s, title: `Next dividend ≈ ${new Date(d.next).toLocaleDateString("en-GB", { day: "numeric", month: "short" })}`, detail: `${name} · estimated, ${d.perYear}× a year`, time: d.next });
  });
  for (const a of alerts.results) {
    events.push({ kind: "alert", symbol: a.symbol, title: `Alert fired: ${a.condition.replace("_", " ")} ${a.threshold}`, detail: assets.get(a.symbol)?.name ?? a.symbol, time: a.triggered_at });
  }
  const order = { alert: 0, move: 1, high: 2, low: 2, dividend: 3 };
  events.sort((a, b) => order[a.kind] - order[b.kind] || Math.abs(b.value ?? 0) - Math.abs(a.value ?? 0));

  return c.json({
    symbols: symbols.map((s) => ({ symbol: s, name: assets.get(s)?.name ?? quotes[s]?.name ?? s, held: held.includes(s) })),
    events, items,
  });
});

news.get("/market", async (c) => {
  const [lists, quotes] = await Promise.all([
    Promise.all(GENERAL_QUERIES.map((q) => searchNews(c.env, q, 10).catch(() => []))),
    getQuotes(c.env, SNAPSHOT),
  ]);
  return c.json({
    snapshot: SNAPSHOT.map((s) => quotes[s]).filter(Boolean),
    items: mergeNews(lists, 60),
  });
});
