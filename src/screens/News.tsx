import { useEffect, useMemo, useState } from "react";
import { api, type NewsEvent, type NewsItem, type Quote } from "../api";
import { useApp } from "../context";
import { ago, pct, ticker, tone } from "../format";
import { Sparkline } from "../components/Charts";
import { AssetIcon, Card, Empty, ErrorNote, Segmented, Spinner } from "../components/ui";
import { IBell, IExternal, IRefresh } from "../components/Icons";
import { useDesktop } from "../hooks";

type View = "mine" | "market";
const EVENT_ICON: Record<NewsEvent["kind"], string> = { move: "⇅", high: "▲", low: "▼", dividend: "DIV", alert: "!" };

function NewsList({ items, held, onTicker }: { items: NewsItem[]; held: Set<string>; onTicker?: (s: string) => void }) {
  if (!items.length) return <Empty>No headlines right now.</Empty>;
  return (
    <ul className="news-list">
      {items.map((n) => (
        <li key={n.id} className="news-item">
          <a href={n.link} target="_blank" rel="noopener noreferrer" className="news-link">
            {n.thumb
              ? <img src={n.thumb} alt="" loading="lazy" referrerPolicy="no-referrer" className="news-thumb" />
              : <span className="news-thumb placeholder" aria-hidden="true">{n.publisher.slice(0, 1)}</span>}
            <span className="news-body">
              <b>{n.title}</b>
              <span className="news-meta">{n.publisher}{n.time ? ` · ${ago(n.time)}` : ""} <IExternal size={11} /></span>
            </span>
          </a>
          {n.tickers.length > 0 && (
            <div className="news-tickers">
              {n.tickers.slice(0, 5).map((t) => (
                <button key={t} type="button" className={`chip sm ${held.has(t) ? "held" : ""}`} onClick={() => onTicker?.(t)}>{ticker(t)}</button>
              ))}
            </div>
          )}
        </li>
      ))}
    </ul>
  );
}

function Snapshot({ quotes }: { quotes: Quote[] }) {
  const { navigate } = useApp();
  const fmt = (q: Quote) => (q.symbol === "^TNX" ? `${q.price.toFixed(2)}%`
    : q.symbol.endsWith("=X") ? q.price.toFixed(4)
    : q.price.toLocaleString("en-US", { maximumFractionDigits: q.price > 1000 ? 0 : 2 }));
  return (
    <div className="snapshot">
      {quotes.map((q) => (
        <button key={q.symbol} type="button" className="snap-card" onClick={() => navigate(`asset/${encodeURIComponent(q.symbol)}`)}>
          <span className="snap-name">{q.name.replace(" Composite", "")}</span>
          <b>{fmt(q)}</b>
          <span className={tone(q.changePct)}>{pct(q.changePct)}</span>
          <Sparkline data={q.spark} width={120} height={26} tone={tone(q.changePct)} />
        </button>
      ))}
    </div>
  );
}

