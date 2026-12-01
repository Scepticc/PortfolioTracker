// Personal goal: progress towards a target amount (e.g. €1,000,000), what it's made of,
// the pace you're on, milestones, holdings and the trade log with realised P/L.
import { useEffect, useMemo, useState } from "react";
import { api, type Goal as GoalT, type HistoryPoint, type Tx } from "../api";
import { useApp } from "../context";
import { compact, money, pick, ticker, type Cur } from "../format";
import { MultiChart } from "../components/MultiChart";
import { AssetIcon, Card, Empty, ErrorNote, Segmented, Sheet, Spinner } from "../components/ui";
import { ViewSwitch } from "./Analytics";
import { IEdit } from "../components/Icons";
import { useDesktop } from "../hooks";
import { usePortfolio } from "./Portfolio";

const COLORS = ["#0a84ff", "#32d74b", "#ff9f0a", "#bf5af2", "#64d2ff", "#ff375f", "#ffd60a", "#5e5ce6", "#30d158", "#ac8e68"];
const CASH_COLOR = "#8e8e93";
const MILESTONES = [0.01, 0.05, 0.1, 0.25, 0.5, 0.75, 1];
const YEAR = 365.25 * 86_400_000;

const pctTxt = (v: number, d = 2) => `${(v * 100).toFixed(d)}%`;
const signed = (s: string, v: number) => (v >= 0 ? `+${s}` : `−${s.replace("-", "")}`);
const fmtDate = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
const fmtDateTime = (t: number) => new Date(t).toLocaleString("en-GB", { day: "numeric", month: "short", year: "numeric", hour: "2-digit", minute: "2-digit" });
const qtyTxt = (q: number) => (q >= 1000 ? q.toLocaleString("en-US", { maximumFractionDigits: 2 }) : q >= 1 ? q.toLocaleString("en-US", { maximumFractionDigits: 4 }) : q.toPrecision(4));

interface Trade { tx: Tx; amount: number; realized: number | null; realizedPct: number | null }

/** Replay transactions to get realised P/L per sell (average-cost method) in the display currency. */
function replay(txs: Tx[], cur: Cur): Trade[] {
  const book = new Map<string, { qty: number; cost: number }>();
  const out: Trade[] = [];
  for (const tx of [...txs].sort((a, b) => a.date - b.date || a.id - b.id)) {
    const rate = cur === "EUR" ? tx.rate_eur : tx.rate_usd;
    const amount = tx.quantity * tx.price * rate, fee = (tx.fee ?? 0) * rate;
    const b = book.get(tx.symbol) ?? { qty: 0, cost: 0 };
    let realized: number | null = null, realizedPct: number | null = null;
    if (tx.type === "buy" || tx.type === "transfer_in") { b.qty += tx.quantity; b.cost += amount + (tx.type === "buy" ? fee : 0); }
    else {
      const q = Math.min(tx.quantity, b.qty);
      const avg = b.qty > 0 ? b.cost / b.qty : 0;
      if (tx.type === "sell" && q > 0) { const basis = avg * q; realized = amount - fee - basis; realizedPct = basis > 0 ? realized / basis : null; }
      b.qty -= q; b.cost -= avg * q;
      if (b.qty <= 1e-12) { b.qty = 0; b.cost = 0; }
    }
    book.set(tx.symbol, b);
    out.push({ tx, amount, realized, realizedPct });
  }
  return out.reverse();
}

