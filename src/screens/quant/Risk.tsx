// Portfolio risk: VaR / expected shortfall, betas, risk contributions, worst periods, stress tests.
import { useMemo, useState } from "react";
import { align } from "../../quant/data";
import { covMatrix } from "../../quant/stats";
import { riskContributions } from "../../quant/optimize";
import { beta, correlation, rollingVaR, valueAtRisk, worstWindow } from "../../quant/risk";
import { MultiChart } from "../../components/MultiChart";
import { AssetIcon, Card, Empty, Segmented, Spinner } from "../../components/ui";
import { useApp } from "../../context";
import { money } from "../../format";
import { useDesktop } from "../../hooks";
import { num, pctS, tk, usePortfolioData } from "./shared";

const BENCH = ["^GSPC", "BTC-USD"];
const xFmt = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", year: "2-digit" });
const dFmt = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });

export function Risk() {
  const { currency, hidden } = useApp();
  const desktop = useDesktop();
  const { pd, list } = usePortfolioData(null, BENCH);
  const [conf, setConf] = useState<"0.95" | "0.99">("0.95");
  const [hover, setHover] = useState<number | null>(null);
  const [shock, setShock] = useState({ stock: -20, crypto: -40, fx: 0 });

  const calc = useMemo(() => {
    if (!pd || !pd.symbols.length || pd.t.length < 40) return null;
    const n = pd.r[0].length;
    const port = Array.from({ length: n }, (_, k) => pd.r.reduce((s, r, i) => s + pd.weights[i] * r[k], 0));
    const tr = pd.t.slice(1);
    const cov = covMatrix(pd.r);
    const rc = riskContributions(pd.weights, cov);
    const betas = BENCH.map((b) => {
      const s = pd.extra[b];
      if (!s) return { b, beta: null, corr: null };
      const al = align([tr, s.t], [port.map((_, i) => i), s.c], "intersect");
      if (al.t.length < 30) return { b, beta: null, corr: null };
      // al.px[0] holds indices into the portfolio returns; benchmark returns between consecutive common days
      const idx = al.px[0], bc = al.px[1];
      const rp: number[] = [], rb: number[] = [];
      for (let k = 1; k < idx.length; k++) {
        let g = 1;
        for (let j = idx[k - 1] + 1; j <= idx[k]; j++) g *= 1 + port[j];
        rp.push(g - 1); rb.push(bc[k] / bc[k - 1] - 1);
      }
      return { b, beta: beta(rp, rb), corr: correlation(rp, rb) };
    });
    const eq = [1];
    port.forEach((r) => eq.push(eq[eq.length - 1] * (1 + r)));
    return {
      port, tr, rc, betas, eq,
      v95: valueAtRisk(port, 0.95), v99: valueAtRisk(port, 0.99),
      worst: [["Day", 1], ["Week", 5], ["Month", 21], ["Quarter", 63]].map(([l, w]) => ({ l: l as string, ...worstWindow(port, tr, w as number) })),
      roll: rollingVaR(port, 60, Number(conf)),
    };
  }, [pd, conf]);

  if (!pd) return <div className="center pad"><Spinner /></div>;
  if (!pd.symbols.length) return <Empty>Add holdings to see portfolio risk.</Empty>;
  if (!calc) return <Empty>Not enough price history yet.</Empty>;

  const V = pd.valueDisplay;
  const m = (v: number) => money(v, currency, { decimals: 0, hidden });
  const v = conf === "0.95" ? calc.v95 : calc.v99;
  const types = pd.symbols.map((s) => list?.find((a) => a.symbol === s)?.type ?? "stock");
  const curs = pd.symbols.map((s) => list?.find((a) => a.symbol === s)?.currency ?? "USD");
  const homeCur = currency;
  const impact = pd.symbols.map((_, i) => {
    const px = types[i] === "crypto" ? shock.crypto : shock.stock;
    const fx = curs[i] !== homeCur ? shock.fx : 0; // USD move vs EUR (or vice versa)
    return pd.weights[i] * V * ((1 + px / 100) * (1 + fx / 100) - 1);
  });
  const totalImpact = impact.reduce((a, b) => a + b, 0);
  const order = pd.symbols.map((_, i) => i).sort((a, b) => calc.rc[b] - calc.rc[a]);
  const otherCur = currency === "EUR" ? "USD" : "EUR";

  return (
    <div className="ql-risk">
      <div className="kpis ql-kpis">
        <div className="kpi kpi-down"><span className="label">1-day VaR {conf === "0.95" ? "95" : "99"}%</span><b>{m(v.hist * V)}</b><span>{pctS(-v.hist)} · param {pctS(-v.param)}</span></div>
        <div className="kpi kpi-down"><span className="label">Expected shortfall</span><b>{m(v.es * V)}</b><span>avg loss on the worst {conf === "0.95" ? "5" : "1"}% of days</span></div>
        <div className="kpi kpi-down"><span className="label">10-day VaR</span><b>{m(v.hist * Math.sqrt(10) * V)}</b><span>{pctS(-v.hist * Math.sqrt(10))} (√10 scaling)</span></div>
        {calc.betas.map((b) => (
          <div key={b.b} className="kpi kpi-neutral"><span className="label">Beta to {b.b === "^GSPC" ? "S&P 500" : "Bitcoin"}</span><b>{num(b.beta)}</b><span>correlation {num(b.corr)}</span></div>
        ))}
      </div>

      <div className="ql-split">
        <Card className="chart-card" title="ROLLING 60-DAY VaR & DAILY RETURNS" action={<Segmented size="sm" value={conf} onChange={setConf} options={[{ value: "0.95", label: "95%" }, { value: "0.99", label: "99%" }]} />}>
          <MultiChart t={calc.tr} height={desktop ? 240 : 170} hover={hover} onHover={setHover} xFmt={xFmt} yFmt={(x) => `${(x * 100).toFixed(1)}%`} zero
            series={[
              { name: "Daily return", values: calc.port, color: "#32d74b", colorNeg: "#ff453a", kind: "bars", fmt: (x) => pctS(x, 2) },
              { name: "−VaR", values: calc.roll.map((x) => (x === null ? null : -x)), color: "#ff9f0a", width: 2, fmt: (x) => pctS(x, 2) },
            ]} />
          <p className="hint">Bars that dip below the orange line are VaR breaches; at {conf === "0.95" ? "95" : "99"}% you'd expect about {conf === "0.95" ? "1 in 20" : "1 in 100"} days.</p>
        </Card>
        <Card title="WORST PERIODS (2 YEARS)">
          <table className="ql-metrics">
            <tbody>{calc.worst.map((w) => (
              <tr key={w.l}><td>Worst {w.l.toLowerCase()}</td><td className="num down"><b>{pctS(w.ret)}</b></td><td className="num down">{m(w.ret * V)}</td><td className="num muted small">{w.at ? dFmt(w.at) : ""}</td></tr>
            ))}</tbody>
          </table>
          <p className="hint">Replayed with today's weights in {currency}.</p>
        </Card>
      </div>

      <div className="ql-split">
        <Card className="table-card" title="WHERE YOUR RISK COMES FROM">
          <div className="ql-scroll">
            <table className="ql-table">
              <thead><tr><th>Asset</th><th className="num">Weight</th><th>Risk share</th><th className="num">Risk %</th></tr></thead>
              <tbody>{order.map((i) => (
                <tr key={pd.symbols[i]}>
                  <td><span className="ql-asset"><AssetIcon symbol={pd.symbols[i]} size={24} /><b>{tk(pd.symbols[i])}</b></span></td>
                  <td className="num">{(pd.weights[i] * 100).toFixed(1)}%</td>
                  <td className="ql-barcell"><span className="ql-bar now" style={{ width: `${pd.weights[i] * 100}%` }} /><span className="ql-bar tg" style={{ width: `${Math.max(0, calc.rc[i]) * 100}%`, background: calc.rc[i] > pd.weights[i] * 1.2 ? "#ff453a" : "#0a84ff" }} /></td>
                  <td className={`num ${calc.rc[i] > pd.weights[i] * 1.2 ? "down" : ""}`}><b>{(calc.rc[i] * 100).toFixed(1)}%</b></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
          <p className="hint pad-x">Red: the asset adds more risk than its weight suggests (volatile or highly correlated with the rest).</p>
        </Card>
        <Card title="STRESS TEST">
          <div className="stack">
            <label className="ql-slider"><span>Stocks & ETFs <b>{shock.stock > 0 ? "+" : ""}{shock.stock}%</b></span>
              <input type="range" min={-60} max={30} step={5} value={shock.stock} onChange={(e) => setShock((s) => ({ ...s, stock: Number(e.target.value) }))} /></label>
            <label className="ql-slider"><span>Crypto <b>{shock.crypto > 0 ? "+" : ""}{shock.crypto}%</b></span>
              <input type="range" min={-90} max={100} step={5} value={shock.crypto} onChange={(e) => setShock((s) => ({ ...s, crypto: Number(e.target.value) }))} /></label>
            <label className="ql-slider"><span>{otherCur} vs {currency} <b>{shock.fx > 0 ? "+" : ""}{shock.fx}%</b></span>
              <input type="range" min={-20} max={20} step={1} value={shock.fx} onChange={(e) => setShock((s) => ({ ...s, fx: Number(e.target.value) }))} /></label>
            <div className="seg seg-sm ql-presets">
              <button onClick={() => setShock({ stock: -34, crypto: -50, fx: 3 })}>Covid crash</button>
              <button onClick={() => setShock({ stock: -25, crypto: -75, fx: 10 })}>2022 bear</button>
              <button onClick={() => setShock({ stock: -50, crypto: -80, fx: 8 })}>2008-style</button>
              <button onClick={() => setShock({ stock: -10, crypto: -25, fx: -5 })}>Correction</button>
            </div>
            <div className={`ql-impact ${totalImpact >= 0 ? "up" : "down"}`}>
              <span className="label">PORTFOLIO IMPACT</span>
              <b>{totalImpact >= 0 ? "+" : "−"}{m(Math.abs(totalImpact))}</b>
              <span>{pctS(totalImpact / (V || 1))} → {m(V + totalImpact)}</span>
            </div>
          </div>
        </Card>
      </div>
      <p className="hint pad-x">Historical simulation on 2 years of daily returns, today's weights, in {currency}. Risk numbers describe the past, not a guarantee.</p>
    </div>
  );
}

