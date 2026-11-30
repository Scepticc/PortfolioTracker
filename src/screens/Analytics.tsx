import { useEffect, useMemo, useState } from "react";
import { api, type Analytics as A, type Range, type RiskStats } from "../api";
import { useApp } from "../context";
import { compact, money, ticker } from "../format";
import { Legend, MultiChart, type MSeries } from "../components/MultiChart";
import { CorrMatrix, MonthlyHeatmap, RiskScatter, Treemap, Waterfall } from "../components/Viz";
import { Card, Empty, ErrorNote, Segmented, Spinner } from "../components/ui";
import { usePortfolio } from "./Portfolio";
import { useDesktop } from "../hooks";

const RANGES: Range[] = ["1M", "3M", "1Y", "ALL"];
const BENCH_COLORS: Record<string, string> = { "^GSPC": "#ff9f0a", URTH: "#0a84ff", "BTC-USD": "#bf5af2" };
const pctFmt = (d = 2) => (v: number) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`;
const axisPct = (v: number) => `${(v * 100).toFixed(Math.abs(v) < 0.1 && v !== 0 ? 1 : 0)}%`;

export function ViewSwitch({ value }: { value: "overview" | "analytics" }) {
  const { navigate } = useApp();
  return (
    <Segmented
      className="view-switch" value={value}
      onChange={(v) => navigate(v === "overview" ? "portfolio" : "analytics")}
      options={[{ value: "overview", label: "Overview" }, { value: "analytics", label: "Analytics" }]}
    />
  );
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
  const { data: pf } = usePortfolio();
  const [range, setRange] = useState<Range>("1Y");
  const [data, setData] = useState<A | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [benchOn, setBenchOn] = useState<Record<string, boolean>>({ "^GSPC": true, URTH: false, "BTC-USD": true });
  const [logScale, setLogScale] = useState(false);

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
          t={data.t} series={charts.top} height={desktop ? 240 : 190} hover={hover} onHover={setHover}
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
        <MultiChart t={data.t} series={charts.ret} height={desktop ? 190 : 160} hover={hover} onHover={setHover} yFmt={axisPct} xFmt={xFmt} zero showX={false} />
        <div className="mc-sep" />
        <MultiChart
          t={data.t} series={charts.ddS} height={desktop ? 110 : 90} hover={hover} onHover={setHover} yFmt={axisPct} xFmt={xFmt}
          title={<span className="label">DRAWDOWN · <span className="down">{pctFmt(2)(charts.dd[h])}</span></span>}
        />
      </Card>

      <div className="grid-2">
        <Card title="HOLDINGS MAP · size = value, colour = today">
          {pf && pf.holdings.length ? (
            <Treemap
              height={desktop ? 300 : 240}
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
            height={desktop ? 300 : 240}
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
            height={desktop ? 260 : 220}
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

      <Card title="MONTHLY RETURNS · time-weighted">
        <MonthlyHeatmap rows={data.monthly.map((r) => ({ y: r.y, m: r.m, v: r[c] }))} />
      </Card>
    </div>
  );
}
