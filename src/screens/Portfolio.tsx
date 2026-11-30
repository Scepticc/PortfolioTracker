import { useEffect, useState } from "react";
import { api, type Alert, type Holding, type HistoryPoint, type Portfolio as P, type Range } from "../api";
import { useApp, useMoney } from "../context";
import { dateShort, money, pct, pick, qty, ticker, timeHM, tone } from "../format";
import { EquityChart, Sparkline } from "../components/Charts";
import { AssetIcon, Card, Empty, ErrorNote, Segmented, Spinner } from "../components/ui";
import { AssetSearch } from "../components/AssetSearch";
import { IDown, IEye, IEyeOff, IPlus, ITransfer, IUp } from "../components/Icons";
import { fit, useAlerts, useDesktop, useViewportHeight, useWatchlist } from "../hooks";
import { displayPrice } from "./Markets";
import { ViewSwitch } from "./Analytics";

const RANGES: Range[] = ["1D", "1W", "1M", "3M", "1Y", "ALL"];
const TYPE_LABEL = { crypto: "Crypto", stock: "Stocks", etf: "ETFs" } as const;
const TYPE_SHADE = { crypto: "#f5f5f7", stock: "#8e8e93", etf: "#48484d" } as const;

export function usePortfolio() {
  const { dataVersion } = useApp();
  const [data, setData] = useState<P | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    let live = true;
    const load = () => api.portfolio().then((d) => live && (setData(d), setErr(null))).catch((e) => live && setErr(e));
    load();
    const id = setInterval(load, 60_000);
    return () => { live = false; clearInterval(id); };
  }, [dataVersion]);
  return { data, err };
}

/** How close an alert is to firing, for the meter bars. */
export function alertProgress(a: Alert) {
  const q = a.quote;
  if (!q) return null;
  if (a.condition === "above" || a.condition === "below") {
    const dist = ((q.price - a.threshold) / a.threshold) * 100;
    return { now: `${money(q.price, q.currency)} now`, detail: `${Math.abs(dist).toFixed(1)}% away`, fill: Math.max(0.04, 1 - Math.min(1, Math.abs(dist) / 20)) };
  }
  const want = a.condition === "change_up" ? a.threshold : -a.threshold;
  return { now: `${pct(q.changePct)} today`, detail: `target ${pct(want)}`, fill: Math.max(0.04, Math.min(1, q.changePct / want)) };
}