export function Goal() {
  const { currency, setCurrency, hidden, dataVersion } = useApp();
  const desktop = useDesktop();
  const { data: pf, err } = usePortfolio();
  const [goal, setGoal] = useState<GoalT | null>(null);
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [hist, setHist] = useState<HistoryPoint[] | null>(null);
  const [edit, setEdit] = useState(false);
  const [allTrades, setAllTrades] = useState(false);
  const [now, setNow] = useState(Date.now());
  const [hover, setHover] = useState<number | null>(null);

  useEffect(() => {
    api.goal().then(setGoal).catch(() => {});
    api.transactions().then(setTxs).catch(() => setTxs([]));
    api.history("ALL").then(setHist).catch(() => setHist([]));
  }, [dataVersion]);
  useEffect(() => { const id = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(id); }, []);

  const m = (v: number, d = 2) => money(v, currency, { decimals: d, hidden });
  const calc = useMemo(() => {
    if (!pf || !goal) return null;
    const fx = pf.eurUsd || 1.08; // USD per EUR
    const target = goal.currency === currency ? goal.target : currency === "EUR" ? goal.target / fx : goal.target * fx;
    const value = pick(pf.totals.total ?? pf.totals.value, currency);
    const cash = pick(pf.totals.cash, currency);
    const invested = pick(pf.totals.cost, currency);
    const firstTx = txs?.length ? Math.min(...txs.map((t) => t.date)) : null;
    const start = goal.start ?? firstTx ?? hist?.[0]?.t ?? Date.now();
    const startCapitalRaw = goal.startCapital === null ? null : goal.currency === currency ? goal.startCapital : currency === "EUR" ? goal.startCapital / fx : goal.startCapital * fx;
    const startCapital = startCapitalRaw ?? invested + cash;
    const pnl = value - startCapital;
    const progress = value / target;
    const years = (Date.now() - start) / YEAR;
    const cagr = years >= 0.08 && startCapital > 0 && value > 0 ? (value / startCapital) ** (1 / Math.max(years, 0.25)) - 1 : null;
    const eta = cagr && cagr > 0 && value < target ? Math.log(target / value) / Math.log(1 + cagr) : null;
    const yearsLeft = goal.deadline ? (goal.deadline - Date.now()) / YEAR : null;
    const neededCagr = yearsLeft && yearsLeft > 0 && value > 0 && value < target ? (target / value) ** (1 / yearsLeft) - 1 : null;
    // Monthly saving needed to get there by the deadline, assuming 7% a year.
    let monthly: number | null = null;
    if (yearsLeft && yearsLeft > 0 && value < target) {
      const r = 0.07 / 12, n = Math.max(1, Math.round(yearsLeft * 12)), g = (1 + r) ** n;
      monthly = Math.max(0, ((target - value * g) * r) / (g - 1));
    }
    const pts = (hist ?? []).filter((p) => p.t >= start - 86_400_000);
    const series = pts.map((p) => (currency === "EUR" ? p.eur : p.usd));
    const milestones = MILESTONES.map((f) => {
      const amt = target * f;
      const i = series.findIndex((v) => v >= amt);
      return { f, amt, reached: value >= amt, at: i >= 0 ? pts[i].t : value >= amt ? Date.now() : null };
    });
    const parts = pf.holdings.map((h) => ({ key: h.symbol, label: ticker(h.symbol).split(".")[0], name: h.name, v: pick(h.value, currency) }))
      .filter((p) => p.v > 0).sort((a, b) => b.v - a.v);
    if (cash > 0) parts.push({ key: "CASH", label: "Cash", name: "Cash", v: cash });
    return { target, value, cash, invested, start, startCapital, pnl, progress, cagr, eta, yearsLeft, neededCagr, monthly, pts, series, milestones, parts };
  }, [pf, goal, txs, hist, currency]);

  const trades = useMemo(() => (txs ? replay(txs, currency) : []), [txs, currency]);

  if (err && !pf) return <div className="page"><ErrorNote error={err} /></div>;
  if (!calc || !goal || !pf) return <div className="page center pad"><Spinner /></div>;
  const c = calc;
  const per1 = c.target / 100;
  const segs = 50, filled = Math.min(segs, Math.round(c.progress * segs));
  const nextMs = c.milestones.find((x) => !x.reached);

  return (
    <div className="page goal">
      <header className="page-head">
        <div className="head-title"><h1 className="title-sm">Portfolio</h1></div>
        <div className="head-actions">
          {desktop && <ViewSwitch value="goal" />}
          <Segmented className="cur-seg" value={currency} onChange={setCurrency} options={[{ value: "EUR", label: desktop ? "€ EUR" : "€" }, { value: "USD", label: desktop ? "$ USD" : "$" }]} />
        </div>
      </header>
      {!desktop && <ViewSwitch value="goal" />}
      <div className="goal-head">
        <div>
          <h2>{goal.title}</h2>
          <p className="muted small goal-sub">Progress towards {m(c.target, 0)} · not financial advice</p>
        </div>
        <button className="ghost small" onClick={() => setEdit(true)}><IEdit size={14} /> Edit goal</button>
      </div>

      <div className="goal-strip">
        <span className="goal-date">— {fmtDate(now).toUpperCase()} · {new Date(now).toLocaleTimeString("en-GB")}</span>
        <span className="goal-live"><i />LIVE</span>
      </div>

      <div className="goal-top">
        <Card className="goal-hero">
          <span className="label">PROGRESS TO {m(c.target, 0)} · {m(per1, 0)} = 1%</span>
          <div className="goal-big">{hidden ? "••" : (c.progress * 100).toFixed(2)}<small>%</small></div>
          <div className="goal-of"><b>{m(c.value)}</b> <span className="muted">/ {m(c.target, 0)}</span></div>
          <dl className="goal-lines">
            <div><dt>Starting capital</dt><dd>{m(c.startCapital, 0)}</dd></div>
            <div><dt>Invested · cash</dt><dd>{m(c.invested, 0)} · {m(c.cash)}</dd></div>
            <div><dt>To go</dt><dd>{m(Math.max(0, c.target - c.value))}</dd></div>
            <div><dt>P/L</dt><dd className={c.pnl >= 0 ? "up" : "down"}>{signed(m(Math.abs(c.pnl)), c.pnl)} ({signed(pctTxt(Math.abs(c.pnl / (c.startCapital || 1))), c.pnl)})</dd></div>
          </dl>
          <div className="goal-bar" role="img" aria-label={`${(c.progress * 100).toFixed(1)}% of goal`}>
            {Array.from({ length: segs }, (_, i) => <i key={i} className={i < filled ? "on" : ""} />)}
          </div>
          <div className="goal-ticks">{[0, 0.25, 0.5, 0.75, 1].map((f) => <span key={f}>{hidden ? "••" : compact(c.target * f, currency)}</span>)}</div>
          <div className="goal-kpis">
            <div><span className="label">Starting capital</span><b>{m(c.startCapital, 0)}</b><small>since {fmtDate(c.start)}</small></div>
            <div><span className="label">Value now</span><b>{m(c.value)}</b><small>incl. {m(c.cash, 0)} cash</small></div>
            <div><span className="label">P/L</span><b className={c.pnl >= 0 ? "up" : "down"}>{signed(m(Math.abs(c.pnl)), c.pnl)}</b><small>{signed(pctTxt(Math.abs(c.pnl / (c.startCapital || 1))), c.pnl)}</small></div>
            <div><span className="label">Multiple</span><b>{(c.value / (c.startCapital || 1)).toFixed(2)}×</b><small>of starting capital</small></div>
          </div>
        </Card>

        <Card className="goal-donut-card" title="WHAT YOUR GOAL IS MADE OF">
          <Donut parts={c.parts} target={c.target} progress={c.progress} hidden={hidden} />
          <ul className="goal-legend">
            {c.parts.map((p, i) => (
              <li key={p.key}><i style={{ background: p.key === "CASH" ? CASH_COLOR : COLORS[i % COLORS.length] }} /><b>{p.label}</b><span>{m(p.v, 0)}</span><em>{pctTxt(p.v / c.target)}</em></li>
            ))}
            <li className="rest"><i /><b>Remaining</b><span>{m(Math.max(0, c.target - c.value), 0)}</span><em>{pctTxt(Math.max(0, 1 - c.progress))}</em></li>
          </ul>
        </Card>
      </div>

      <div className="goal-mid">
        <Card className="chart-card" title="PROGRESS OVER TIME">
          {c.series.length < 2 ? <Empty>Not enough history yet.</Empty> : (
            <MultiChart t={c.pts.map((p) => p.t)} height={desktop ? 220 : 160} hover={hover} onHover={setHover} zero
              xFmt={(t) => new Date(t).toLocaleDateString("en-GB", { month: "short", year: "2-digit" })}
              yFmt={(v) => `${v.toFixed(v < 10 ? 1 : 0)}%`}
              guides={nextMs && nextMs.f * 100 <= Math.max(...c.series) / c.target * 100 * 1.6 ? [{ v: nextMs.f * 100, label: `next: ${nextMs.f * 100}%`, color: "#32d74b" }] : []}
              series={[{ name: "Progress", values: c.series.map((v) => (v / c.target) * 100), color: "#0a84ff", kind: "area", width: 2, fmt: (v) => `${v.toFixed(2)}%` }]} />
          )}
        </Card>
        <Card title="PACE & MILESTONES">
          <dl className="goal-pace">
            <div><dt>Growth per year since start</dt><dd className={c.cagr === null ? "" : c.cagr >= 0 ? "up" : "down"}>{c.cagr === null ? "too early to tell" : signed(pctTxt(Math.abs(c.cagr), 1), c.cagr)}</dd></div>
            <div><dt>At this pace you reach the goal</dt><dd>{c.value >= c.target ? "🎉 reached" : c.eta === null ? "—" : c.eta > 60 ? "in 60+ years" : `in ${c.eta.toFixed(1)} years (${new Date(Date.now() + c.eta * YEAR).getFullYear()})`}</dd></div>
            {goal.deadline && <>
              <div><dt>Deadline</dt><dd>{fmtDate(goal.deadline)} ({c.yearsLeft! > 0 ? `${c.yearsLeft!.toFixed(1)} years left` : "passed"})</dd></div>
              <div><dt>Growth needed per year</dt><dd>{c.neededCagr === null ? "—" : pctTxt(c.neededCagr, 1)}</dd></div>
              <div><dt>Or save per month (at 7%/yr)</dt><dd>{c.monthly === null ? "—" : m(c.monthly, 0)}</dd></div>
            </>}
          </dl>
          <ol className="goal-ms">
            {c.milestones.map((x) => (
              <li key={x.f} className={x.reached ? "done" : x === nextMs ? "next" : ""}>
                <span className="goal-ms-dot" />
                <b>{x.f * 100}%</b><span className="mono">{m(x.amt, 0)}</span>
                <em>{x.reached ? (x.at ? fmtDate(x.at) : "reached") : x === nextMs ? `${m(x.amt - c.value, 0)} to go` : ""}</em>
              </li>
            ))}
          </ol>
        </Card>
      </div>

      <Card className="table-card" title={`HOLDINGS · ALL VALUES IN ${currency}`}>
        <div className="goal-scroll">
          <table className="goal-table">
            <thead><tr><th>Asset</th><th>Qty</th><th>Avg buy</th><th>Price</th><th>Invested</th><th>Value</th><th>P/L</th><th>P/L %</th><th>Weight</th></tr></thead>
            <tbody>
              {pf.holdings.filter((h) => h.quantity > 0).sort((a, b) => pick(b.value, currency) - pick(a.value, currency)).map((h) => {
                const v = pick(h.value, currency), cost = pick(h.cost, currency), pl = v - cost;
                return (
                  <tr key={h.symbol}>
                    <td><span className="goal-asset"><AssetIcon symbol={h.symbol} size={26} /><span><b>{ticker(h.symbol).split(".")[0]}</b><small>{h.name} · 24h <em className={h.changePct >= 0 ? "up" : "down"}>{h.changePct >= 0 ? "+" : ""}{h.changePct.toFixed(1)}%</em></small></span></span></td>
                    <td>{hidden ? "••" : qtyTxt(h.quantity)}</td>
                    <td>{m(cost / h.quantity)}</td>
                    <td>{m(v / h.quantity)}</td>
                    <td>{m(cost, 0)}</td>
                    <td>{m(v, 0)}</td>
                    <td className={pl >= 0 ? "up" : "down"}>{signed(m(Math.abs(pl)), pl)}</td>
                    <td className={pl >= 0 ? "up" : "down"}>{cost > 0 ? signed(pctTxt(Math.abs(pl / cost)), pl) : "—"}</td>
                    <td>{pctTxt(v / c.value, 1)}</td>
                  </tr>
                );
              })}
              {c.cash > 0 && (
                <tr><td><span className="goal-asset"><span className="goal-cash">€$</span><span><b>Cash</b><small className="muted">{pf.cash.length} balance{pf.cash.length === 1 ? "" : "s"}</small></span></span></td>
                  <td>—</td><td>—</td><td>—</td><td>{m(c.cash, 0)}</td><td>{m(c.cash, 0)}</td><td>{m(0, 0)}</td><td>0.00%</td><td>{pctTxt(c.cash / c.value, 1)}</td></tr>
              )}
            </tbody>
            <tfoot><tr><td>Total</td><td /><td /><td /><td>{m(c.invested + c.cash, 0)}</td><td>{m(c.value, 0)}</td>
              <td className={c.value - c.invested - c.cash >= 0 ? "up" : "down"}>{signed(m(Math.abs(c.value - c.invested - c.cash)), c.value - c.invested - c.cash)}</td>
              <td className={c.value - c.invested - c.cash >= 0 ? "up" : "down"}>{c.invested + c.cash > 0 ? signed(pctTxt(Math.abs((c.value - c.invested - c.cash) / (c.invested + c.cash))), c.value - c.invested - c.cash) : "—"}</td><td>100%</td></tr></tfoot>
          </table>
        </div>
      </Card>

      <Card className="table-card" title={`TRADE HISTORY · ${trades.length}`}>
        {trades.length === 0 ? <Empty>No trades yet.</Empty> : (
          <>
            <div className="goal-scroll">
              <table className="goal-table">
                <thead><tr><th>Date</th><th className="l">Asset</th><th className="l">Side</th><th>Qty</th><th>Price</th><th>Amount</th><th>Realised P/L</th><th>%</th></tr></thead>
                <tbody>{(allTrades ? trades : trades.slice(0, 15)).map(({ tx, amount, realized, realizedPct }) => (
                  <tr key={tx.id}>
                    <td className="muted">{fmtDateTime(tx.date)}</td>
                    <td className="l"><span className="goal-asset"><AssetIcon symbol={tx.symbol} size={22} /><b>{ticker(tx.symbol).split(".")[0]}</b></span></td>
                    <td className="l"><span className={`goal-side ${tx.type}`}>{tx.type === "transfer_in" ? "IN" : tx.type === "transfer_out" ? "OUT" : tx.type.toUpperCase()}</span></td>
                    <td>{hidden ? "••" : qtyTxt(tx.quantity)}</td>
                    <td>{money(tx.price, tx.currency)}</td>
                    <td>{m(amount)}</td>
                    <td className={realized === null ? "muted" : realized >= 0 ? "up" : "down"}>{realized === null ? "—" : signed(m(Math.abs(realized)), realized)}</td>
                    <td className={realizedPct === null ? "muted" : realizedPct >= 0 ? "up" : "down"}>{realizedPct === null ? "—" : signed(pctTxt(Math.abs(realizedPct)), realizedPct)}</td>
                  </tr>
                ))}</tbody>
              </table>
            </div>
            {trades.length > 15 && <button className="ghost small goal-more" onClick={() => setAllTrades((a) => !a)}>{allTrades ? "Show recent only" : `Show all ${trades.length} trades`}</button>}
          </>
        )}
      </Card>

      <GoalSheet open={edit} goal={goal} currency={currency} defaultCapital={c.invested + c.cash} onClose={() => setEdit(false)} onSaved={(g) => { setGoal(g); setEdit(false); }} />
    </div>
  );
}

