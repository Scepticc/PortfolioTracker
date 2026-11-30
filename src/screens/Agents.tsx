import { useEffect, useState } from "react";
import { disablePush, enablePush, pushState, type PushState } from "../push";
import { api, type Alert } from "../api";
import { useApp } from "../context";
import { ago, ticker } from "../format";
import { alertProgress } from "./Portfolio";
import { QuantDesk } from "./QuantDesk";
import { AssetSearch } from "../components/AssetSearch";
import { AssetIcon, Badge, Card, Empty, ErrorNote, Sheet, Spinner } from "../components/ui";
import { IAgents, IBell, IPause, IPlay, ISend, ITrash } from "../components/Icons";

const CONDITIONS: { value: Alert["condition"]; label: string }[] = [
  { value: "below", label: "drops below" },
  { value: "above", label: "rises above" },
  { value: "change_down", label: "falls by % today" },
  { value: "change_up", label: "gains by % today" },
  { value: "quant_buy", label: "gets a quant Buy signal, score ≥" },
];

function AlertForm({ symbol: initial, price, onSaved, telegram, push }: { symbol?: string; price?: number; onSaved: () => void; telegram?: boolean; push?: boolean }) {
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
  const quantMode = condition === "quant_buy";
  return (
    <form className="stack" onSubmit={(e) => { e.preventDefault(); save(); }}>
      <p className="prompt">
        Ping me if <b className="chip" onClick={() => !initial && setSymbol("")}>{ticker(symbol)}</b>{" "}
        <select value={condition} onChange={(e) => {
          const next = e.target.value as Alert["condition"];
          setCondition(next);
          if (next === "quant_buy") setThreshold("15");
          else if (condition === "quant_buy") setThreshold(price ? (price * 0.95).toPrecision(5) : "");
        }}>
          {CONDITIONS.map((c) => <option key={c.value} value={c.value}>{c.label}</option>)}
        </select>{" "}
        <input className="inline-num" inputMode="decimal" required value={threshold} onChange={(e) => setThreshold(e.target.value.replace(",", "."))} placeholder={pctMode ? "5" : quantMode ? "15" : "price"} />
        {pctMode ? "%" : ""}
        {quantMode && <span className="muted small"> (15 = Buy, 40 = Strong buy)</span>}
      </p>
      <input value={note} maxLength={200} onChange={(e) => setNote(e.target.value)} placeholder="Note to self (optional), e.g. “consider buying more”" />
      <div className="form-foot">
        <span className="small muted">Notify via {push && <span className="chip sm push-on">Push</span>}<span className="chip sm">In app</span>{telegram && <span className="chip sm">Telegram</span>}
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

export function Agents({ embedded }: { embedded?: boolean } = {}) {
  const { navigate } = useApp();
  const [data, setData] = useState<{ telegram: boolean; pushDevices: number; alerts: Alert[] } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = () => api.alerts().then(setData).catch(setErr);
  useEffect(() => { load(); const id = setInterval(load, 60_000); return () => clearInterval(id); }, []);

  return (
    <div className={embedded ? "agents stack" : "page agents"}>
      {!embedded && <header className="page-head"><h1>Agents</h1></header>}
      {!embedded && <QuantDesk />}
      {!embedded && <div className="section-head agents-sub"><span className="label">PRICE ALERTS & NOTIFICATIONS</span></div>}
      <div className="two-col">
        <div>
          <NotificationsCard onChange={load} />
          <Card className="composer" title={<><IAgents size={14} /> NEW AGENT</>}>
            <AlertForm onSaved={load} telegram={data?.telegram} push={(data?.pushDevices ?? 0) > 0} />
          </Card>
          <p className="hint pad-x">Agents watch prices every 5 minutes, even when the app is closed.
          </p>
        </div>
        <div>
          <div className="section-head"><span className="label">ACTIVE · {data?.alerts.length ?? 0}</span><span className="muted small">checked every 5 min</span></div>
          <ErrorNote error={err} />
          {!data ? <div className="center pad"><Spinner /></div> : data.alerts.length === 0 ? <Empty>No agents yet. Create one to get pinged on price moves.</Empty> : (
            <div className="stack">
              {data.alerts.map((a) => {
                const pr = alertProgress(a);
                return (
                  <Card key={a.id} className="agent">
                    <div className="agent-head">
                      <AssetIcon symbol={a.symbol} size={28} />
                      <b className="clickable" onClick={() => navigate(`asset/${encodeURIComponent(a.symbol)}`)}>{ticker(a.symbol)} {a.condition === "quant_buy" ? "quant agent" : a.condition.startsWith("change") ? "move" : "level"} watch</b>
                      {a.status === "triggered" ? <Badge tone="up">● Triggered · {ago(a.triggered_at!)}</Badge>
                        : a.status === "paused" ? <Badge tone="flat">Paused</Badge>
                        : <Badge tone="info">● Watching{a.repeat ? " · repeat" : ""}</Badge>}
                    </div>
                    <p className="quote-text">“Ping me if {a.text}”{a.note && <><br /><span className="muted">{a.note}</span></>}</p>
                    {pr && (
                      <div className="agent-meter">
                        <span className="muted">{pr.now}</span>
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

function NotificationsCard({ onChange }: { onChange: () => void }) {
  const [state, setState] = useState<PushState | null>(null);
  const [devices, setDevices] = useState<{ device: string; created: number; endpoint: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const refresh = async () => {
    setState(await pushState());
    api.pushKey().then((k) => setDevices(k.devices)).catch(() => {});
  };
  useEffect(() => { refresh(); }, []);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null); setMsg(null);
    try { await fn(); await refresh(); onChange(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const test = () => run(async () => {
    const r = await api.pushTest();
    const ok = r.results.filter((x) => x.ok).length;
    setMsg(r.results.length === 0 ? "No devices are subscribed yet." : `Sent to ${ok} of ${r.results.length} device${r.results.length === 1 ? "" : "s"}.`);
  });

  return (
    <Card title={<><IBell size={13} /> NOTIFICATIONS</>} className="notif-card">
      {state === null ? <Spinner /> : state === "needs-install" ? (
        <div className="stack">
          <p className="small">To get alerts on your iPhone, add this app to your Home Screen first:</p>
          <ol className="steps small"><li>Tap the <b>Share</b> button in Safari</li><li>Choose <b>Add to Home Screen</b></li><li>Open the app from your Home Screen and come back here</li></ol>
        </div>
      ) : state === "unsupported" ? (
        <p className="muted small">This browser can't receive push notifications. Try Safari or Chrome.</p>
      ) : state === "denied" ? (
        <p className="muted small">Notifications are blocked for this site. Allow them in your browser or device settings (Settings → Notifications), then reload.</p>
      ) : (
        <div className="notif-row">
          <div className="row-main">
            <b>{state === "on" ? "On for this device" : "Off on this device"}</b>
            <span className="muted">{state === "on" ? "Agents can reach you even when the app is closed." : "Turn on to get agent alerts on your lock screen."}</span>
          </div>
          {state === "on"
            ? <button type="button" className="ghost small" disabled={busy} onClick={() => run(disablePush)}>Turn off</button>
            : <button type="button" className="primary" disabled={busy} onClick={() => run(enablePush)}>{busy ? <Spinner /> : <IBell size={14} />} Turn on</button>}
        </div>
      )}
      {devices.length > 0 && (
        <>
          <div className="notif-devices">
            <span className="label">DEVICES · {devices.length}</span>
            {devices.map((d) => (
              <span key={d.endpoint} className="chip sm">{d.device}</span>
            ))}
          </div>
          <button type="button" className="link small" disabled={busy} onClick={test}>Send a test notification</button>
        </>
      )}
      {msg && <p className="small up">{msg}</p>}
      <ErrorNote error={err} />
    </Card>
  );
}
