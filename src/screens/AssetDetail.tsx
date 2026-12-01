import { useEffect, useState } from "react";
import { api, type AssetDetail as D, type FetchRange, type Range, type Series } from "../api";
import { useApp, useMoney } from "../context";
import { dateShort, dateTime, money, pct, pick, qty, ticker, timeHM, tone } from "../format";
import { TradingChart } from "../components/TradingChart";
import { AssetIcon, Badge, Card, ErrorNote, Segmented, Spinner } from "../components/ui";
import { IBack, IBell, IChart, IDown, IEdit, IFlow, IStar, ITransfer, ITrash, IUp } from "../components/Icons";
import { AlertSheet } from "./Agents";
import { fit, useDesktop, useViewportHeight } from "../hooks";

const RANGES: Range[] = ["1D", "1W", "1M", "3M", "1Y", "ALL"];
// Fetch extra history behind the visible window so SMA 50 / RSI / MACD are complete from the first candle.
const WARMUP: Record<Range, FetchRange> = { "1D": "1D", "1W": "1W", "1M": "1Y", "3M": "1Y", "1Y": "2Y", ALL: "ALL" };
const VISIBLE_DAYS: Partial<Record<Range, number>> = { "1M": 31, "3M": 92, "1Y": 366 };
const TX_LABEL = { buy: "Buy", sell: "Sell", transfer_in: "Transfer in", transfer_out: "Transfer out" };

