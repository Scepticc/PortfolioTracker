import { useEffect, useState } from "react";
import { api, type HistoryPoint, type Portfolio as P, type Range } from "../api";
import { useApp, useMoney } from "../context";
import { dateShort, money, pct, pick, qty, ticker, timeHM, tone } from "../format";
import { AllocationBar, ALLOC_SHADES, EquityChart, Sparkline } from "../components/Charts";
import { AssetIcon, Badge, Card, Empty, ErrorNote, Segmented, Spinner } from "../components/ui";
import { IDown, IEye, IEyeOff, IPlus, ITransfer, IUp } from "../components/Icons";

const RANGES: Range[] = ["1D", "1W", "1M", "3M", "1Y", "ALL"];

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

export function Portfolio() {
  const { hidden, toggleHidden, openTx, navigate, currency, setCurrency, dataVersion } = useApp();
  const { fmt, eurNote } = useMoney();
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
  const dayPct = pick(t.dayPct, currency);

  // Allocation: top 3 holdings + rest, like the design legend.
  const top = data.holdings.slice(0, 3);
  const rest = data.holdings.slice(3).reduce((s, h) => s + h.value.usd, 0);
  const parts = [...top.map((h) => ({ key: ticker(h.symbol), weight: h.value.usd })), ...(rest > 0 ? [{ key: "Other", weight: rest }] : [])];
  const tUsd = t.value.usd || 1;
  const byType = (["stock", "etf", "crypto"] as const).map((ty) => ({
    ty, w: data.holdings.filter((h) => h.type === ty).reduce((s, h) => s + h.value.usd, 0) / tUsd,
  })).filter((x) => x.w > 0);

  const chartPts = (hist ?? []).map((p) => ({ t: p.t, v: pick(p, currency) }));
  const rangeChange = chartPts.length > 1 ? chartPts[chartPts.length - 1].v - chartPts[0].v : 0;

  return (
    <div className="page portfolio">
      <header className="page-head">
        <h1 className="title-sm">Portfolio</h1>
        <div className="head-actions">
          <Segmented size="sm" value={currency} onChange={setCurrency} options={[{ value: "EUR", label: "€" }, { value: "USD", label: "$" }]} />
          <button className="icon-btn" onClick={toggleHidden} aria-label={hidden ? "Show balances" : "Hide balances"}>{hidden ? <IEyeOff /> : <IEye />}</button>
          <button className="icon-btn" onClick={() => openTx()} aria-label="Add transaction"><IPlus /></button>
        </div>
      </header>

      <div className="pf-grid">
        <div className="pf-main">
          <div className="hero">
            <div className="hero-value">
              {hidden ? <span>••••••</span> : <>{whole}<span className="cents">.{cents}</span></>}
            </div>
            <div className="hero-side">
              <Badge tone={tone(dayPct)}>{pct(dayPct)}</Badge>
              <span className={`small ${tone(dayPct)}`}>{fmt(t.day, { sign: true, decimals: 2 })} today</span>
            </div>
          </div>
          {eurNote(t.value) && <div className="sub-currency">{eurNote(t.value)} · 1 EUR = {data.eurUsd.toFixed(4)} USD</div>}
          <div className="pnl-row">
            <span>Unrealized <b className={tone(t.unrealized.usd)}>{fmt(t.unrealized, { sign: true, decimals: 2 })}</b></span>
            <span>Realized <b className={tone(t.realized.usd)}>{fmt(t.realized, { sign: true, decimals: 2 })}</b></span>
          </div>

          <Card
            className="chart-card"
            title={<>EQUITY · {range} <span className={tone(rangeChange)}>{hidden ? "" : money(rangeChange, currency, { sign: true, decimals: 2 })}</span></>}
            action={<Segmented size="sm" value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: r }))} />}
          >
            {hist === null ? <div className="chart-empty"><Spinner /></div> : (
              <EquityChart
                points={chartPts}
                hidden={hidden}
                format={(v) => money(v, currency, { decimals: 2 })}
                labelFormat={range === "1D" ? timeHM : dateShort}
              />
            )}
          </Card>

          <div className="actions-row">
            <button className="action primary" onClick={() => openTx({ type: "buy" })}><IDown size={16} /> Buy</button>
            <button className="action" onClick={() => openTx({ type: "sell" })}><IUp size={16} /> Sell</button>
            <button className="action" onClick={() => openTx({ type: "transfer_in" })}><ITransfer size={16} /> Transfer</button>
          </div>

          {data.holdings.length > 0 && (
            <div className="alloc">
              <div className="alloc-meta"><span /><span className="label">{data.holdings.length} assets</span></div>
              <AllocationBar parts={parts} />
              <div className="legend">
                {parts.map((p, i) => (
                  <span key={p.key}><i style={{ background: ALLOC_SHADES[i] }} />{p.key} <em>{((p.weight / tUsd) * 100).toFixed(1)}%</em></span>
                ))}
              </div>
              <div className="legend types">
                {byType.map((x) => <span key={x.ty}>{x.ty === "etf" ? "ETFs" : x.ty === "crypto" ? "Crypto" : "Stocks"} <em>{(x.w * 100).toFixed(1)}%</em></span>)}
              </div>
            </div>
          )}
        </div>

        <Card className="holdings" title="HOLDINGS" action={<span className="label">{fmt(t.value, { decimals: 0 })}</span>}>
          {data.holdings.length === 0 ? (
            <Empty>
              <p>No holdings yet.</p>
              <button className="primary" onClick={() => openTx({ type: "buy" })}>Add your first buy</button>
            </Empty>
          ) : (
            <ul className="list">
              {data.holdings.map((h) => (
                <li key={h.symbol} className="row clickable" onClick={() => navigate(`asset/${encodeURIComponent(h.symbol)}`)}>
                  <AssetIcon symbol={h.symbol} />
                  <div className="row-main">
                    <b>{h.name}</b>
                    <span className="muted">{ticker(h.symbol)} · {hidden ? "••" : qty(h.quantity)} {h.type === "crypto" ? ticker(h.symbol) : "shares"}</span>
                  </div>
                  <Sparkline data={h.spark} tone={tone(h.changePct)} />
                  <div className="row-end">
                    <b>{fmt(h.value, { decimals: 2 })}</b>
                    <span className={tone(h.changePct)}>{pct(h.changePct)}</span>
                    {eurNote(h.value) && <span className="tiny muted">{eurNote(h.value)}</span>}
                  </div>
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </div>
  );
}