export function Portfolio() {
  const { hidden, toggleHidden, openTx, navigate, currency, setCurrency, dataVersion } = useApp();
  const { fmt } = useMoney();
  const desktop = useDesktop();
  const vh = useViewportHeight();
  const { data, err } = usePortfolio();
  const [range, setRange] = useState<Range>("1M");
  const [hist, setHist] = useState<HistoryPoint[] | null>(null);

  useEffect(() => {
    setHist(null);
    api.history(range).then(setHist).catch(() => setHist([]));
  }, [range, dataVersion]);

  if (err && !data) return <div className="page"><ErrorNote error={err} /></div>;
  if (!data) return <div className="page center"><Spinner /></div>;

  const t = data.totals;
  const total = pick(t.value, currency);
  const [whole, cents] = money(total, currency, { decimals: 2 }).split(".");
  const costNow = pick(t.cost, currency);
  const unrealPct = costNow > 0 ? (pick(t.unrealized, currency) / costNow) * 100 : 0;
  const kpiDec = desktop ? 2 : 0;
  const kpis = [
    { label: "Today", value: fmt(t.day, { sign: true, decimals: kpiDec }), sub: pct(pick(t.dayPct, currency)), tone: tone(pick(t.day, currency)) },
    { label: desktop ? "Unrealized P/L" : "Unrealized", value: fmt(t.unrealized, { sign: true, decimals: kpiDec }), sub: desktop ? `${pct(unrealPct)} on cost` : pct(unrealPct), tone: tone(pick(t.unrealized, currency)) },
    { label: desktop ? "Realized P/L" : "Realized", value: fmt(t.realized, { sign: true, decimals: kpiDec }), sub: "all time", tone: "neutral" },
  ];

  const chartPts = (hist ?? []).map((p) => ({ t: p.t, v: pick(p, currency) }));
  const rangeChange = chartPts.length > 1 ? chartPts[chartPts.length - 1].v - chartPts[0].v : 0;
  const rangeSeg = (cls: string) => (
    <Segmented size="sm" className={cls} value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: r }))} />
  );
  const updated = new Date(data.updatedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });

  return (
    <div className="page portfolio">
      <header className="page-head">
        <div className="head-title">
          <h1 className="title-sm">Portfolio</h1>
          {desktop && <span className="muted small">Prices updated {updated}</span>}
        </div>
        <div className="head-actions">
          {desktop && <ViewSwitch value="overview" />}
          {desktop && <div className="head-search"><AssetSearch onPick={(r) => navigate(`asset/${encodeURIComponent(r.symbol)}`)} /></div>}
          <Segmented className="cur-seg" value={currency} onChange={setCurrency}
            options={[{ value: "EUR", label: desktop ? "€ EUR" : "€" }, { value: "USD", label: desktop ? "$ USD" : "$" }]} />
          <button className="icon-btn" onClick={toggleHidden} aria-label={hidden ? "Show balances" : "Hide balances"}>{hidden ? <IEyeOff /> : <IEye />}</button>
          {desktop
            ? <button className="primary" onClick={() => openTx()}><IPlus size={16} /> Add transaction</button>
            : <button className="icon-btn solid" onClick={() => openTx()} aria-label="Add transaction"><IPlus /></button>}
        </div>
      </header>

      {!desktop && <ViewSwitch value="overview" />}

      <section className="summary" aria-label="Summary">
        <div className="sum-total">
          {desktop && <span className="label">Total value</span>}
          <div className="hero-value">{hidden ? <span>••••••</span> : <>{whole}<span className="cents">.{cents}</span></>}</div>
          {currency === "USD"
            ? <span className="sub-currency">≈ {money(t.value.eur, "EUR", { decimals: 2, hidden })}{desktop && ` · 1 EUR = ${data.eurUsd.toFixed(4)} USD`}</span>
            : desktop && <span className="sub-currency">{data.holdings.length} assets</span>}
        </div>
        {kpis.map((k) => (
          <div key={k.label} className={`kpi kpi-${k.tone}`}>
            <span className="label">{k.label}</span>
            <b>{k.value}</b>
            <span>{k.sub}</span>
          </div>
        ))}
      </section>

      <div className="pf-grid">
        <div className="pf-main">
          <Card
            className="chart-card"
            title={<>EQUITY · {range} <span className={tone(rangeChange)}>{hidden ? "" : `${rangeChange >= 0 ? "▲" : "▼"} ${money(Math.abs(rangeChange), currency, { decimals: 2 })}`}</span></>}
            action={desktop ? rangeSeg("") : undefined}
          >
            {hist === null ? <div className="chart-empty"><Spinner /></div> : (
              <EquityChart
                points={chartPts}
                height={desktop ? fit(vh - 560, 240, 560) : 150}
                hidden={hidden}
                format={(v) => money(v, currency, { decimals: 2 })}
                labelFormat={range === "1D" ? timeHM : dateShort}
              />
            )}
            {!desktop && rangeSeg("range-full")}
          </Card>

          {!desktop && (
            <div className="actions-row">
              <button className="action primary" onClick={() => openTx({ type: "buy" })}><IDown size={16} /> Buy</button>
              <button className="action" onClick={() => openTx({ type: "sell" })}><IUp size={16} /> Sell</button>
              <button className="action" onClick={() => openTx({ type: "transfer_in" })}><ITransfer size={16} /> Transfer</button>
            </div>
          )}

          {data.holdings.length === 0 ? (
            <Card title="HOLDINGS">
              <Empty>
                <p>No holdings yet.</p>
                <button className="primary" onClick={() => openTx({ type: "buy" })}>Add your first buy</button>
              </Empty>
            </Card>
          ) : desktop ? <HoldingsTable holdings={data.holdings} total={t.value.usd} /> : <HoldingsList holdings={data.holdings} total={t.value.usd} />}
        </div>

        <aside className="side-col">
          {data.holdings.length > 0 && <Allocation holdings={data.holdings} total={t.value.usd} />}
          {desktop && <AgentsCard />}
          {desktop && <WatchCard />}
        </aside>
      </div>
    </div>
  );
}

function HoldingsList({ holdings, total }: { holdings: Holding[]; total: number }) {
  const { navigate, hidden } = useApp();
  const { fmt, eurNote } = useMoney();
  return (
    <section aria-label="Holdings">
      <div className="section-head"><span className="label">HOLDINGS · {holdings.length}</span></div>
      <ul className="list">
        {holdings.map((h) => (
          <li key={h.symbol} className="row clickable" onClick={() => navigate(`asset/${encodeURIComponent(h.symbol)}`)}>
            <AssetIcon symbol={h.symbol} size={36} />
            <div className="row-main">
              <b>{h.name}</b>
              <span className="muted">{hidden ? "••" : qty(h.quantity)} {h.type === "crypto" ? ticker(h.symbol) : "shares"} · {((h.value.usd / (total || 1)) * 100).toFixed(1)}%</span>
            </div>
            <Sparkline data={h.spark} tone={tone(h.changePct)} width={48} />
            <div className="row-end">
              <b>{fmt(h.value, { decimals: 2 })}</b>
              <span className={tone(h.changePct)}>{pct(h.changePct)}</span>
              {eurNote(h.value) && <span className="tiny muted">{eurNote(h.value)}</span>}
            </div>
          </li>
        ))}
      </ul>
    </section>
  );
}

