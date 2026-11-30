import { useEffect, useState } from "react";
import { api, type Alert } from "../api";
import { useApp } from "../context";
import { ago, money, pct, ticker } from "../format";
import { AssetSearch } from "../components/AssetSearch";
import { AssetIcon, Badge, Card, Empty, ErrorNote, Sheet, Spinner } from "../components/ui";
import { IAgents, IPause, IPlay, ISend, ITrash } from "../components/Icons";

const CONDITIONS: { value: Alert["condition"]; label: string }[] = [
  { value: "below", label: "drops below" },
  { value: "above", label: "rises above" },
  { value: "change_down", label: "falls by % today" },
  { value: "change_up", label: "gains by % today" },
];

function AlertForm({ symbol: initial, price, onSaved, telegram }: { symbol?: string; price?: number; onSaved: () => void; telegram?: boolean }) {
  const [symbol, setSymbol] = useState(initial ?? "");
  const [condition, setCondition] = useState<Alert["condition"]>("below");
  const [threshold, setThreshold] = useState(price ? (price * 0.95).toPrecision(5) : "");
  const [note, setNote] = useState("");
  const [repeat, setRepeat] = useState(false);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  const save = async () => {
    setBusy(true); setErr(null);
    try {
      await api.addAlert({ symbol, condition, threshold: Number(threshold), note: note || undefined, repeat });
      setNote(""); if (!initial) setSymbol("");
      onSaved();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  if (!symbol) return <AssetSearch onPick={(r) => setSymbol(r.symbol)} placeholder="Which asset should I watch?" />;
  const pctMode = condition.startsWith("change");
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <p className="prompt">
        Ping me if <b className="chip" onClick={() => !initial && setSymbol("")}>{ticker(symbol)}</b>{" "}
        <select value={condition} onChange={(e) => setCondition(e.target.value as Alert["condition"])}>
          {CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>{" "}
        <input className="inline-num" inputMode="decimal" required value={threshold} onChange={(e) => setThreshold(e.target.value.replace(",", "."))} placeholder={pctMode ? "5" : "price"} />
        {pctMode ? "%" : ""}
      </p>
      <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Note to self (optional), e.g. “consider buying more”" />
      <div className="form-foot">
        <span className="small muted">Notify via <span className="chip sm">In app</span>{telegram && <span className="chip sm">Telegram</span>}
          <label className="check"><input type="checkbox" checked={repeat} onChange={(e) => setRepeat(e.target.checked)} /> repeat</label></span>
        <button className="primary" disabled={busy}>{busy ? <Spinner /> : <ISend size={14} />} Deploy</button>
      </div>
      <ErrorNote error={err} />
    </form>
  );
}

export function AlertSheet({ open, onClose, symbol, price }: { open: boolean; onClose: () => void; symbol: string; price: number }) {
  return (
    <Sheet open={open} onClose={onClose} title="New price alert">
      <AlertForm symbol={symbol} price={price} onSaved={onClose} />
    </Sheet>
  );
}

function progress(a: Alert) {
  const q = a.quote;
  if (!q) return null;
  if (a.condition === "above" || a.condition === "below") {
    const dist = ((q.price - a.threshold) / a.threshold) * 100;
    return { label: `${money(q.price, q.currency)} now`, detail: `${Math.abs(dist).toFixed(2)}% away`, fill: Math.max(0.04, 1 - Math.min(1, Math.abs(dist) / 20)) };
  }
  const want = a.condition === "change_up" ? a.threshold : -a.threshold;
  return { label: `${pct(q.changePct)} today`, detail: `target ${pct(want)}`, fill: Math.max(0.04, Math.min(1, q.changePct / want)) };
}

export function Agents() {
  const { navigate } = useApp();
  const [data, setData] = useState<{ telegram: boolean; alerts: Alert[] } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = () => api.alerts().then(setData).catch(setErr);
  useEffect(() => { load(); const id = setInterval(load, 60_000); return () => clearInterval(id); }, []);

  return (
    <div className="page agents">
      <header className="page-head"><h1>Agents</h1></header>
      <div className="two-col">
        <div>
          <Card className="composer" title={<><IAgents size={14} /> NEW AGENT</>}>
            <AlertForm onSaved={load} telegram={data?.telegram} />
          </Card>
          <p className="hint pad-x">Agents watch prices every 5 minutes, even when the app is closed.
            {!data?.telegram && " Add a Telegram bot (see README) to get push messages on your phone."}</p>
        </div>
        <div>
          <div className="section-head"><span className="label">ACTIVE · {data?.alerts.length ?? 0}</span></div>
          <ErrorNote error={err} />
          {!data ? <div className="center pad"><Spinner /></div> : data.alerts.length === 0 ? <Empty>No agents yet. Create one to get pinged on price moves.</Empty> : (
            <div className="stack">
              {data.alerts.map((a) => {
                const pr = progress(a);
                return (
                  <Card key={a.id} className="agent">
                    <div className="agent-head">
                      <AssetIcon symbol={a.symbol} size={28} />
                      <b className="clickable" onClick={() => navigate(`asset/${encodeURIComponent(a.symbol)}`)}>{ticker(a.symbol)} {a.condition.startsWith("change") ? "move" : "level"} watch</b>
                      {a.status === "triggered" ? <Badge tone="up">● Triggered · {ago(a.triggered_at!)}</Badge>
                        : a.status === "paused" ? <Badge tone="flat">Paused</Badge>
                        : <Badge tone="info">● Watching{a.repeat ? " · repeat" : ""}</Badge>}
                    </div>
                    <p className="quote-text">“Ping me if {a.text}”{a.note && <><br /><span className="muted">{a.note}</span></>}</p>
                    {pr && (
                      <div className="agent-meter">
                        <span className="muted">{pr.label}</span>
                        <span className="meter"><i style={{ width: `${pr.fill * 100}%` }} /></span>
                        <span>{pr.detail}</span>
                      </div>
                    )}
                    <div className="agent-actions">
                      {a.status !== "paused"
                        ? <button className="ghost small" onClick={() => api.setAlert(a.id, "paused").then(load)}><IPause size={13} /> Pause</button>
                        : <button className="ghost small" onClick={() => api.setAlert(a.id, "watching").then(load)}><IPlay size={13} /> Resume</button>}
                      {a.status === "triggered" && <button className="ghost small" onClick={() => api.setAlert(a.id, "watching").then(load)}>Re-arm</button>}
                      <button className="ghost small danger" onClick={() => api.deleteAlert(a.id).then(load)}><ITrash size={13} /> Delete</button>
                    </div>
                  </Card>
                );
              })}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