function Donut({ parts, target, progress, hidden }: { parts: { key: string; label: string; v: number }[]; target: number; progress: number; hidden: boolean }) {
  const size = 220, r = 92, w = 26, C = 2 * Math.PI * r;
  const denom = Math.max(target, parts.reduce((s, p) => s + p.v, 0));
  let off = 0;
  return (
    <div className="goal-donut">
      <svg viewBox={`0 0 ${size} ${size}`} role="img" aria-label="Share of the goal per asset">
        <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#1c1c1f" strokeWidth={w} />
        {parts.map((p, i) => {
          const len = (p.v / denom) * C;
          const el = <circle key={p.key} cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={w}
            stroke={p.key === "CASH" ? CASH_COLOR : COLORS[i % COLORS.length]} strokeDasharray={`${Math.max(0, len - 1.5)} ${C}`} strokeDashoffset={-off}
            transform={`rotate(-90 ${size / 2} ${size / 2})`}><title>{`${p.label}: ${((p.v / target) * 100).toFixed(2)}% of goal`}</title></circle>;
          off += len;
          return el;
        })}
      </svg>
      <div className="goal-donut-c"><b>{hidden ? "••" : `${(progress * 100).toFixed(2)}%`}</b><span>of goal</span></div>
    </div>
  );
}

