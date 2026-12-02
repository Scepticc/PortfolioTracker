// Quant desk: a one-glance overview of the technical signal for every starred asset
// (and optionally holdings). Tap an asset for the full analysis with buy levels.
// Mechanical signals on past prices, not financial advice.
import { useEffect, useState } from "react";
import { api, type QuantItem, type QuantSignal } from "../api";
import { useApp } from "../context";
import { money, pct, ticker, tone } from "../format";
import { AssetIcon, Card, Empty, ErrorNote, Spinner } from "../components/ui";
import { IAgents, IChart, IChevron, IRefresh } from "../components/Icons";

const SIG_CLASS: Record<QuantSignal, string> = { strong_buy: "sig-strong", buy: "sig-buy", hold: "sig-hold", weak: "sig-weak", avoid: "sig-avoid" };

/** Score −100…+100 as 20 blocks filled from the middle, like the goal bar. */
function ScoreBlocks({ score }: { score: number }) {
  const n = 20, mid = n / 2, k = Math.round((Math.abs(score) / 100) * mid);
  return (
    <span className="qd-blocks" role="img" aria-label={`Score ${score}`}>
      {Array.from({ length: n }, (_, i) => {
        const on = score >= 0 ? i >= mid && i < mid + k : i < mid && i >= mid - k;
        return <i key={i} className={on ? (score >= 0 ? "pos" : "neg") : ""} />;
      })}
    </span>
  );
}

export function QuantDesk() {
  const { dataVersion, navigate, bump } = useApp();
  const [list, setList] = useState<Awaited<ReturnType<typeof api.quantList>> | null>(null);
  const [items, setItems] = useState<Record<string, QuantItem | "loading" | "error">>({});
  const [err, setErr] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  const [note, setNote] = useState<string | null>(null);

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

  const addAgent = async (q: QuantItem) => {
    const threshold = q.score < 15 ? 15 : q.score < 40 ? 40 : 15;
    try {
      await api.addAlert({ symbol: q.symbol, condition: "quant_buy", threshold, repeat: true, note: "Quant agent" });
      setNote(`Agent on: you'll get a push when ${ticker(q.symbol)} scores ${threshold} or more.`);
      bump();
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not create agent"); }
  };

  const done = Object.values(items).filter((v): v is QuantItem => typeof v === "object");
  const sorted = [...done].sort((a, b) => b.score - a.score);
  const loading = Object.values(items).filter((v) => v === "loading").length;
  const failed = Object.entries(items).filter(([, v]) => v === "error").map(([s]) => s);
  const top = sorted[0];
  const count = (s: QuantSignal[]) => done.filter((q) => s.includes(q.signal)).length;
  const reason = (q: QuantItem) => q.reasons.find((r) => r.tone === (q.score >= 0 ? "up" : "down"))?.text ?? q.reasons[0]?.text ?? "";

  return (
    <section className="quant qd" aria-label="Quant desk">
      <div className="qd-bar">
        <span className="muted small">Your starred assets{list?.settings.includeHeld ? " and holdings" : ""}, refreshed daily.</span>
        <div className="quant-controls">
          <label className="check small"><input type="checkbox" checked={!!list?.settings.includeHeld} onChange={(e) => setSetting({ includeHeld: e.target.checked })} /> holdings</label>
          <label className="check small"><input type="checkbox" checked={list?.settings.notify ?? true} onChange={(e) => setSetting({ notify: e.target.checked })} /> notify</label>
          <button type="button" className="icon-btn" aria-label="Refresh" onClick={() => setRound((r) => r + 1)}>{loading ? <Spinner /> : <IRefresh size={16} />}</button>
        </div>
      </div>
      <ErrorNote error={err} />

      {list && list.items.length === 0 ? (
        <Card><Empty>Star assets in Markets (or turn on “holdings”) and the desk will rate them here.</Empty></Card>
      ) : !top ? (
        <Card className="qd-hero"><div className="center pad"><Spinner /><p className="muted small">Analysing 2 years of prices…</p></div></Card>
      ) : (
        <>
          <Card className="qd-hero">
            <span className="label">TOP SETUP RIGHT NOW</span>
            <div className="qd-hero-row">
              <div className="qd-hero-main">
                <div className="qd-big">{top.score > 0 ? "+" : ""}{top.score}<small>/100</small></div>
                <div className="qd-hero-asset">
                  <AssetIcon symbol={top.symbol} size={30} />
                  <span><b>{ticker(top.symbol)}</b><small>{top.name}</small></span>
                  <span className={`sig-tag ${SIG_CLASS[top.signal]}`}>{top.label}</span>
                </div>
                <p className="qd-hero-why">{reason(top)}</p>
              </div>
              <div className="qd-hero-side">
                <span className="qd-price">{money(top.livePrice, top.currency)}</span>
                <span className={`small ${tone(top.liveChangePct)}`}>{pct(top.liveChangePct)} today</span>
              </div>
            </div>
            <ScoreBlocks score={top.score} />
            <div className="goal-kpis qd-kpis">
              <div><span className="label">Buy signals</span><b className="up">{count(["strong_buy", "buy"])}</b><small>of {done.length} assets</small></div>
              <div><span className="label">Hold</span><b>{count(["hold"])}</b><small>no clear edge</small></div>
              <div><span className="label">Weak / avoid</span><b className="down">{count(["weak", "avoid"])}</b><small>stay patient</small></div>
              <div><span className="label">Next refresh</span><b>daily</b><small>after the US close</small></div>
            </div>
            <div className="q-actions qd-actions">
              <button type="button" className="primary" onClick={() => navigate(`quant/analysis/${encodeURIComponent(top.symbol)}`)}><IChart size={14} /> Buy levels for {ticker(top.symbol).split(".")[0]}</button>
              <button type="button" className="ghost" onClick={() => addAgent(top)}><IAgents size={14} /> Agent</button>
            </div>
            {note && <p className="small muted">{note}</p>}
          </Card>

          <Card className="table-card qd-list" title={`ALL SIGNALS · ${done.length}`}>
            <ul>
              {sorted.map((q) => (
                <li key={q.symbol}>
                  <button type="button" className="qd-row" onClick={() => navigate(`quant/analysis/${encodeURIComponent(q.symbol)}`)}>
                    <AssetIcon symbol={q.symbol} size={30} />
                    <span className="qd-name"><b>{ticker(q.symbol).split(".")[0]}{q.held && <em>held</em>}</b><small>{reason(q)}</small></span>
                    <span className="qd-score"><ScoreBlocks score={q.score} /><span className="mono">{q.score > 0 ? "+" : ""}{q.score}</span></span>
                    <span className={`sig-tag ${SIG_CLASS[q.signal]}`}>{q.label}</span>
                    <span className="qd-px"><b>{money(q.livePrice, q.currency)}</b><small className={tone(q.liveChangePct)}>{pct(q.liveChangePct)}</small></span>
                    <IChevron size={14} className="muted" />
                  </button>
                </li>
              ))}
              {Object.entries(items).filter(([, v]) => v === "loading").map(([s]) => (
                <li key={s} className="qd-row loading"><b>{ticker(s)}</b><Spinner /></li>
              ))}
            </ul>
            {failed.length > 0 && <p className="hint pad-x">Not enough history yet for {failed.map((s) => ticker(s)).join(", ")}.</p>}
          </Card>
        </>
      )}
      <p className="hint">Scores combine trend, momentum, entry timing, relative strength and the 52-week range. Mechanical rules on past prices, not financial advice.</p>
    </section>
  );
}
