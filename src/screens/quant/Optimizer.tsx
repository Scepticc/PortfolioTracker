// Portfolio optimiser: efficient frontier, max-Sharpe / min-vol / risk-parity mixes, trades to get there.
import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { capWeights, frontier, maxSharpe, minVol, model, portStats, randomPortfolios, riskParity, type PortStats } from "../../quant/optimize";
import { AssetIcon, Card, Empty, Segmented, Spinner } from "../../components/ui";
import { useApp } from "../../context";
import { money } from "../../format";
import { num, pctS, tk, usePortfolioData } from "./shared";

type Mix = "current" | "sharpe" | "minvol" | "parity" | "equal";
const MIX: Record<Mix, { label: string; color: string; blurb: string }> = {
  current: { label: "Current", color: "#f5f5f7", blurb: "What you hold today." },
  sharpe: { label: "Max Sharpe", color: "#32d74b", blurb: "Best historical return per unit of risk (the tangency portfolio)." },
  minvol: { label: "Min volatility", color: "#0a84ff", blurb: "The calmest mix the data allows." },
  parity: { label: "Risk parity", color: "#bf5af2", blurb: "Every asset contributes the same amount of risk. Doesn't rely on return estimates." },
  equal: { label: "Equal weight", color: "#ff9f0a", blurb: "1/N: naive but famously hard to beat." },
};

function useW() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

function Frontier({ cloud, front, marks, height = 300 }: {
  cloud: PortStats[]; front: PortStats[]; marks: { id: Mix; s: PortStats }[]; height?: number;
}) {
  const [ref, W] = useW();
  const all = [...cloud, ...marks.map((m) => m.s)];
  const padL = 44, padR = 12, padT = 12, padB = 28;
  const v0 = Math.min(...all.map((p) => p.vol)) * 0.9, v1 = Math.max(...all.map((p) => p.vol)) * 1.05;
  let r0 = Math.min(...all.map((p) => p.ret)), r1 = Math.max(...all.map((p) => p.ret));
  const pad = (r1 - r0) * 0.1 || 0.05; r0 -= pad; r1 += pad;
  const x = (v: number) => padL + ((v - v0) / (v1 - v0 || 1)) * (W - padL - padR);
  const y = (r: number) => padT + (1 - (r - r0) / (r1 - r0 || 1)) * (height - padT - padB);
  const sh = cloud.map((p) => p.sharpe), s0 = Math.min(...sh), s1 = Math.max(...sh);
  const xt = [0, 1, 2, 3].map((i) => v0 + ((v1 - v0) * i) / 3), yt = [0, 1, 2, 3].map((i) => r0 + ((r1 - r0) * i) / 3);
  return (
    <div ref={ref} className="scatter">
      <svg width={W} height={height} role="img" aria-label="Efficient frontier">
        {xt.map((v) => <g key={`x${v}`}><line x1={x(v)} x2={x(v)} y1={padT} y2={height - padB} className="mc-grid" /><text x={x(v)} y={height - 10} textAnchor="middle" className="mc-axis">{(v * 100).toFixed(0)}%</text></g>)}
        {yt.map((v) => <g key={`y${v}`}><line x1={padL} x2={W - padR} y1={y(v)} y2={y(v)} className="mc-grid" /><text x={padL - 6} y={y(v) + 3} textAnchor="end" className="mc-axis">{(v * 100).toFixed(0)}%</text></g>)}
        {cloud.map((p, i) => {
          const a = (p.sharpe - s0) / (s1 - s0 || 1);
          return <circle key={i} cx={x(p.vol)} cy={y(p.ret)} r={1.8} fill={`hsla(${210 - a * 90},80%,60%,.45)`} />;
        })}
        <polyline points={front.map((p) => `${x(p.vol)},${y(p.ret)}`).join(" ")} fill="none" stroke="#f5f5f7" strokeWidth={1.5} strokeDasharray="5 3" opacity={0.8} />
        {marks.map((m) => (
          <g key={m.id}>
            <title>{`${MIX[m.id].label}: return ${pctS(m.s.ret)}, volatility ${(m.s.vol * 100).toFixed(1)}%, Sharpe ${m.s.sharpe.toFixed(2)}`}</title>
            <circle cx={x(m.s.vol)} cy={y(m.s.ret)} r={m.id === "current" ? 7 : 6} fill={m.id === "current" ? "none" : MIX[m.id].color} stroke={MIX[m.id].color} strokeWidth={2.5} />
            <text x={x(m.s.vol) + 9} y={y(m.s.ret) + 4} className="sc-label hl">{MIX[m.id].label}</text>
          </g>
        ))}
        <text x={W - padR} y={height - 1} textAnchor="end" className="mc-axis">volatility →</text>
        <text x={padL} y={padT - 2} className="mc-axis">↑ expected return (historical)</text>
      </svg>
    </div>
  );
}