function GoalSheet({ open, goal, currency, defaultCapital, onClose, onSaved }: {
  open: boolean; goal: GoalT; currency: Cur; defaultCapital: number; onClose: () => void; onSaved: (g: GoalT) => void;
}) {
  const toDate = (t: number | null) => (t ? new Date(t).toISOString().slice(0, 10) : "");
  const [title, setTitle] = useState(goal.title);
  const [target, setTarget] = useState(String(goal.target));
  const [cur, setCur] = useState<"EUR" | "USD">(goal.currency);
  const [start, setStart] = useState(toDate(goal.start));
  const [capital, setCapital] = useState(goal.startCapital === null ? "" : String(goal.startCapital));
  const [deadline, setDeadline] = useState(toDate(goal.deadline));
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    if (!open) return;
    setTitle(goal.title); setTarget(String(goal.target)); setCur(goal.currency); setStart(toDate(goal.start));
    setCapital(goal.startCapital === null ? "" : String(goal.startCapital)); setDeadline(toDate(goal.deadline)); setErr(null);
  }, [open]); // eslint-disable-line react-hooks/exhaustive-deps
  const num = (s: string) => Number(s.replace(/[\s,]/g, "").replace(/[^0-9.]/g, ""));
  const save = async () => {
    setBusy(true); setErr(null);
    try {
      const g = { title, target: num(target), currency: cur, start: start ? Date.parse(start) : null, startCapital: capital.trim() ? num(capital) : null, deadline: deadline ? Date.parse(deadline) : null };
      const r = await api.saveGoal(g);
      onSaved(r.goal);
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Your goal">
      <form className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
        <label className="field"><span>Name</span><input value={title} maxLength={60} onChange={(e) => setTitle(e.target.value)} /></label>
        <div className="grid2">
          <label className="field"><span>Goal amount</span><input inputMode="decimal" required value={target} onChange={(e) => setTarget(e.target.value)} /></label>
          <label className="field"><span>Currency</span><select value={cur} onChange={(e) => setCur(e.target.value as "EUR" | "USD")}><option>EUR</option><option>USD</option></select></label>
        </div>
        <div className="grid2">
          <label className="field"><span>Start date</span><input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="field"><span>Deadline (optional)</span><input type="date" value={deadline} onChange={(e) => setDeadline(e.target.value)} /></label>
        </div>
        <label className="field"><span>Starting capital ({cur})</span>
          <input inputMode="decimal" value={capital} onChange={(e) => setCapital(e.target.value)} placeholder={`empty = invested + cash now (${money(defaultCapital, currency, { decimals: 0 })})`} />
        </label>
        <p className="hint">Start date empty = your first transaction. P/L and the multiple are measured against the starting capital.</p>
        <ErrorNote error={err} />
        <button className="primary" disabled={busy}>{busy ? <Spinner /> : "Save goal"}</button>
      </form>
    </Sheet>
  );
}
