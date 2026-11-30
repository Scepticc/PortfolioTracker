import { useEffect, useState } from "react";
import { api, type Alert, type CashRow, type Holding, type HistoryPoint, type Portfolio as P, type Range } from "../api";
import { useApp, useMoney } from "../context";
import { ago, dateShort, money, pct, pick, qty, ticker, timeHM, tone } from "../format";
import { EquityChart, Sparkline } from "../components/Charts";
import { AssetIcon, Card, Empty, ErrorNote, Segmented, Sheet, Spinner } from "../components/ui";
import { AssetSearch } from "../components/AssetSearch";
import { IDown, IEye, IEyeOff, IPlus, ITransfer, ITrash, IUp, IWallet } from "../components/Icons";
import { fit, useAlerts, useDesktop, useViewportHeight, useWatchlist } from "../hooks";
import { displayPrice } from "./Markets";
import { ViewSwitch } from "./Analytics";

const RANGES: Range[] = ["1D", "1W", "1M", "3M", "1Y", "ALL"];
const TYPE_LABEL = { crypto: "Crypto", stock: "Stocks", etf: "ETFs", cash: "Cash" } as const;
const TYPE_SHADE = { crypto: "#f5f5f7", stock: "#8e8e93", etf: "#48484d", cash: "#30a46c" } as const;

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
  if (a.condition === "quant_buy") {
    if (!a.quant) return { now: "analysing…", detail: `target ≥ ${a.threshold}`, fill: 0.04 };
    const fill = Math.max(0.04, Math.min(1, (a.quant.score + 100) / (a.threshold + 100)));
    return { now: `score ${a.quant.score > 0 ? "+" : ""}${a.quant.score} · ${a.quant.label}`, detail: `target ≥ ${a.threshold}`, fill };
  }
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
  const [brokerF, setBrokerF] = useState<string | null>(null);
  const [cashOpen, setCashOpen] = useState(false);

  useEffect(() => {
    setHist(null);
    api.history(range).then(setHist).catch(() => setHist([]));
  }, [range, dataVersion]);

  if (err && !data) return <div className="page"><ErrorNote error={err} /></div>;
  if (!data) return <div className="page center"><Spinner /></div>;

  const t = data.totals;
  const hasCash = Math.abs(t.cash?.usd ?? 0) > 0.005;
  const total = pick(t.total ?? t.value, currency);
  // Optional broker filter: show only that broker's units of each holding.
  const shown = !brokerF ? data.holdings : data.holdings
    .filter((h) => (h.byBroker?.[brokerF] ?? 0) > 0)
    .map((h) => {
      const k = h.byBroker[brokerF] / h.quantity;
      const sc = (x: { usd: number; eur: number }) => ({ usd: x.usd * k, eur: x.eur * k });
      return { ...h, quantity: h.byBroker[brokerF], value: sc(h.value), cost: sc(h.cost), pnl: sc(h.pnl), day: sc(h.day) };
    });
  const shownTotal = shown.reduce((s2, h) => s2 + h.value.usd, 0);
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

      {(data.stale?.length ?? 0) > 0 && (
        <div className="stale-banner" role="status">
          Live prices are unavailable for {data.stale!.length === data.holdings.length ? "all assets" : data.stale!.map((x) => ticker(x.symbol)).join(", ")}.
          Showing the last known prices (from {new Date(Math.min(...data.stale!.map((x) => x.time))).toLocaleString("en-GB", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" })}).{" "}
          <a href="#/account" className="link small">Check data health</a>
        </div>
      )}

      <section className="summary" aria-label="Summary">
        <div className="sum-total">
          {desktop && <span className="label">Total value</span>}
          <div className="hero-value">{hidden ? <span>••••••</span> : <>{whole}<span className="cents">.{cents}</span></>}</div>
          {currency === "USD" && <span className="sub-currency">≈ {money((t.total ?? t.value).eur, "EUR", { decimals: 2, hidden })}{desktop && ` · 1 EUR = ${data.eurUsd.toFixed(4)} USD`}</span>}
          {hasCash
            ? <span className="sub-currency">{fmt(t.value, { decimals: 0 })} invested · {fmt(t.cash, { decimals: 0 })} cash</span>
            : currency === "EUR" && desktop && <span className="sub-currency">{data.holdings.length} assets</span>}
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
          ) : (
            <>
              {brokerF && (
                <div className="filter-bar">
                  Showing <b>{brokerF}</b> only
                  <button type="button" className="link small" onClick={() => setBrokerF(null)}>Show all brokers</button>
                </div>
              )}
              {shown.length === 0
                ? <Card><Empty>No holdings at {brokerF}{(data.brokers ?? []).find((b) => b.name === brokerF && Math.abs(b.cash.usd) > 0.005) ? " — only cash" : ""}. Tag transactions with this broker to see them here.</Empty></Card>
                : desktop ? <HoldingsTable holdings={shown} total={shownTotal} /> : <HoldingsList holdings={shown} total={shownTotal} />}
            </>
          )}
        </div>

        <aside className="side-col">
          {data.holdings.length > 0 && <Allocation holdings={data.holdings} total={t.value.usd} cash={t.cash?.usd ?? 0} />}
          <Brokers data={data} selected={brokerF} onSelect={(b) => setBrokerF(b === brokerF ? null : b)} onCash={() => setCashOpen(true)} />
          {desktop && <AgentsCard />}
          {desktop && <WatchCard />}
        </aside>
      </div>
      <CashSheet open={cashOpen} onClose={() => setCashOpen(false)} />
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

function Allocation({ holdings, total, cash = 0 }: { holdings: Holding[]; total: number; cash?: number }) {
  const t = total + Math.max(0, cash) || 1;
  const types = ([...(["crypto", "stock", "etf"] as const).map((ty) => ({ ty, w: holdings.filter((h) => h.type === ty).reduce((s, h) => s + h.value.usd, 0) / t })),
    { ty: "cash" as const, w: Math.max(0, cash) / t }])
    .filter((x) => x.w > 0);
  const top = holdings[0];
  const topW = top ? top.value.usd / (total || 1) : 0;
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

function Brokers({ data, selected, onSelect, onCash }: {
  data: P; selected: string | null; onSelect: (b: string) => void; onCash: () => void;
}) {
  const { fmt } = useMoney();
  const { bump } = useApp();
  const [assignOpen, setAssignOpen] = useState(false);
  const [name, setName] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const list = data.brokers ?? [];
  const unassigned = list.find((b) => b.name === "Unassigned");
  const assign = async () => {
    setErr(null);
    try { await api.assignBroker({ broker: name, onlyUnassigned: true }); setAssignOpen(false); setName(""); bump(); } catch (e) { setErr(e); }
  };
  return (
    <Card title="BROKERS" action={<button type="button" className="link small" onClick={onCash}><IWallet size={14} /> Cash</button>}>
      {list.length === 0 ? <p className="muted small">Tag transactions with a broker (Saxo, Bolero…) to see each account here.</p> : (
        <ul className="list brokers">
          {list.map((b) => (
            <li key={b.name}>
              <button type="button" className={`broker-row ${selected === b.name ? "on" : ""}`} aria-pressed={selected === b.name} onClick={() => onSelect(b.name)}>
                <span className="row-main">
                  <b>{b.name}</b>
                  <span className="muted">{b.holdings} holding{b.holdings === 1 ? "" : "s"}{Math.abs(b.cash.usd) > 0.005 ? ` · ${fmt(b.cash, { decimals: 0 })} cash` : ""}</span>
                </span>
                <span className="row-end">
                  <b>{fmt(b.total, { decimals: 0 })}</b>
                  <span className={tone(b.pnl.usd)}>{fmt(b.pnl, { sign: true, decimals: 0 })}</span>
                </span>
              </button>
            </li>
          ))}
        </ul>
      )}
      {unassigned && unassigned.txs > 0 && (
        assignOpen ? (
          <form className="assign" onSubmit={(e) => { e.preventDefault(); assign(); }}>
            <input list="broker-list-assign" value={name} onChange={(e) => setName(e.target.value)} placeholder="Broker name, e.g. Saxo" autoFocus required maxLength={40} />
            <datalist id="broker-list-assign">{list.filter((b) => b.name !== "Unassigned").map((b) => <option key={b.name} value={b.name} />)}<option value="Saxo" /><option value="Bolero" /></datalist>
            <button className="primary" type="submit">Assign</button>
          </form>
        ) : (
          <button type="button" className="link small assign-link" onClick={() => setAssignOpen(true)}>
            Assign {unassigned.txs} untagged transaction{unassigned.txs === 1 ? "" : "s"} to a broker
          </button>
        )
      )}
      <ErrorNote error={err} />
    </Card>
  );
}

function CashSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const { bump } = useApp();
  const [rows, setRows] = useState<CashRow[] | null>(null);
  const [draft, setDraft] = useState<Record<number, string>>({});
  const [n, setN] = useState({ broker: "", currency: "EUR", amount: "" });
  const [err, setErr] = useState<unknown>(null);
  const load = () => api.cash().then((r) => { setRows(r); setDraft(Object.fromEntries(r.map((x) => [x.id, String(x.amount)]))); }).catch(setErr);
  useEffect(() => { if (open) { setErr(null); load(); } }, [open]);
  const save = async (broker: string, currency: string, amount: string) => {
    setErr(null);
    try { await api.setCash({ broker, currency, amount: Number(amount.replace(",", ".")) }); await load(); bump(); } catch (e) { setErr(e); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Cash balances">
      <p className="muted small">Uninvested cash per broker. Buys and sells tagged with that broker can update it automatically.</p>
      {!rows ? <Spinner /> : (
        <ul className="list cash-list">
          {rows.map((r) => (
            <li key={r.id} className="row">
              <span className="row-main"><b>{r.broker}</b><span className="muted">{r.currency} · updated {ago(r.updated_at)}</span></span>
              <input className="cash-input" inputMode="decimal" aria-label={`${r.broker} ${r.currency} balance`} value={draft[r.id] ?? ""} onChange={(e) => setDraft((d) => ({ ...d, [r.id]: e.target.value }))}
                onBlur={() => draft[r.id] !== String(r.amount) && save(r.broker, r.currency, draft[r.id] ?? "0")} />
              <button type="button" className="icon-btn subtle" aria-label="Remove" onClick={async () => { await api.deleteCash(r.id); await load(); bump(); }}><ITrash size={15} /></button>
            </li>
          ))}
        </ul>
      )}
      <form className="cash-add" onSubmit={(e) => { e.preventDefault(); save(n.broker, n.currency, n.amount).then(() => setN({ broker: "", currency: n.currency, amount: "" })); }}>
        <input list="broker-list-cash" placeholder="Broker" value={n.broker} onChange={(e) => setN({ ...n, broker: e.target.value })} required maxLength={40} />
        <datalist id="broker-list-cash"><option value="Saxo" /><option value="Bolero" /><option value="DEGIRO" /><option value="Kraken" /></datalist>
        <select value={n.currency} onChange={(e) => setN({ ...n, currency: e.target.value })} aria-label="Currency">
          {["EUR", "USD", "GBP", "CHF", "DKK", "SEK", "NOK", "PLN", "JPY", "CAD", "AUD"].map((c) => <option key={c}>{c}</option>)}
        </select>
        <input inputMode="decimal" placeholder="Amount" value={n.amount} onChange={(e) => setN({ ...n, amount: e.target.value })} required />
        <button className="primary" type="submit">Add</button>
      </form>
      <ErrorNote error={err} />
    </Sheet>
  );
}
