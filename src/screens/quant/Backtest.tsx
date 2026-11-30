// Strategy backtester: equity vs buy & hold, trade list, parameter heatmap and out-of-sample test.
import { useEffect, useMemo, useState } from "react";
import { STRATEGIES, simulate, sweep, type Result } from "../../quant/backtest";
import { drawdowns } from "../../quant/stats";
import { MultiChart } from "../../components/MultiChart";
import { heat } from "../../components/Viz";
import { Card, Empty, Spinner } from "../../components/ui";
import { useDesktop } from "../../hooks";
import { num, pctS, tk, useHistories, useUniverse } from "./shared";

const xFmt = (t: number) => new Date(t).toLocaleDateString("en-US", { month: "short", year: "2-digit" });
const dFmt = (t: number) => new Date(t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" });

function Metrics({ r, label }: { r: Result; label?: string }) {
  const rows: [string, string, string][] = [
    ["Total return", pctS(r.m.totalReturn), pctS(r.bhm.totalReturn)],
    ["CAGR", pctS(r.m.cagr), pctS(r.bhm.cagr)],
    ["Volatility", `${(r.m.vol * 100).toFixed(1)}%`, `${(r.bhm.vol * 100).toFixed(1)}%`],
    ["Sharpe", num(r.m.sharpe), num(r.bhm.sharpe)],
    ["Sortino", num(r.m.sortino), num(r.bhm.sortino)],
    ["Max drawdown", pctS(r.m.maxDD), pctS(r.bhm.maxDD)],
    ["Calmar", num(r.m.calmar), num(r.bhm.calmar)],
  ];
  return (
    <table className="ql-metrics">
      <thead><tr><th>{label ?? ""}</th><th className="num">Strategy</th><th className="num">Buy & hold</th></tr></thead>
      <tbody>{rows.map(([k, a, b]) => <tr key={k}><td>{k}</td><td className="num"><b>{a}</b></td><td className="num muted">{b}</td></tr>)}</tbody>
    </table>
  );
}

export function Backtest() {
  const desktop = useDesktop();
  const { list } = useUniverse();
  const [symbol, setSymbol] = useState<string>("");
  const [sid, setSid] = useState("sma");
  const strat = STRATEGIES.find((s) => s.id === sid)!;
  const [params, setParams] = useState<Record<string, number>>({});
  const [fee, setFee] = useState(10);
  const [stop, setStop] = useState(0);
  const [hover, setHover] = useState<number | null>(null);
  const [showSweep, setShowSweep] = useState(false);

  useEffect(() => { if (!symbol && list?.length) setSymbol((list.find((a) => a.held) ?? list[0]).symbol); }, [list, symbol]);
  useEffect(() => { setParams(Object.fromEntries(strat.params.map((p) => [p.key, p.value]))); setShowSweep(false); }, [sid]); // eslint-disable-line react-hooks/exhaustive-deps

  const { data } = useHistories(symbol ? [symbol] : [], "2Y");
  const bars = symbol && data ? data[symbol] : null;
  const ready = bars && strat.params.every((p) => params[p.key] !== undefined);

  const res = useMemo(() => (ready ? simulate(bars, strat.positions(bars, params), { feeBps: fee, stopPct: stop || undefined }) : null), [bars, params, fee, stop, sid, ready]); // eslint-disable-line react-hooks/exhaustive-deps
  const sw = useMemo(() => (showSweep && ready ? sweep(bars, strat, params, { feeBps: fee, stopPct: stop || undefined }) : null), [showSweep, bars, params, fee, stop, sid, ready]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!list) return <div className="center pad"><Spinner /></div>;
  if (!list.length) return <Empty>Add assets to your watchlist or portfolio to backtest them.</Empty>;

  const t = bars?.t ?? [];
  const dd = res ? drawdowns(res.equity) : [];
  const ddBh = res ? drawdowns(res.bh) : [];
  const yPct = (v: number) => `${((v - 1) * 100).toFixed(0)}%`;

  return (
    <div className="ql-bt">
      <Card className="ql-controls">
        <div className="ql-row">
          <label>Asset
            <select value={symbol} onChange={(e) => setSymbol(e.target.value)}>
              {list.map((a) => <option key={a.symbol} value={a.symbol}>{tk(a.symbol)} · {a.name}</option>)}
            </select>
          </label>
          <label>Strategy
            <select value={sid} onChange={(e) => setSid(e.target.value)}>
              {STRATEGIES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </select>
          </label>
        </div>
        <p className="muted small">{strat.blurb}</p>
        <div className="ql-params">
          {strat.params.map((p) => (
            <label key={p.key} className="ql-slider">
              <span>{p.label} <b>{params[p.key]}</b></span>
              <input type="range" min={p.min} max={p.max} step={p.step} value={params[p.key] ?? p.value}
                onChange={(e) => setParams((x) => ({ ...x, [p.key]: Number(e.target.value) }))} />
            </label>
          ))}
          <label className="ql-slider"><span>Costs per trade <b>{fee} bps</b></span>
            <input type="range" min={0} max={50} step={5} value={fee} onChange={(e) => setFee(Number(e.target.value))} /></label>
          <label className="ql-slider"><span>Stop-loss <b>{stop ? `${stop}%` : "off"}</b></span>
            <input type="range" min={0} max={30} step={2.5} value={stop} onChange={(e) => setStop(Number(e.target.value))} /></label>
        </div>
      </Card>

      {!bars ? <div className="center pad"><Spinner /></div> : !res ? null : (
        <>
          <div className="kpis ql-kpis">
            <div className={`kpi ${res.m.totalReturn >= res.bhm.totalReturn ? "kpi-up" : "kpi-down"}`}><span className="label">Strategy</span><b>{pctS(res.m.totalReturn)}</b><span>vs {pctS(res.bhm.totalReturn)} hold</span></div>
            <div className="kpi kpi-neutral"><span className="label">Sharpe</span><b>{num(res.m.sharpe)}</b><span>hold {num(res.bhm.sharpe)}</span></div>
            <div className="kpi kpi-neutral"><span className="label">Max drawdown</span><b>{pctS(res.m.maxDD)}</b><span>hold {pctS(res.bhm.maxDD)}</span></div>
            <div className="kpi kpi-neutral"><span className="label">Trades</span><b>{res.stats.trades}</b><span>{res.stats.winRate === null ? "—" : `${(res.stats.winRate * 100).toFixed(0)}% winners`}</span></div>
            <div className="kpi kpi-neutral"><span className="label">Time invested</span><b>{(res.stats.exposure * 100).toFixed(0)}%</b><span>PF {num(res.stats.profitFactor)}</span></div>
          </div>

          <div className="ql-split">
            <Card className="chart-card" title={`EQUITY · ${tk(symbol)} · ${strat.name.toUpperCase()}`}>
              <MultiChart t={t} height={desktop ? 280 : 190} hover={hover} onHover={setHover} yFmt={yPct} xFmt={xFmt} showX={false}
                guides={[{ v: 1 }]}
                series={[
                  { name: "Strategy", values: res.equity, color: "#0a84ff", width: 2, fmt: yPct },
                  { name: "Buy & hold", values: res.bh, color: "#8e8e93", dash: "4 3", fmt: yPct },
                  { name: "In market", values: res.pos.map((p) => (p ? Math.min(...res.equity, ...res.bh) : null)), color: "rgba(10,132,255,.25)", kind: "step", width: 4, hideInTip: true },
                ]} />
              <MultiChart t={t} height={desktop ? 110 : 80} hover={hover} onHover={setHover} yFmt={(v) => `${(v * 100).toFixed(0)}%`} xFmt={xFmt} zero
                series={[
                  { name: "Drawdown", values: dd, color: "#ff453a", kind: "area", fmt: (v) => pctS(v) },
                  { name: "Hold DD", values: ddBh, color: "#8e8e93", dash: "3 3", fmt: (v) => pctS(v) },
                ]} />
            </Card>
            <Card title="METRICS (2 YEARS)"><Metrics r={res} />
              <div className="ql-mini">
                <span>Avg win <b className="up">{pctS(res.stats.avgWin)}</b></span>
                <span>Avg loss <b className="down">{pctS(res.stats.avgLoss)}</b></span>
              </div>
            </Card>
          </div>

          <div className="ql-split">
            <Card className="table-card" title={`TRADES · ${res.trades.length}`}>
              {res.trades.length === 0 ? <Empty>No trades in this period.</Empty> : (
                <div className="ql-scroll ql-trades">
                  <table className="ql-table">
                    <thead><tr><th>Entry</th><th>Exit</th><th className="num">Days</th><th className="num">Return</th></tr></thead>
                    <tbody>{[...res.trades].reverse().map((x, i) => (
                      <tr key={i}>
                        <td>{dFmt(x.entryT)}</td>
                        <td>{x.exitT ? dFmt(x.exitT) : <span className="muted">open</span>}{x.stopped && <span className="chip sm">stop</span>}</td>
                        <td className="num">{x.bars}</td>
                        <td className={`num ${x.ret >= 0 ? "up" : "down"}`}>{pctS(x.ret)}</td>
                      </tr>
                    ))}</tbody>
                  </table>
                </div>
              )}
            </Card>
            <Card title="ROBUSTNESS" action={strat.params.length >= 2 && !showSweep ? <button className="ghost small" onClick={() => setShowSweep(true)}>Run parameter sweep</button> : null}>
              {strat.params.length < 2 ? <p className="muted small">Pick a strategy with parameters to test robustness.</p>
                : !sw ? <p className="muted small">Tests every combination of the two parameters on the first 70% of history, then checks the winner once on the last 30% it has never seen. A strategy that only shines in-sample is probably overfitted.</p>
                : <SweepView sw={sw} labels={[strat.params[0].label, strat.params[1].label]} current={[params[strat.params[0].key], params[strat.params[1].key]]}
                    onPick={(x, y) => setParams((p) => ({ ...p, [strat.params[0].key]: x, [strat.params[1].key]: y }))} />}
            </Card>
          </div>
          <p className="hint pad-x">Long-only, daily closes, signals act the next day. Past performance says little about the future; this is a research tool, not advice.</p>
        </>
      )}
    </div>
  );
}

function SweepView({ sw, labels, current, onPick }: {
  sw: NonNullable<ReturnType<typeof sweep>>; labels: [string, string]; current: [number, number]; onPick: (x: number, y: number) => void;
}) {
  const vals = sw.grid.flat().filter((v): v is number => v !== null);
  const scale = Math.max(0.5, ...vals.map(Math.abs));
  const oos = sw.oos?.result;
  return (
    <div className="stack">
      <div className="ql-heat" style={{ gridTemplateColumns: `auto repeat(${sw.xs.length}, minmax(0, 1fr))` }}>
        <span className="ql-heat-corner">{labels[1]} ↓ · {labels[0]} →</span>
        {sw.xs.map((x) => <span key={`h${x}`} className="ql-heat-h">{x}</span>)}
        {sw.ys.map((y, yi) => (
          <div key={`r${y}`} className="ql-heat-row">
            <span className="ql-heat-h">{y}</span>
            {sw.xs.map((x, xi) => {
              const v = sw.grid[yi][xi];
              const best = sw.best && sw.best.x === x && sw.best.y === y;
              const cur = current[0] === x && current[1] === y;
              return (
                <button key={x} className={`ql-cell ${best ? "best" : ""} ${cur ? "cur" : ""}`} style={{ background: heat(v, scale) }}
                  title={`${labels[0]} ${x}, ${labels[1]} ${y}: Sharpe ${num(v)}`} onClick={() => onPick(x, y)}>
                  {v === null ? "" : v.toFixed(1)}
                </button>
              );
            })}
          </div>
        ))}
      </div>
      <p className="muted small">In-sample Sharpe per combination (tap a cell to use it). Smooth green areas are more trustworthy than one isolated bright cell.</p>
      {sw.best && oos && (
        <div className="ql-oos">
          <div><span className="label">BEST IN-SAMPLE</span><b>{labels[0]} {sw.best.x} · {labels[1]} {sw.best.y}</b><span className="muted small">Sharpe {num(sw.best.sharpe)}</span></div>
          <div><span className="label">OUT-OF-SAMPLE</span><b className={(oos.m.sharpe ?? 0) >= (oos.bhm.sharpe ?? 0) ? "up" : "down"}>{pctS(oos.m.totalReturn)} · Sharpe {num(oos.m.sharpe)}</b><span className="muted small">Buy & hold {pctS(oos.bhm.totalReturn)} · Sharpe {num(oos.bhm.sharpe)}</span></div>
          <p className="small">{(oos.m.sharpe ?? -9) >= (sw.best.sharpe) * 0.5 && (oos.m.sharpe ?? -9) > 0
            ? "✓ The edge mostly held up on unseen data."
            : "⚠ The edge faded on unseen data: likely overfitted."}</p>
        </div>
      )}
    </div>
  );
}