function HoldingsTable({ holdings, total }: { holdings: Holding[]; total: number }) {
  const { navigate, currency, hidden } = useApp();
  const { fmt, eurNote } = useMoney();
  return (
    <section className="card table-card" aria-label="Holdings">
      <table className="holdings-table">
        <thead>
          <tr><th scope="col">Asset</th><th scope="col">Price</th><th scope="col">24h</th><th scope="col">Value</th><th scope="col">P/L</th><th scope="col" className="w-weight">Weight</th></tr>
        </thead>
        <tbody>
          {holdings.map((h) => {
            const cost = pick(h.cost, currency);
            const pnlPct = cost > 0 ? (pick(h.pnl, currency) / cost) * 100 : 0;
            const w = (h.value.usd / (total || 1)) * 100;
            return (
              <tr key={h.symbol} className="clickable" onClick={() => navigate(`asset/${encodeURIComponent(h.symbol)}`)}>
                <td>
                  <div className="asset-cell">
                    <AssetIcon symbol={h.symbol} size={30} />
                    <span><b>{h.name}</b><small>{ticker(h.symbol)} · {hidden ? "••" : qty(h.quantity)}</small></span>
                  </div>
                </td>
                <td>{money(pick(h.value, currency) / h.quantity, currency)}</td>
                <td className={tone(h.changePct)}>{pct(h.changePct)}</td>
                <td><span className="stack-r"><b>{fmt(h.value, { decimals: 2 })}</b>{eurNote(h.value) && <small>{eurNote(h.value)}</small>}</span></td>
                <td className={tone(pick(h.pnl, currency))}><span className="stack-r"><span>{fmt(h.pnl, { sign: true, decimals: 2 })}</span><small>{pct(pnlPct)}</small></span></td>
                <td><span className="weight"><span className="weight-bar"><i style={{ width: `${w}%` }} /></span><em>{w.toFixed(1)}%</em></span></td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </section>
  );
}

function Allocation({ holdings, total }: { holdings: Holding[]; total: number }) {
  const t = total || 1;
  const types = (["crypto", "stock", "etf"] as const)
    .map((ty) => ({ ty, w: holdings.filter((h) => h.type === ty).reduce((s, h) => s + h.value.usd, 0) / t }))
    .filter((x) => x.w > 0);
  const top = holdings[0];
  const topW = top ? top.value.usd / t : 0;
  return (
    <Card title="ALLOCATION" className="alloc-card">
      <div className="type-bar" aria-hidden="true">
        {types.map((x) => <span key={x.ty} style={{ flex: x.w, background: TYPE_SHADE[x.ty] }} />)}
      </div>
      <ul className="type-legend">
        {types.map((x) => (
          <li key={x.ty}><i style={{ background: TYPE_SHADE[x.ty] }} />{TYPE_LABEL[x.ty]}<em>{(x.w * 100).toFixed(1)}%</em></li>
        ))}
      </ul>
      {topW > 0.25 && (
        <p className="insight">{ticker(top.symbol)} is {(topW * 100).toFixed(0)}% of the portfolio, your largest single position.</p>
      )}
    </Card>
  );
}

function AgentsCard() {
  const alerts = useAlerts();
  const active = (alerts ?? []).filter((a) => a.status !== "paused");
  return (
    <Card title={`AGENTS · ${active.length}`} action={<a className="link small" href="#/agents">View all</a>}>
      {!alerts ? <Spinner /> : active.length === 0 ? <p className="muted small">No active alerts.</p> : (
        <div className="stack">
          {active.slice(0, 3).map((a) => {
            const p = alertProgress(a);
            return (
              <a key={a.id} className="mini-agent" href={`#/asset/${encodeURIComponent(a.symbol)}`}>
                <span className="mini-agent-head"><b>{a.text}</b><span className={a.status === "triggered" ? "up" : ""}>● {a.status === "triggered" ? "Triggered" : "Watching"}</span></span>
                {p && <span className="mini-meter"><span className="meter-line"><i style={{ width: `${p.fill * 100}%` }} /></span>{p.detail}</span>}
              </a>
            );
          })}
        </div>
      )}
    </Card>
  );
}

function WatchCard() {
  const w = useWatchlist();
  const { currency, navigate } = useApp();
  return (
    <Card title="WATCHLIST" action={<a className="link small" href="#/markets">Markets</a>}>
      {!w ? <Spinner /> : w.quotes.length === 0 ? <p className="muted small">Star an asset to watch it here.</p> : (
        <ul className="list watch-mini">
          {w.quotes.slice(0, 5).map((q) => (
            <li key={q.symbol} className="row clickable" onClick={() => navigate(`asset/${encodeURIComponent(q.symbol)}`)}>
              <b>{ticker(q.symbol)}</b>
              <span className="grow" />
              <span>{displayPrice(q, currency, w.fx)}</span>
              <span className={`chg ${tone(q.changePct)}`}>{pct(q.changePct)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
