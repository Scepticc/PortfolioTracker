// Quant screener: returns, risk and technical factors for every asset you hold or watch.
import { useMemo, useState } from "react";
import { rsi, sma } from "../../indicators";
import { buildInd, factors, lookup, signalOf, LABEL } from "../../quant/core";
import { perfMetrics, returns, std, periodsPerYear } from "../../quant/stats";
import { heat } from "../../components/Viz";
import { AssetIcon, Card, Empty, Spinner } from "../../components/ui";
import { useApp } from "../../context";
import { num, pctS, tk, useHistories, useUniverse } from "./shared";

interface Row {
  symbol: string; name: string; held: boolean;
  r1m: number | null; r3m: number | null; r6m: number | null; r12m: number | null;
  vol: number | null; rsi: number | null; d200: number | null; sharpe: number | null; mdd: number | null; score: number | null;
}
type Key = Exclude<keyof Row, "symbol" | "name" | "held">;

const COLS: { key: Key; label: string; fmt: (v: number | null) => string; scale?: number; invert?: boolean; title: string }[] = [
  { key: "score", label: "Score", fmt: (v) => (v === null ? "—" : `${v > 0 ? "+" : ""}${v}`), title: "Quant desk 5-factor score (−100…+100)" },
  { key: "r1m", label: "1M", fmt: pctS, scale: 0.12, title: "Return over the last month" },
  { key: "r3m", label: "3M", fmt: pctS, scale: 0.25, title: "Return over 3 months" },
  { key: "r6m", label: "6M", fmt: pctS, scale: 0.4, title: "Return over 6 months" },
  { key: "r12m", label: "12M", fmt: pctS, scale: 0.6, title: "Return over 12 months" },
  { key: "d200", label: "vs 200d", fmt: pctS, scale: 0.25, title: "Distance from the 200-day moving average" },
  { key: "rsi", label: "RSI", fmt: (v) => num(v, 0), title: "14-day RSI (below 30 oversold, above 70 overbought)" },
  { key: "vol", label: "Vol", fmt: (v) => (v === null ? "—" : `${(v * 100).toFixed(0)}%`), title: "Annualised volatility (1 year)" },
  { key: "sharpe", label: "Sharpe", fmt: (v) => num(v, 2), scale: 2, title: "1-year Sharpe ratio (risk-free 0)" },
  { key: "mdd", label: "Max DD", fmt: pctS, scale: 0.5, title: "Worst peak-to-trough fall in the last year" },
];

const back = (t: number[], c: number[], days: number) => {
  const p = lookup({ t, c }, t[t.length - 1] - days * 86_400_000);
  return p ? c[c.length - 1] / p - 1 : null;
};

export function Screener() {
  const { navigate } = useApp();
  const { list } = useUniverse();
  const syms = useMemo(() => (list ?? []).map((a) => a.symbol), [list]);
  const { data, failed } = useHistories(list ? [...syms, "^GSPC"] : [], "2Y");
  const [sort, setSort] = useState<{ key: Key; dir: 1 | -1 }>({ key: "score", dir: -1 });
  const [only, setOnly] = useState<"all" | "held" | "watch">("all");

  const rows = useMemo<Row[]>(() => {
    if (!data || !list) return [];
    const bench = data["^GSPC"];
    return list.filter((a) => data[a.symbol]).map((a) => {
      const s = data[a.symbol];
      const { t, c } = s;
      const last = c.length - 1;
      const yr = t.findIndex((x) => x >= t[last] - 365 * 86_400_000);
      const t1 = t.slice(yr), c1 = c.slice(yr);
      const m = c1.length > 20 ? perfMetrics(c1, t1) : null;
      const r = rsi(c, 14)[last];
      const s200 = sma(c, 200)[last];
      let score: number | null = null;
      if (c.length > 60) {
        const x = buildInd(c, s.h, s.l, t.map((tt) => (bench ? lookup(bench, tt) : null)));
        score = factors(x, last).score;
      }
      return {
        symbol: a.symbol, name: a.name, held: a.held,
        r1m: back(t, c, 30), r3m: back(t, c, 91), r6m: back(t, c, 182), r12m: back(t, c, 365),
        vol: c1.length > 20 ? std(returns(c1)) * Math.sqrt(periodsPerYear(t1)) : null,
        rsi: r, d200: s200 ? c[last] / s200 - 1 : null, sharpe: m?.sharpe ?? null, mdd: m?.maxDD ?? null, score,
      };
    });
  }, [data, list]);

  const shown = rows
    .filter((r) => only === "all" || (only === "held" ? r.held : !r.held))
    .sort((a, b) => {
      const x = a[sort.key], y = b[sort.key];
      if (x === null) return 1; if (y === null) return -1;
      return (x - y) * sort.dir;
    });

  if (!list || !data) return <div className="center pad"><Spinner /></div>;
  if (!list.length) return <Empty>Add assets to your watchlist (Markets) or portfolio to screen them.</Empty>;

  return (
    <Card className="table-card ql-screener" title={`SCREENER · ${shown.length} ASSETS`} action={
      <div className="seg seg-sm">
        {(["all", "held", "watch"] as const).map((o) => <button key={o} className={only === o ? "on" : ""} onClick={() => setOnly(o)}>{o === "all" ? "All" : o === "held" ? "Held" : "Watchlist"}</button>)}
      </div>
    }>
      <div className="ql-scroll">
        <table className="ql-table">
          <thead>
            <tr>
              <th className="sticky">Asset</th>
              {COLS.map((c) => (
                <th key={c.key} title={c.title} className={`num clickable ${sort.key === c.key ? "on" : ""}`}
                  onClick={() => setSort((s) => ({ key: c.key, dir: s.key === c.key ? (s.dir === 1 ? -1 : 1) : -1 }))}>
                  {c.label}{sort.key === c.key ? (sort.dir === -1 ? " ↓" : " ↑") : ""}
                </th>
              ))}
              <th>Signal</th>
            </tr>
          </thead>
          <tbody>
            {shown.map((r) => (
              <tr key={r.symbol} className="clickable" onClick={() => navigate(`asset/${encodeURIComponent(r.symbol)}`)}>
                <td className="sticky"><span className="ql-asset"><AssetIcon symbol={r.symbol} size={24} /><b>{tk(r.symbol)}</b>{r.held && <i className="dot-held" title="held" />}</span></td>
                {COLS.map((c) => {
                  const v = r[c.key];
                  const bg = c.key === "score" ? heat(v === null ? null : v / 100, 0.6)
                    : c.key === "rsi" ? heat(v === null ? null : (50 - v) / 50, 0.6)
                    : c.key === "vol" ? heat(v === null ? null : -v, 1)
                    : c.scale ? heat(v, c.scale) : undefined;
                  return <td key={c.key} className="num" style={{ background: bg }}>{c.fmt(v)}</td>;
                })}
                <td>{r.score === null ? <span className="muted">—</span> : <span className={`sig sig-${signalOf(r.score)}`}>{LABEL[signalOf(r.score)]}</span>}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {failed.filter((f) => f !== "^GSPC").length > 0 && <p className="hint pad-x">No price history for {failed.map(tk).join(", ")}.</p>}
      <p className="hint pad-x">Tap a column to sort. RSI is coloured green when oversold, red when overbought. Mechanical screens, not advice.</p>
    </Card>
  );
}
