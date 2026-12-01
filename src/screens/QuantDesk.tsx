import { useEffect, useState } from "react";
import { api, type QuantItem, type QuantSignal } from "../api";
import { useApp } from "../context";
import { dateShort, money, pct, ticker, tone } from "../format";
import { MultiChart } from "../components/MultiChart";
import { AssetIcon, Card, Empty, ErrorNote, Spinner } from "../components/ui";
import { IAgents, IBell, IChart, IDown, IRefresh } from "../components/Icons";
import { usePortfolio } from "./Portfolio";

const SIG_CLASS: Record<QuantSignal, string> = { strong_buy: "sig-strong", buy: "sig-buy", hold: "sig-hold", weak: "sig-weak", avoid: "sig-avoid" };
const FACTORS: { key: keyof QuantItem["parts"]; label: string; hint: string }[] = [
  { key: "trend", label: "Trend", hint: "Price vs 50/200-day averages" },
  { key: "momentum", label: "Momentum", hint: "MACD + RSI" },
  { key: "entry", label: "Entry", hint: "Position in Bollinger band" },
  { key: "rs", label: "Rel. strength", hint: "3-month return vs benchmark" },
  { key: "range", label: "52-week", hint: "Position in yearly range" },
];
const pc = (v: number | null, d = 1) => (v === null ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`);

function ScoreBar({ score }: { score: number }) {
  const left = ((score + 100) / 200) * 100;
  return (
    <div className="score-bar" role="img" aria-label={`Score ${score} out of 100`}>
      <span className="zone avoid" /><span className="zone weak" /><span className="zone hold" /><span className="zone buy" /><span className="zone strong" />
      <i style={{ left: `${left}%` }} />
    </div>
  );
}

function FactorBars({ parts }: { parts: QuantItem["parts"] }) {
  return (
    <div className="factors">
      {FACTORS.map((f) => {
        const v = parts[f.key];
        return (
          <div key={f.key} className="factor" title={f.hint}>
            <span className="f-label">{f.label}</span>
            <span className="f-track">
              {v !== null && <i className={v >= 0 ? "pos" : "neg"} style={v >= 0 ? { left: "50%", width: `${v * 50}%` } : { right: "50%", width: `${-v * 50}%` }} />}
            </span>
            <span className={`f-val ${v === null ? "muted" : tone(v)}`}>{v === null ? "n/a" : (v > 0 ? "+" : "") + v.toFixed(2)}</span>
          </div>
        );
      })}
    </div>
  );
}

function QuantCard({ q, totalUsd, eurUsd }: { q: QuantItem; totalUsd: number | null; eurUsd: number | null }) {
  const { openTx, navigate, bump, hidden } = useApp();
  const [hover, setHover] = useState<number | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const L = q.levels;
  const m = (v: number) => money(v, q.currency);
  // Position size that risks ~1% of the portfolio between entry and stop.
  const riskPerUnit = (L.entryLow + L.entryHigh) / 2 - L.stop;
  const toAssetCur = q.currency === "USD" ? 1 : q.currency === "EUR" && eurUsd ? 1 / eurUsd : null;
  const rawUnits = totalUsd && toAssetCur && riskPerUnit > 0 ? (0.01 * totalUsd * toAssetCur) / riskPerUnit : null;
  // Never suggest more than 20% of the portfolio in one position, however tight the stop.
  const maxUnits = totalUsd && toAssetCur ? (0.2 * totalUsd * toAssetCur) / L.entryHigh : null;
  const units = rawUnits !== null && maxUnits !== null ? Math.min(rawUnits, maxUnits) : rawUnits;
  const capped = rawUnits !== null && maxUnits !== null && rawUnits > maxUnits;
  const shareOfPf = units !== null && totalUsd && toAssetCur ? (units * L.entryHigh) / (totalUsd * toAssetCur) : null;
  const bt = q.backtest;
  const isBuy = q.signal === "buy" || q.signal === "strong_buy";

  const addAgent = async () => {
    // Watch for the next step up: Buy if it isn't one yet, otherwise Strong buy.
    const threshold = q.score < 15 ? 15 : q.score < 40 ? 40 : 15;
    try {
      await api.addAlert({ symbol: q.symbol, condition: "quant_buy", threshold, repeat: true, note: "Quant agent" });
      setNote(q.score >= 40
        ? "Agent on: already Strong buy, you'll be pinged whenever it scores Buy or better again (max once a day)."
        : `Agent on: you'll get a push when ${ticker(q.symbol)} scores ${threshold} or more (${threshold >= 40 ? "Strong buy" : "Buy"}).`);
      bump();
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not create agent"); }
  };

  const alertAtEntry = async () => {
    const level = Number(((L.entryLow + L.entryHigh) / 2).toPrecision(5));
    try {
      await api.addAlert({ symbol: q.symbol, condition: "below", threshold: level, note: `Quant entry zone (${q.label}, score ${q.score})` });
      setNote(`Alert set: you'll be pinged below ${m(level)}`);
      bump();
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not create alert"); }
  };

  return (
    <Card className={`quant-card ${SIG_CLASS[q.signal]}`}>
      <div className="q-head">
        <button type="button" className="q-asset" onClick={() => navigate(`asset/${encodeURIComponent(q.symbol)}`)}>
          <AssetIcon symbol={q.symbol} size={32} />
          <span><b>{ticker(q.symbol)}</b><small>{q.name}{q.held ? " · held" : ""}</small></span>
        </button>
        <span className="q-price"><b>{m(q.livePrice)}</b><small className={tone(q.liveChangePct)}>{pct(q.liveChangePct)}</small></span>
      </div>
      <div className="q-signal">
        <span className={`sig-badge ${SIG_CLASS[q.signal]}`}>{q.label}</span>
        <span className="q-score">score <b>{q.score > 0 ? "+" : ""}{q.score}</b></span>
      </div>
      <ScoreBar score={q.score} />
      <MultiChart
        t={q.chart.t} height={110} hover={hover} onHover={setHover} showX={false}
        yFmt={(v) => (v >= 1000 ? `${Math.round(v / 1000)}k` : v.toFixed(v < 10 ? 2 : 0))} xFmt={dateShort}
        bands={[{ upper: q.chart.up, lower: q.chart.lo, color: "rgba(191,90,242,.08)" }]}
        guides={[{ v: L.stop, label: "stop", color: "#ff453a" }, { v: L.target, label: "target", color: "#32d74b" }]}
        series={[
          { name: "Price", values: q.chart.c, color: "#f5f5f7", width: 1.6, fmt: m },
          { name: "SMA 50", values: q.chart.s50, color: "#ff9f0a", width: 1.1, fmt: m },
          { name: "SMA 200", values: q.chart.s200, color: "#0a84ff", width: 1.1, fmt: m },
        ]}
      />
      <FactorBars parts={q.parts} />
      <ul className="q-reasons">
        {q.reasons.map((r, i) => <li key={i} className={r.tone}><span aria-hidden="true">{r.tone === "up" ? "▲" : r.tone === "down" ? "▼" : "•"}</span>{r.text}</li>)}
      </ul>
      <dl className="q-levels">
        <div><dt>Entry zone</dt><dd>{m(L.entryLow)} – {m(L.entryHigh)}</dd></div>
        <div><dt>Stop-loss</dt><dd className="down">{m(L.stop)} <small>({pc(L.stop / q.price - 1)})</small></dd></div>
        <div><dt>Target</dt><dd className="up">{m(L.target)} <small>({pc(L.target / q.price - 1)})</small></dd></div>
        <div><dt>Reward / risk</dt><dd>{L.rr.toFixed(1)}×</dd></div>
        {units !== null && (
          <div className="wide"><dt>Size for 1% risk{capped ? " (capped at 20% of portfolio)" : ""}</dt>
            <dd>{hidden ? "••" : `${units < 1 ? units.toFixed(4) : units.toFixed(units < 10 ? 2 : 0)} units ≈ ${m(units * L.entryHigh)}`}{shareOfPf !== null && <small> · {(shareOfPf * 100).toFixed(1)}% of portfolio</small>}</dd>
          </div>
        )}
      </dl>
      <p className="q-backtest">
        <b>Backtest, 2 years:</b>{" "}
        {bt.buy.n >= 10
          ? <>after past Buy signals the price moved <span className={tone(bt.buy.avg ?? 0)}>{pc(bt.buy.avg)}</span> on average over the next {bt.horizon} days, up {Math.round((bt.buy.win ?? 0) * 100)}% of the time (n={bt.buy.n}) — vs <span className={tone(bt.all.avg ?? 0)}>{pc(bt.all.avg)}</span> on any day.{(bt.buy.avg ?? 0) <= (bt.all.avg ?? 0) && <em> The signal hasn't beaten simply holding for this asset.</em>}</>
          : <>too few past Buy signals to judge (n={bt.buy.n}).</>}
      </p>
      <div className="q-actions">
        <button type="button" className="primary" onClick={() => navigate(`quant/analysis/${encodeURIComponent(q.symbol)}`)}><IChart size={14} /> Full analysis</button>
        <button type="button" className={isBuy ? "primary" : "ghost"} onClick={() => openTx({ symbol: q.symbol, type: "buy" })}><IDown size={14} /> Buy</button>
        <button type="button" className="ghost" onClick={addAgent} title="Push notification when this asset gets a (stronger) buy signal"><IAgents size={14} /> Agent</button>
        <button type="button" className="ghost" onClick={alertAtEntry}><IBell size={14} /> Entry alert</button>
      </div>
      {note && <p className="small muted">{note}</p>}
    </Card>
  );
}

export function QuantDesk() {
  const { dataVersion } = useApp();
  const { data: pf } = usePortfolio();
  const [list, setList] = useState<Awaited<ReturnType<typeof api.quantList>> | null>(null);
  const [items, setItems] = useState<Record<string, QuantItem | "loading" | "error">>({});
  const [err, setErr] = useState<unknown>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    setErr(null);
    api.quantList().then(async (l) => {
      if (!live) return;
      setList(l);
      setItems(Object.fromEntries(l.items.map((i) => [i.symbol, "loading" as const])));
      // One request per asset (keeps each request small); 4 at a time.
      const queue = [...l.items];
      const worker = async () => {
        while (queue.length && live) {
          const x = queue.shift()!;
          try {
            const r = await api.quantItem(x.symbol);
            if (live) setItems((s) => ({ ...s, [x.symbol]: r }));
          } catch {
            if (live) setItems((s) => ({ ...s, [x.symbol]: "error" }));
          }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    }).catch((e) => live && setErr(e));
    return () => { live = false; };
  }, [dataVersion, round]);

  const setSetting = async (b: { includeHeld?: boolean; notify?: boolean }) => {
    await api.quantSettings(b);
    setRound((r) => r + 1);
  };

  const done = Object.values(items).filter((v): v is QuantItem => typeof v === "object");
  const sorted = [...done].sort((a, b) => b.score - a.score);
  const buys = sorted.filter((q) => q.signal === "buy" || q.signal === "strong_buy");
  const loading = Object.values(items).filter((v) => v === "loading").length;

  return (
    <section className="quant" aria-label="Quant desk">
      <div className="quant-head">
        <div>
          <h2>Quant desk</h2>
          <p className="muted small">Technical analysis of your starred assets{list?.settings.includeHeld ? " and holdings" : ""}: trend, momentum, entry timing, relative strength and 52-week range.</p>
        </div>
        <div className="quant-controls">
          <label className="check small"><input type="checkbox" checked={!!list?.settings.includeHeld} onChange={(e) => setSetting({ includeHeld: e.target.checked })} /> include holdings</label>
          <label className="check small"><input type="checkbox" checked={list?.settings.notify ?? true} onChange={(e) => setSetting({ notify: e.target.checked })} /> notify on new buy signals</label>
          <button type="button" className="icon-btn" aria-label="Refresh" onClick={() => setRound((r) => r + 1)}>{loading ? <Spinner /> : <IRefresh size={16} />}</button>
        </div>
      </div>
      <ErrorNote error={err} />

      {list && list.items.length === 0 ? (
        <Card><Empty>Star assets in Markets (or turn on “include holdings”) and the quant desk will analyse them here.</Empty></Card>
      ) : (
        <>
          {done.length > 0 && (
            <div className="buy-strip">
              <span className="label">BUY SUGGESTIONS</span>
              {buys.length === 0 ? <span className="muted small">None right now: no starred asset scores Buy or better.</span>
                : buys.map((q) => <span key={q.symbol} className={`sig-chip ${SIG_CLASS[q.signal]}`}>{ticker(q.symbol)} <b>{q.score > 0 ? "+" : ""}{q.score}</b></span>)}
            </div>
          )}
          <div className="quant-grid">
            {sorted.map((q) => <QuantCard key={q.symbol} q={q} totalUsd={pf ? (pf.totals.total ?? pf.totals.value).usd : null} eurUsd={pf?.eurUsd ?? null} />)}
            {Object.entries(items).filter(([, v]) => v === "loading").map(([s]) => (
              <Card key={s} className="quant-card skeleton"><b>{ticker(s)}</b><Spinner /><span className="muted small">Analysing 2 years of prices…</span></Card>
            ))}
            {Object.entries(items).filter(([, v]) => v === "error").map(([s]) => (
              <Card key={s} className="quant-card"><b>{ticker(s)}</b><span className="muted small">Not enough price history to analyse yet.</span></Card>
            ))}
          </div>
        </>
      )}
      <p className="hint">Signals are mechanical rules on past prices, refreshed daily after the US close, not financial advice. Technical signals often fail; size positions so a stop-loss hit is affordable, and check news and fundamentals before buying.</p>
    </section>
  );
}
