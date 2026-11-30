import { useEffect, useMemo, useState } from "react";
import { api, type Money, type Quote } from "../api";
import { useApp } from "../context";
import { money, pct, ticker, tone, type Cur } from "../format";
import { AssetSearch } from "../components/AssetSearch";
import { Sparkline } from "../components/Charts";
import { AssetIcon, Empty, ErrorNote, Segmented, Spinner } from "../components/ui";
import { IFilter, IStar } from "../components/Icons";
import { useDesktop } from "../hooks";

type Filter = "all" | "watch" | "crypto" | "stock" | "etf";

/** Show a quote's price in the chosen display currency (falls back to native currency). */
export function displayPrice(q: Pick<Quote, "price" | "currency">, cur: Cur, fx: Record<string, Money> | null) {
  const r = fx?.[q.currency];
  if (q.currency === cur || !r) return money(q.price, q.currency);
  const v = q.price * (cur === "EUR" ? r.eur : r.usd);
  return money(v, cur);
}

export function Markets() {
  const { navigate, currency, dataVersion } = useApp();
  const desktop = useDesktop();
  const [data, setData] = useState<Awaited<ReturnType<typeof api.markets>> | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [filter, setFilter] = useState<Filter>("all");
  const [sortDesc, setSortDesc] = useState<boolean | null>(null);
  const [edit, setEdit] = useState(false);

  const load = () => api.markets().then(setData).catch(setErr);
  useEffect(() => {
    load();
    const id = setInterval(load, 60_000);
    return () => clearInterval(id);
  }, [dataVersion]);

  const rows = useMemo(() => {
    if (!data) return [];
    let r = data.quotes.filter((q) =>
      filter === "all" ? true : filter === "watch" ? data.watchlist.includes(q.symbol) : q.type === filter);
    if (sortDesc !== null) r = [...r].sort((a, b) => (sortDesc ? b.changePct - a.changePct : a.changePct - b.changePct));
    return r;
  }, [data, filter, sortDesc]);

  const open = (s: string) => navigate(`asset/${encodeURIComponent(s)}`);
  const watchQuotes = data ? data.watchlist.map((s) => data.quotes.find((q) => q.symbol === s)).filter(Boolean) as Quote[] : [];

  return (
    <div className="page markets">
      <header className="page-head">
        <h1>Markets</h1>
        <button className="icon-btn" aria-label="Sort by 24h change" onClick={() => setSortDesc((s) => (s === null ? true : s ? false : null))}><IFilter /></button>
      </header>
      <AssetSearch onPick={(r) => open(r.symbol)} placeholder="Search any stock, ETF or crypto" />
      <Segmented className="filters" value={filter} onChange={setFilter} options={[
        { value: "all", label: "All" }, { value: "watch", label: "Watchlist" }, { value: "crypto", label: "Crypto" },
        { value: "stock", label: "Stocks" }, { value: "etf", label: "ETFs" },
      ]} />
      <ErrorNote error={err} />
      {!data ? <div className="center pad"><Spinner /></div> : (
        <>
          {filter === "all" && (
            <section>
              <div className="section-head"><span className="label">WATCHLIST · {watchQuotes.length}</span>
                {watchQuotes.length > 0 && <button className="link small" onClick={() => setEdit(!edit)}>{edit ? "Done" : "Edit"}</button>}</div>
              {watchQuotes.length === 0 ? <p className="muted small pad-x">Tap the star on any asset to add it here.</p> : (
                <div className="watch-strip">
                  {watchQuotes.map((q) => (
                    <div key={q.symbol} className="watch-card" onClick={() => !edit && open(q.symbol)}>
                      <div className="wc-top"><AssetIcon symbol={q.symbol} size={22} /><b>{ticker(q.symbol)}</b>
                        {edit && <button className="x" onClick={(e) => { e.stopPropagation(); api.unwatch(q.symbol).then(load); }} aria-label="Remove">×</button>}</div>
                      <Sparkline data={q.spark} width={120} height={26} tone={tone(q.changePct)} />
                      <div className="wc-bottom"><span>{displayPrice(q, currency, data.fx)}</span><span className={tone(q.changePct)}>{pct(q.changePct)}</span></div>
                    </div>
                  ))}
                </div>
              )}
            </section>
          )}
          <section className="card flush">
            <div className="section-head"><span className="label">{filter === "watch" ? "WATCHLIST" : "ASSETS"} · {rows.length}</span>
              <button className="label link" onClick={() => setSortDesc((s) => (s === null ? true : s ? false : null))}>24H CHANGE {sortDesc === null ? "" : sortDesc ? "↓" : "↑"}</button></div>
            {rows.length === 0 ? <Empty>Nothing here yet.</Empty> : desktop ? (
              <table className="markets-table">
                <thead>
                  <tr><th scope="col">Asset</th><th scope="col">Type</th><th scope="col">Exchange</th><th scope="col" className="w-spark">Today</th><th scope="col">Price</th><th scope="col">24h</th><th scope="col"><span className="sr-only">Watch</span></th></tr>
                </thead>
                <tbody>
                  {rows.map((q) => {
                    const watched = data.watchlist.includes(q.symbol);
                    return (
                      <tr key={q.symbol} className="clickable" onClick={() => open(q.symbol)}>
                        <td>
                          <div className="asset-cell">
                            <AssetIcon symbol={q.symbol} size={32} />
                            <span><b>{q.name}</b><small>{ticker(q.symbol)}{data.held.includes(q.symbol) && <span className="chip sm">held</span>}</small></span>
                          </div>
                        </td>
                        <td className="muted">{q.type === "etf" ? "ETF" : q.type === "crypto" ? "Crypto" : "Stock"}</td>
                        <td className="muted">{q.exchange}</td>
                        <td className="w-spark"><Sparkline data={q.spark} tone={tone(q.changePct)} width={180} height={30} /></td>
                        <td><b>{displayPrice(q, currency, data.fx)}</b></td>
                        <td className={tone(q.changePct)}>{pct(q.changePct)}</td>
                        <td>
                          <button type="button" className={`icon-btn subtle ${watched ? "starred" : ""}`} aria-label={watched ? "Remove from watchlist" : "Add to watchlist"}
                            onClick={(e) => { e.stopPropagation(); (watched ? api.unwatch(q.symbol) : api.watch(q.symbol)).then(load); }}>
                            <IStar size={16} />
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            ) : (
              <ul className="list">
                {rows.map((q) => (
                  <li key={q.symbol} className="row clickable" onClick={() => open(q.symbol)}>
                    <AssetIcon symbol={q.symbol} />
                    <div className="row-main">
                      <b>{q.name}</b>
                      <span className="muted">{ticker(q.symbol)}{data.held.includes(q.symbol) && " · held"}</span>
                    </div>
                    <Sparkline data={q.spark} tone={tone(q.changePct)} />
                    <div className="row-end">
                      <b>{displayPrice(q, currency, data.fx)}</b>
                      <span className={tone(q.changePct)}>{pct(q.changePct)}</span>
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </section>
        </>
      )}
    </div>
  );
}