export function Optimizer() {
  const { currency, hidden } = useApp();
  const { pd } = usePortfolioData(null);
  const [cap, setCap] = useState(40);
  const [mix, setMix] = useState<Mix>("sharpe");
  const [rf, setRf] = useState(2);

  const calc = useMemo(() => {
    if (!pd || pd.symbols.length < 2 || pd.t.length < 60) return null;
    const m = model(pd.r, pd.ppy, rf / 100);
    const c = Math.max(cap / 100, 1 / pd.symbols.length + 1e-6);
    const cloud = randomPortfolios(m, 2500, c);
    const w: Record<Mix, number[]> = {
      current: pd.weights,
      sharpe: maxSharpe(m, cloud, c),
      minvol: minVol(m, cloud, c),
      parity: capWeights(riskParity(m), c),
      equal: pd.symbols.map(() => 1 / pd.symbols.length),
    };
    const stats = Object.fromEntries(Object.entries(w).map(([k, v]) => [k, portStats(v, m)])) as Record<Mix, PortStats>;
    return { m, cloud: cloud.map((p) => p.s), front: frontier(cloud.map((p) => p.s)), w, stats };
  }, [pd, cap, rf]);

  if (!pd) return <div className="center pad"><Spinner /></div>;
  if (pd.symbols.length < 2) return <Empty>The optimiser needs at least two holdings with price history.</Empty>;
  if (!calc) return <Empty>Not enough overlapping price history yet.</Empty>;

  const target = calc.w[mix];
  const fmtM = (v: number) => money(v, currency, { decimals: 0, hidden, sign: true });
  const order = pd.symbols.map((_, i) => i).sort((a, b) => pd.weights[b] - pd.weights[a]);

  return (
    <div className="ql-opt">
      <div className="ql-split">
        <Card className="chart-card" title="EFFICIENT FRONTIER · 2,500 RANDOM MIXES">
          <Frontier cloud={calc.cloud} front={calc.front} marks={(Object.keys(MIX) as Mix[]).map((id) => ({ id, s: calc.stats[id] }))} />
          <p className="hint">Each dot is a possible mix of your holdings, coloured by Sharpe. The dashed line is the best return for each level of risk.</p>
        </Card>
        <Card title="SETTINGS">
          <div className="stack">
            <label className="ql-slider"><span>Max weight per asset <b>{cap}%</b></span>
              <input type="range" min={10} max={100} step={5} value={cap} onChange={(e) => setCap(Number(e.target.value))} /></label>
            <label className="ql-slider"><span>Risk-free rate <b>{rf}%</b></span>
              <input type="range" min={0} max={5} step={0.5} value={rf} onChange={(e) => setRf(Number(e.target.value))} /></label>
            <table className="ql-metrics">
              <thead><tr><th>Mix</th><th className="num">Return</th><th className="num">Vol</th><th className="num">Sharpe</th></tr></thead>
              <tbody>{(Object.keys(MIX) as Mix[]).map((id) => (
                <tr key={id} className={`clickable ${mix === id ? "on" : ""}`} onClick={() => id !== "current" && setMix(id)}>
                  <td><i className="ql-dot" style={{ background: MIX[id].color }} />{MIX[id].label}</td>
                  <td className="num">{pctS(calc.stats[id].ret)}</td>
                  <td className="num">{(calc.stats[id].vol * 100).toFixed(1)}%</td>
                  <td className="num"><b>{num(calc.stats[id].sharpe)}</b></td>
                </tr>
              ))}</tbody>
            </table>
          </div>
        </Card>
      </div>

      <Card className="table-card" title="TARGET WEIGHTS & TRADES" action={
        <Segmented size="sm" value={mix} onChange={setMix} options={(["sharpe", "minvol", "parity", "equal"] as Mix[]).map((m) => ({ value: m, label: MIX[m].label }))} />
      }>
        <p className="muted small pad-x">{MIX[mix].blurb}</p>
        <div className="ql-scroll">
          <table className="ql-table">
            <thead><tr><th>Asset</th><th className="num">Now</th><th>Target</th><th className="num">Target %</th><th className="num">Trade</th></tr></thead>
            <tbody>{order.map((i) => {
              const s = pd.symbols[i], now = pd.weights[i], tg = target[i], trade = (tg - now) * pd.valueDisplay;
              return (
                <tr key={s}>
                  <td><span className="ql-asset"><AssetIcon symbol={s} size={24} /><b>{tk(s)}</b></span></td>
                  <td className="num">{(now * 100).toFixed(1)}%</td>
                  <td className="ql-barcell"><span className="ql-bar now" style={{ width: `${now * 100}%` }} /><span className="ql-bar tg" style={{ width: `${tg * 100}%`, background: MIX[mix].color }} /></td>
                  <td className="num"><b>{(tg * 100).toFixed(1)}%</b></td>
                  <td className={`num ${Math.abs(trade) < 1 ? "muted" : trade > 0 ? "up" : "down"}`}>{Math.abs(trade) < 1 ? "—" : `${trade > 0 ? "Buy " : "Sell "}${fmtM(Math.abs(trade)).replace("+", "")}`}</td>
                </tr>
              );
            })}</tbody>
          </table>
        </div>
        <p className="hint pad-x">Based on 2 years of daily returns in {currency}. Historical means are noisy: treat max-Sharpe weights as a hint, risk parity and min-vol are more stable. Not advice.</p>
      </Card>
    </div>
  );
}
