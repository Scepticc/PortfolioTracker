import { useEffect, useMemo, useState } from "react";
import { api, type Analytics as A, type Range, type RiskStats, type Tx } from "../api";
import { useApp } from "../context";
import { compact, money, ticker } from "../format";
import { Legend, MultiChart, type MSeries } from "../components/MultiChart";
import { CorrMatrix, MonthlyHeatmap, PnlCalendar, RiskScatter, Sankey, Treemap, Waterfall } from "../components/Viz";
import { Card, Empty, ErrorNote, Segmented, Spinner } from "../components/ui";
import { usePortfolio } from "./Portfolio";
import { fit, useDesktop, useViewportHeight } from "../hooks";

const RANGES: Range[] = ["1M", "3M", "1Y", "ALL"];
const BENCH_COLORS: Record<string, string> = { "^GSPC": "#ff9f0a", URTH: "#0a84ff", "BTC-USD": "#bf5af2" };
const pctFmt = (d = 2) => (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`;
const axisPct = (v: number) => `${(v * 100).toFixed(Math.abs(v) < 0.1 && v !== 0 ? 1 : 0)}%`;

export function ViewSwitch({ value }: { value: "overview" | "analytics" | "plan" | "goal" }) {
  const { navigate } = useApp();
  return (
    <Segmented
      className="view-switch" value={value}
      onChange={(v) => navigate(v === "overview" ? "portfolio" : v)}
      options={[{ value: "overview", label: "Overview" }, { value: "analytics", label: "Analytics" }, { value: "plan", label: "Plan" }, { value: "goal", label: "Goal" }]}
    />
  );
}

/** Rolling statistics over a trailing window of period returns. */
function rolling(ret: number[], w: number, ppy: number, other?: number[]) {
  const vol: (number | null)[] = [], sharpe: (number | null)[] = [], corr: (number | null)[] = [];
  for (let k = 0; k < ret.length; k++) {
    if (k < w) { vol.push(null); sharpe.push(null); corr.push(null); continue; }
    const xs = ret.slice(k - w + 1, k + 1);
    const m = xs.reduce((a, b) => a + b, 0) / w;
    const sd = Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (w - 1));
    vol.push(sd * Math.sqrt(ppy));
    sharpe.push(sd > 0 ? (m * ppy) / (sd * Math.sqrt(ppy)) : null);
    if (other) {
      const ys = other.slice(k - w + 1, k + 1);
      const my = ys.reduce((a, b) => a + b, 0) / w;
      let num = 0, dx = 0, dy = 0;
      xs.forEach((x, i) => { num += (x - m) * (ys[i] - my); dx += (x - m) ** 2; dy += (ys[i] - my) ** 2; });
      corr.push(dx && dy ? num / Math.sqrt(dx * dy) : null);
    } else corr.push(null);
  }
  return { vol, sharpe, corr };
}

function StatTiles({ s }: { s: RiskStats }) {
  const p = pctFmt(2);
  const tiles = [
    { label: "TIME-WEIGHTED RETURN", value: s.totalReturn === null ? "—" : p(s.totalReturn), tone: s.totalReturn ?? 0, hint: "Ignores the timing of deposits" },
    { label: "ANNUALISED (CAGR)", value: s.cagr === null ? "—" : p(s.cagr), tone: s.cagr ?? 0, hint: s.cagr === null ? "Needs 6+ months" : `${s.years} years` },
    { label: "VOLATILITY", value: s.volatility === null ? "—" : `${(s.volatility * 100).toFixed(1)}%`, tone: 0, hint: "Annualised std. deviation" },
    { label: "SHARPE RATIO", value: s.sharpe === null ? "—" : s.sharpe.toFixed(2), tone: 0, hint: "Return per unit of risk (rf = 0)" },
    { label: "MAX DRAWDOWN", value: s.maxDrawdown === null ? "—" : p(s.maxDrawdown), tone: -1, hint: "Largest peak-to-trough fall" },
    { label: "BETA VS S&P 500", value: s.beta === null ? "—" : s.beta.toFixed(2), tone: 0, hint: "1.00 = moves with the market" },
    { label: "BEST DAY", value: s.best.r === null ? "—" : p(s.best.r), tone: 1, hint: s.best.t ? new Date(s.best.t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "" },
    { label: "WORST DAY", value: s.worst.r === null ? "—" : p(s.worst.r), tone: -1, hint: s.worst.t ? new Date(s.worst.t).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" }) : "" },
  ];
  return (
    <section className="stat-tiles" aria-label="Risk statistics">
      {tiles.map((t) => (
        <div key={t.label} className="stat-tile">
          <span className="label">{t.label}</span>
          <b className={t.tone > 0 && t.value !== "—" ? "up" : t.tone < 0 && t.value !== "—" ? "down" : ""}>{t.value}</b>
          <small>{t.hint}</small>
        </div>
      ))}
    </section>
  );
}

export function Analytics() {
  const { currency, setCurrency, hidden, navigate, dataVersion } = useApp();
  const desktop = useDesktop();
  const vh = useViewportHeight();
  const { data: pf } = usePortfolio();
  const [range, setRange] = useState<Range>("1Y");
  const [data, setData] = useState<A | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [benchOn, setBenchOn] = useState<Record<string, boolean>>({ "^GSPC": true, URTH: false, "BTC-USD": true });
  const [logScale, setLogScale] = useState(false);
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [hover2, setHover2] = useState<number | null>(null);
  const [hover3, setHover3] = useState<number | null>(null);
  useEffect(() => { api.transactions().then(setTxs).catch(() => setTxs([])); }, [dataVersion]);

  useEffect(() => {
    setData(null); setErr(null);
    api.analytics(range).then(setData).catch(setErr);
  }, [range, dataVersion]);

  const c = currency === "EUR" ? "eur" : "usd";
  const fmtMoney = (v: number) => (hidden ? "••••" : money(v, currency, { decimals: 0 }));
  const axisMoney = (v: number) => (hidden ? "" : compact(v, currency));
  const xFmt = (t: number) => new Date(t).toLocaleDateString("en-US", range === "ALL" || range === "1Y" ? { month: "short", year: "2-digit" } : { month: "short", day: "numeric" });

  const charts = useMemo(() => {
    if (!data || data.empty) return null;
    const value = data.value[c], invested = data.invested[c], twr = data.twr[c], dd = data.drawdown[c];
    const top: MSeries[] = [
      { name: "Value", values: value, color: "#f5f5f7", kind: "area", width: 1.8, fmt: fmtMoney },
      { name: "Net invested", values: invested, color: "#8e8e93", kind: "step", dash: "4 4", width: 1.4, fmt: fmtMoney },
    ];
    const ret: MSeries[] = [
      { name: "Portfolio", values: twr, color: "#f5f5f7", width: 2.2, fmt: pctFmt(2) },
      ...data.benchmarks.filter((b) => benchOn[b.symbol]).map((b) => ({
        name: b.name, values: b[c], color: BENCH_COLORS[b.symbol] ?? "#a1a1a6", width: 1.4, fmt: pctFmt(2),
      })),
    ];
    const ddS: MSeries[] = [{ name: "Drawdown", values: dd, color: "#ff453a", kind: "area", width: 1.4, fmt: pctFmt(2) }];
    return { value, invested, twr, dd, top, ret, ddS };
  }, [data, c, benchOn, hidden]); // eslint-disable-line react-hooks/exhaustive-deps

  const rangeSeg = <Segmented size="sm" className={desktop ? "" : "range-full"} value={range} onChange={setRange} options={RANGES.map((r) => ({ value: r, label: r }))} />;
  const head = (
    <>
      <header className="page-head">
        <div className="head-title"><h1 className="title-sm">Portfolio</h1></div>
        <div className="head-actions">
          {desktop && <ViewSwitch value="analytics" />}
          {desktop && rangeSeg}
          <Segmented className="cur-seg" value={currency} onChange={setCurrency} options={[{ value: "EUR", label: desktop ? "€ EUR" : "€" }, { value: "USD", label: desktop ? "$ USD" : "$" }]} />
        </div>
      </header>
      {!desktop && <ViewSwitch value="analytics" />}
      {!desktop && rangeSeg}
    </>
  );

  if (err) return <div className="page">{head}<ErrorNote error={err} /></div>;
  if (!data) return <div className="page">{head}<div className="center"><Spinner /></div></div>;
  if (data.empty || !charts) return <div className="page">{head}<Card><Empty>Add a few transactions to see analytics.</Empty></Card></div>;

  const h = hover ?? data.t.length - 1;
  const stats = data.stats[c];
  const gain = charts.value[h] - charts.invested[h];
  const heldAssets = data.assets.filter((a) => a.held);

  return (
    <div className="page analytics">
      {head}
      <StatTiles s={stats} />

      <Card className="perf-card" title={<>PERFORMANCE · {range}</>} action={
        <label className="check small"><input type="checkbox" checked={logScale} onChange={(e) => setLogScale(e.target.checked)} /> log scale</label>
      }>
        <Legend items={[
          { key: "v", name: "Value", color: "#f5f5f7", value: fmtMoney(charts.value[h]) },
          { key: "i", name: "Net invested", color: "#8e8e93", value: fmtMoney(charts.invested[h]), dash: true },
          { key: "g", name: gain >= 0 ? "Gain" : "Loss", color: gain >= 0 ? "#32d74b" : "#ff453a", value: hidden ? "••••" : money(gain, currency, { decimals: 0, sign: true }) },
        ]} />
        <MultiChart
          t={data.t} series={charts.top} height={desktop ? fit(vh * 0.34, 240, 440) : 190} hover={hover} onHover={setHover}
          bands={[{ upper: charts.value, lower: charts.invested, color: "rgba(50,215,75,.16)", colorNeg: "rgba(255,69,58,.2)" }]}
          yFmt={axisMoney} xFmt={xFmt} showX={false} logScale={logScale}
        />
        <div className="mc-sep" />
        <Legend
          items={[
            { key: "p", name: "Portfolio", color: "#f5f5f7", value: pctFmt(2)(charts.twr[h]) },
            ...data.benchmarks.map((b) => ({
              key: b.symbol, name: b.name, color: BENCH_COLORS[b.symbol] ?? "#a1a1a6", on: !!benchOn[b.symbol],
              value: benchOn[b.symbol] && b[c][h] !== null ? pctFmt(2)(b[c][h] as number) : undefined,
            })),
          ]}
          onToggle={(k) => k !== "p" && setBenchOn((s) => ({ ...s, [k]: !s[k] }))}
        />
        <MultiChart t={data.t} series={charts.ret} height={desktop ? fit(vh * 0.26, 190, 340) : 160} hover={hover} onHover={setHover} yFmt={axisPct} xFmt={xFmt} zero showX={false} />
        <div className="mc-sep" />
        <MultiChart
          t={data.t} series={charts.ddS} height={desktop ? fit(vh * 0.14, 110, 190) : 90} hover={hover} onHover={setHover} yFmt={axisPct} xFmt={xFmt}
          title={<span className="label">DRAWDOWN · <span className="down">{pctFmt(2)(charts.dd[h])}</span></span>}
        />
      </Card>

      <div className="grid-2">
        <Card title="HOLDINGS MAP · size = value, colour = today">
          {pf && pf.holdings.length ? (
            <Treemap
              height={desktop ? fit(vh * 0.38, 300, 480) : 240}
              onPick={(s) => navigate(`asset/${encodeURIComponent(s)}`)}
              items={pf.holdings.map((x) => ({
                symbol: x.symbol, name: x.name, changePct: x.changePct,
                value: x.value.usd, sub: hidden ? "••••" : compact(currency === "EUR" ? x.value.eur : x.value.usd, currency),
              }))}
            />
          ) : <Spinner />}
        </Card>
        <Card title={`RISK VS RETURN · ${range}`}>
          <RiskScatter
            height={desktop ? fit(vh * 0.38, 300, 480) : 240}
            points={[
              ...heldAssets.map((a) => ({ label: ticker(a.symbol).split(".")[0], vol: a.vol ?? NaN, ret: a.ret[c] ?? NaN, weight: a.weight ?? 0 })),
              ...(stats.volatility !== null && stats.totalReturn !== null ? [{ label: "Portfolio", vol: stats.volatility, ret: stats.totalReturn, weight: 0, highlight: true }] : []),
            ]}
          />
          <p className="hint">Bubble size is the position's weight. Up and to the left is the sweet spot: more return for less risk.</p>
        </Card>
      </div>

      <div className="grid-2">
        <Card title={`CONTRIBUTION TO P/L · ${range}`}>
          <Waterfall
            height={desktop ? fit(vh * 0.34, 260, 420) : 220}
            fmt={(v) => (hidden ? "••" : compact(v, currency))}
            items={data.assets.filter((a) => a.contrib[c] !== null && Math.abs(a.contrib[c]!) > 0.005).map((a) => ({ label: ticker(a.symbol).split(".")[0], v: a.contrib[c]! }))}
          />
          <p className="hint">Profit or loss each asset added in this period, after deposits and withdrawals.</p>
        </Card>
        <Card title={`CORRELATION · daily returns`}>
          {data.corr.symbols.length > 1 ? (
            <>
              <CorrMatrix symbols={data.corr.symbols} matrix={data.corr.matrix} />
              <p className="hint"><span className="sw blue" /> move together <span className="sw orange" /> move opposite. Low numbers mean better diversification.</p>
            </>
          ) : <p className="muted small">Hold at least two assets to compare.</p>}
        </Card>
      </div>

      <CurrencyEffect data={data} c={c} hover={hover2} setHover={setHover2} xFmt={xFmt} fmtMoney={fmtMoney} axisMoney={axisMoney} />

      <RollingRisk data={data} c={c} hover={hover3} setHover={setHover3} xFmt={xFmt} desktop={desktop} />

      <div className="grid-2">
        <Card title="DAILY P/L CALENDAR">
          {range === "ALL" ? <p className="muted small">Pick 1M, 3M or 1Y to see individual days.</p> : (
            <PnlCalendar
              days={data.t.map((t, k) => ({ t, v: data.pnl[c][k] })).slice(1)}
              fmt={(v) => (hidden ? "••••" : money(v, currency, { decimals: 0, sign: true }))}
            />
          )}
        </Card>
        <Card title="WHERE YOUR MONEY WENT · all time">
          {!txs || !pf ? <Spinner /> : (
            <Sankey
              height={desktop ? fit(vh * 0.4, 320, 480) : 280}
              fmt={(v) => (hidden ? "••••" : compact(v, currency))}
              assets={sankeyRows(txs, pf.holdings, c)}
            />
          )}
          <p className="hint">Money you put in plus gains on the left, each asset in the middle, and where it is now on the right.</p>
        </Card>
      </div>

      <Card title="MONTHLY RETURNS · time-weighted">
        <MonthlyHeatmap rows={data.monthly.map((r) => ({ y: r.y, m: r.m, v: r[c] }))} />
      </Card>
    </div>
  );
}

type C = "usd" | "eur";
type Loaded = Extract<A, { empty: false }>;

function sankeyRows(txs: Tx[], holdings: { symbol: string; value: { usd: number; eur: number } }[], c: C) {
  const by = new Map<string, { invested: number; sold: number }>();
  for (const t of txs) {
    const r = c === "usd" ? t.rate_usd : t.rate_eur;
    const row = by.get(t.symbol) ?? { invested: 0, sold: 0 };
    if (t.type === "buy") row.invested += (t.quantity * t.price + t.fee) * r;
    else if (t.type === "transfer_in") row.invested += t.quantity * t.price * r;
    else if (t.type === "sell") row.sold += (t.quantity * t.price - t.fee) * r;
    else row.sold += t.quantity * t.price * r;
    by.set(t.symbol, row);
  }
  return [...by.entries()].map(([sym, v]) => ({
    label: ticker(sym).split(".")[0], invested: v.invested, sold: v.sold,
    value: holdings.find((h) => h.symbol === sym)?.value[c] ?? 0,
  }));
}

function CurrencyEffect({ data, c, hover, setHover, xFmt, fmtMoney, axisMoney }: {
  data: Loaded; c: C; hover: number | null; setHover: (i: number | null) => void;
  xFmt: (t: number) => string; fmtMoney: (v: number) => string; axisMoney: (v: number) => string;
}) {
  const fx = data.fxEffect[c], pr = data.priceEffect[c];
  const total = fx.map((v, k) => v + pr[k]);
  const h = hover ?? total.length - 1;
  const home = c === "eur" ? "euro" : "dollar";
  const fxNow = fx[fx.length - 1];
  const foreign = data.fxByCurrency.filter((x) => Math.abs(x[c] ?? 0) > 0.5);
  return (
    <Card title={`CURRENCY EFFECT · in ${c.toUpperCase()}`}>
      <Legend items={[
        { key: "t", name: "Total P/L", color: "#f5f5f7", value: fmtMoney(total[h]) },
        { key: "p", name: "From prices", color: "#32d74b", value: fmtMoney(pr[h]) },
        { key: "f", name: "From currency", color: "#0a84ff", value: fmtMoney(fx[h]) },
      ]} />
      <MultiChart
        t={data.t} height={200} hover={hover} onHover={setHover} zero yFmt={axisMoney} xFmt={xFmt}
        bands={[{ upper: total, lower: pr, color: "rgba(10,132,255,.22)", colorNeg: "rgba(10,132,255,.22)" }]}
        series={[
          { name: "Total P/L", values: total, color: "#f5f5f7", width: 2, fmt: fmtMoney },
          { name: "From prices", values: pr, color: "#32d74b", width: 1.4, fmt: fmtMoney },
          { name: "From currency", values: fx, color: "#0a84ff", width: 1.4, dash: "4 3", fmt: fmtMoney },
        ]}
      />
      <div className="fx-chips">
        {foreign.length === 0 ? <span className="muted small">All your assets are priced in {c.toUpperCase()}, so exchange rates had no effect in this view.</span> :
          foreign.map((x) => (
            <span key={x.currency} className="fx-chip">
              <b>{x.currency} assets</b>
              <span className={(x[c] ?? 0) >= 0 ? "up" : "down"}>{fmtMoney(x[c] ?? 0)}</span>
            </span>
          ))}
      </div>
      <p className="hint">
        {Math.abs(fxNow) < 1 ? "Exchange rates barely moved your result in this period." :
          fxNow < 0 ? `Exchange rates cost you ${fmtMoney(-fxNow)} in this period: your foreign assets are worth less in ${home}s than their own price change suggests.`
          : `Exchange rates added ${fmtMoney(fxNow)} in this period: a stronger foreign currency lifted your result in ${home}s.`}
        {" "}The blue band is the gap between your total result and the price-only result.
      </p>
    </Card>
  );
}

function RollingRisk({ data, c, hover, setHover, xFmt, desktop }: {
  data: Loaded; c: C; hover: number | null; setHover: (i: number | null) => void; xFmt: (t: number) => string; desktop: boolean;
}) {
  const n = data.t.length;
  const years = (data.t[n - 1] - data.t[0]) / (365.25 * 86_400_000) || 1;
  const ppy = (n - 1) / years;
  const w = n > 200 ? 90 : n > 60 ? 30 : Math.max(5, Math.floor(n / 4));
  const btc = data.benchmarks.find((b) => b.symbol === "BTC-USD");
  const spx = data.benchmarks.find((b) => b.symbol === "^GSPC");
  const toRet = (xs: (number | null)[]) => xs.map((x, k) => (k && x !== null && xs[k - 1] !== null ? (1 + x) / (1 + (xs[k - 1] as number)) - 1 : 0));
  const r = rolling(data.ret[c], w, ppy, btc ? toRet(btc[c]) : undefined);
  const rs = spx ? rolling(data.ret[c], w, ppy, toRet(spx[c])).corr : null;
  const h = hover ?? n - 1;
  const f2 = (v: number | null) => (v === null ? "—" : v.toFixed(2));
  const pct = (v: number) => `${(v * 100).toFixed(0)}%`;
  return (
    <Card title={`ROLLING RISK · ${w}-period window`}>
      <Legend items={[
        { key: "v", name: "Volatility", color: "#ff9f0a", value: r.vol[h] === null ? "—" : `${((r.vol[h] as number) * 100).toFixed(1)}%` },
        { key: "s", name: "Sharpe", color: "#64d2ff", value: f2(r.sharpe[h]) },
        ...(btc ? [{ key: "b", name: "Corr. Bitcoin", color: "#bf5af2", value: f2(r.corr[h]) }] : []),
        ...(rs ? [{ key: "x", name: "Corr. S&P 500", color: "#ff375f", value: f2(rs[h]) }] : []),
      ]} />
      <MultiChart t={data.t} height={desktop ? 130 : 110} hover={hover} onHover={setHover} xFmt={xFmt} showX={false} yFmt={pct}
        series={[{ name: "Volatility", values: r.vol, color: "#ff9f0a", kind: "area", width: 1.5, fmt: (v) => `${(v * 100).toFixed(1)}%` }]} />
      <div className="mc-sep" />
      <MultiChart t={data.t} height={desktop ? 110 : 90} hover={hover} onHover={setHover} xFmt={xFmt} showX={false} zero yFmt={(v) => v.toFixed(1)}
        guides={[{ v: 1, label: "good ≥ 1", color: "#48484d" }]}
        series={[{ name: "Sharpe", values: r.sharpe, color: "#64d2ff", width: 1.5, fmt: (v) => v.toFixed(2) }]} />
      <div className="mc-sep" />
      <MultiChart t={data.t} height={desktop ? 110 : 90} hover={hover} onHover={setHover} xFmt={xFmt} zero yDomain={[-1, 1]} yFmt={(v) => v.toFixed(1)}
        series={[
          ...(btc ? [{ name: "Corr. Bitcoin", values: r.corr, color: "#bf5af2", width: 1.5, fmt: (v: number) => v.toFixed(2) }] : []),
          ...(rs ? [{ name: "Corr. S&P 500", values: rs, color: "#ff375f", width: 1.5, fmt: (v: number) => v.toFixed(2) }] : []),
        ]} />
      <p className="hint">Is your portfolio getting riskier? Volatility is how much it swings per year; Sharpe is return per unit of that risk; correlation near +1 means you move in lockstep with that market.</p>
    </Card>
  );
}