export function News() {
  const { navigate, dataVersion } = useApp();
  const desktop = useDesktop();
  const [view, setView] = useState<View>("mine");
  const [mine, setMine] = useState<Awaited<ReturnType<typeof api.newsHoldings>> | null>(null);
  const [market, setMarket] = useState<Awaited<ReturnType<typeof api.newsMarket>> | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [filter, setFilter] = useState<string>("all");
  const [loading, setLoading] = useState(false);
  const [allEvents, setAllEvents] = useState(false);

  const load = () => {
    setLoading(true); setErr(null);
    Promise.all([api.newsHoldings().then(setMine), api.newsMarket().then(setMarket)])
      .catch(setErr).finally(() => setLoading(false));
  };
  useEffect(() => { load(); const id = setInterval(load, 10 * 60_000); return () => clearInterval(id); }, [dataVersion]);

  const held = useMemo(() => new Set((mine?.symbols ?? []).filter((s) => s.held).map((s) => s.symbol)), [mine]);
  const mineItems = useMemo(() => (mine?.items ?? []).filter((n) => filter === "all" || n.tickers.includes(filter)), [mine, filter]);
  const pickTicker = (t: string) => {
    if (mine?.symbols.some((s) => s.symbol === t)) { setView("mine"); setFilter(t); window.scrollTo({ top: 0 }); }
    else navigate(`asset/${encodeURIComponent(t)}`);
  };

  const events = mine && (
    <Card title={<><IBell size={13} /> EVENTS · YOUR HOLDINGS</>} className="events-card">
      {mine.events.length === 0 ? <p className="muted small">Quiet day: no big moves, records or dividends for your holdings.</p> : (
        <ul className="events">
          {(desktop || allEvents ? mine.events : mine.events.slice(0, 4)).map((e, i) => (
            <li key={i}>
              <button type="button" className="event" onClick={() => navigate(`asset/${encodeURIComponent(e.symbol)}`)}>
                <span className={`ev-icon ev-${e.kind} ${e.kind === "move" ? tone(e.value ?? 0) : ""}`} aria-hidden="true">{EVENT_ICON[e.kind]}</span>
                <span className="ev-body"><b>{ticker(e.symbol)} · {e.title}</b><small>{e.detail}</small></span>
              </button>
            </li>
          ))}
          {!desktop && !allEvents && mine.events.length > 4 && (
            <li><button type="button" className="link small more-events" onClick={() => setAllEvents(true)}>Show {mine.events.length - 4} more</button></li>
          )}
        </ul>
      )}
    </Card>
  );

  return (
    <div className="page news">
      <header className="page-head">
        <h1>News</h1>
        <div className="head-actions">
          <Segmented value={view} onChange={setView} options={[{ value: "mine", label: "My holdings" }, { value: "market", label: "Markets" }]} />
          <button type="button" className="icon-btn" aria-label="Refresh" onClick={load} disabled={loading}>{loading ? <Spinner /> : <IRefresh size={17} />}</button>
        </div>
      </header>
      <ErrorNote error={err} />

      {view === "mine" ? (
        !mine ? <div className="center"><Spinner /></div> : mine.symbols.length === 0 ? (
          <Card><Empty>Add a holding or star an asset to get news about it here.</Empty></Card>
        ) : (
          <div className="news-grid">
            <div className="news-main">
              <div className="ticker-filter" role="group" aria-label="Filter by asset">
                <button type="button" className={`chip-toggle ${filter === "all" ? "" : "off"}`} aria-pressed={filter === "all"} onClick={() => setFilter("all")}>All</button>
                {mine.symbols.map((s) => (
                  <button key={s.symbol} type="button" className={`chip-toggle ${filter === s.symbol ? "" : "off"}`} aria-pressed={filter === s.symbol} onClick={() => setFilter(s.symbol)}>
                    <AssetIcon symbol={s.symbol} size={18} /> {ticker(s.symbol)}{!s.held && <small className="muted">★</small>}
                  </button>
                ))}
              </div>
              {!desktop && events}
              <Card title={filter === "all" ? `HEADLINES · ${mineItems.length}` : `${ticker(filter)} · ${mineItems.length} HEADLINES`}>
                <NewsList items={mineItems} held={held} onTicker={pickTicker} />
              </Card>
            </div>
            {desktop && <aside className="side-col">{events}{market && <Card title="MARKETS NOW"><Snapshot quotes={market.snapshot} /></Card>}</aside>}
          </div>
        )
      ) : (
        !market ? <div className="center"><Spinner /></div> : (
          <>
            <Snapshot quotes={market.snapshot} />
            <Card title="MARKET NEWS · stocks, economy, crypto">
              <NewsList items={market.items} held={held} onTicker={pickTicker} />
            </Card>
          </>
        )
      )}
      <p className="hint">Headlines from Yahoo Finance and its partners; links open the original article. Dividend dates are estimated from past payments.</p>
    </div>
  );
}