export function AssetDetail({ symbol }: { symbol: string }) {
  const { openTx, navigate, dataVersion, bump, currency, hidden } = useApp();
  const { fmt, eurNote } = useMoney();
  const desktop = useDesktop();
  const vh = useViewportHeight();
  const [d, setD] = useState<D | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [range, setRange] = useState<Range>("1M");
  const [hist, setHist] = useState<Series | null>(null);
  const [alertOpen, setAlertOpen] = useState(false);

  useEffect(() => { api.asset(symbol).then(setD).catch(setErr); }, [symbol, dataVersion]);
  useEffect(() => {
    setHist(null);
    api.assetHistory(symbol, WARMUP[range]).then(setHist).catch(() => setHist({ t: [], c: [], currency: "" }));
  }, [symbol, range]);

  if (err && !d) return <div className="page"><button className="back" onClick={() => history.back()}><IBack /> Back</button><ErrorNote error={err} /></div>;
  if (!d) return <div className="page center"><Spinner /></div>;
  const q = d.quote;
  const p = d.position;
  const conv = currency === "EUR" ? d.rate.eur : d.rate.usd;
  const avg = p.qty > 0 ? pick(p.cost, currency) / p.qty : NaN;
  const pnlPct = pick(p.cost, currency) > 0 ? (pick(p.pnl, currency) / pick(p.cost, currency)) * 100 : 0;

  const toggleWatch = async () => {
    await (d.watched ? api.unwatch(symbol) : api.watch(symbol));
    setD({ ...d, watched: !d.watched });
  };
  const del = async (id: number) => {
    if (!confirm("Delete this transaction?")) return;
    try { await api.deleteTx(id); bump(); } catch (e) { setErr(e); }
  };

  return (
    <div className="page asset">
      <header className="page-head">
        <button className="back" onClick={() => (history.length > 1 ? history.back() : navigate("markets"))}><IBack /> Back</button>
        <div className="head-actions">
          {q.type === "crypto" && <button className="icon-btn" title="Order flow" onClick={() => navigate(`flow/${encodeURIComponent(symbol)}`)}><IFlow /></button>}
          <button className="icon-btn" title="Price alert" onClick={() => setAlertOpen(true)}><IBell /></button>
          <button className={`icon-btn ${d.watched ? "starred" : ""}`} title="Watchlist" onClick={toggleWatch}><IStar /></button>
        </div>
      </header>

      <div className="asset-title">
        <AssetIcon symbol={symbol} size={44} />
        <div><h1>{q.name}</h1><span className="muted">{ticker(symbol)} · {q.exchange} · {q.type.toUpperCase()}</span></div>
      </div>

      <div className="pf-grid">
        <div className="pf-main">
          <div className="hero">
            <div className="hero-value sm">{money(q.price * (q.currency === currency ? 1 : conv), q.currency === currency ? q.currency : currency)}</div>
            <div className="hero-side"><Badge tone={tone(q.changePct)}>{pct(q.changePct)}</Badge><span className="small muted">{q.type === "crypto" ? "24h" : "today"}</span></div>
          </div>
          {q.currency !== currency && <div className="sub-currency">{money(q.price, q.currency)} native{currency === "USD" && q.currency !== "EUR" ? ` · ≈ ${money(q.price * d.rate.eur, "EUR")}` : ""}</div>}
          {q.currency === "USD" && currency === "USD" && <div className="sub-currency">≈ {money(q.price * d.rate.eur, "EUR")}</div>}

          <Card className="chart-card" title={<>PRICE · {range} · {q.currency}</>} action={<Segmented size="sm" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: r }))} />}>
            {!hist ? <div className="chart-empty"><Spinner /></div> : (
              <TradingChart
                key={range}
                height={desktop ? fit(vh - 560, 280, 560) : 240}
                onAlert={async (price) => {
                  await api.addAlert({ symbol, condition: price >= q.price ? "above" : "below", threshold: price });
                  setD(await api.asset(symbol));
                }}
                s={hist}
                from={VISIBLE_DAYS[range] ? Date.now() - VISIBLE_DAYS[range]! * 86_400_000 : undefined}
                xFmt={range === "1D" ? timeHM : range === "ALL" ? (t) => new Date(t).toLocaleDateString("en-US", { month: "short", year: "2-digit" }) : dateShort}
                guides={d.alerts
                  .filter((a) => a.status !== "paused" && (a.condition === "above" || a.condition === "below"))
                  .map((a) => ({ v: a.threshold, label: `alert ${money(a.threshold, q.currency)}` }))}
              />
            )}
          </Card>

          <div className="actions-row">
            <button className="action primary" onClick={() => openTx({ symbol, type: "buy" })}><IDown size={16} /> Buy</button>
            <button className="action" disabled={p.qty <= 0} onClick={() => openTx({ symbol, type: "sell" })}><IUp size={16} /> Sell</button>
            <button className="action" onClick={() => openTx({ symbol, type: "transfer_in" })}><ITransfer size={16} /> Transfer</button>
            <button className="action" onClick={() => navigate(`quant/analysis/${encodeURIComponent(symbol)}`)}><IChart size={16} /> Analysis</button>
          </div>
        </div>

        <div className="side-col">
          <Card title="YOUR POSITION">
            {p.qty <= 0 && d.transactions.length === 0 ? <p className="muted small">You don't hold this asset.</p> : (
              <dl className="stats">
                <div><dt>Quantity</dt><dd>{hidden ? "••" : qty(p.qty)}</dd></div>
                <div><dt>Value</dt><dd>{fmt(p.value, { decimals: 2 })}{eurNote(p.value) && <small>{eurNote(p.value)}</small>}</dd></div>
                <div><dt>Avg. cost</dt><dd>{hidden ? "••" : money(avg, currency)}</dd></div>
                <div><dt>Unrealized</dt><dd className={tone(pick(p.pnl, currency))}>{fmt(p.pnl, { sign: true, decimals: 2 })} <small>{pct(pnlPct)}</small></dd></div>
                <div><dt>Realized</dt><dd className={tone(pick(p.realized, currency))}>{fmt(p.realized, { sign: true, decimals: 2 })}</dd></div>
                <div><dt>Total invested</dt><dd>{fmt(p.invested, { decimals: 2 })}</dd></div>
              </dl>
            )}
          </Card>

          {d.alerts.length > 0 && (
            <Card title="ALERTS">
              <ul className="list">{d.alerts.map((a) => (
                <li key={a.id} className="row"><IBell size={16} /><div className="row-main"><b>{a.condition.replace("_", " ")} {a.threshold}{a.condition.startsWith("change") ? "%" : ""}</b><span className="muted">{a.status}</span></div></li>
              ))}</ul>
            </Card>
          )}

          <Card title={`TRANSACTIONS · ${d.transactions.length}`}>
            {d.transactions.length === 0 ? <p className="muted small">None yet.</p> : (
              <ul className="list">
                {d.transactions.map((t) => (
                  <li key={t.id} className="row clickable" onClick={() => openTx({ edit: { ...t, name: q.name } })}>
                    <span className={`tx-pill tx-${t.type}`}>{TX_LABEL[t.type]}</span>
                    <div className="row-main">
                      <b>{hidden ? "••" : qty(t.quantity)} @ {money(t.price, t.currency)}</b>
                      <span className="muted">{dateTime(t.date)}{t.broker ? ` · ${t.broker}` : ""}{t.fee ? ` · fee ${money(t.fee, t.currency, { decimals: 2 })}` : ""}{t.note ? ` · ${t.note}` : ""}</span>
                    </div>
                    <button className="icon-btn subtle" aria-label="Edit" onClick={(e) => { e.stopPropagation(); openTx({ edit: { ...t, name: q.name } }); }}><IEdit size={15} /></button>
                    <button className="icon-btn subtle" aria-label="Delete" onClick={(e) => { e.stopPropagation(); del(t.id); }}><ITrash size={16} /></button>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
      <AlertSheet open={alertOpen} onClose={() => { setAlertOpen(false); api.asset(symbol).then(setD); }} symbol={symbol} price={q.price} />
    </div>
  );
}
