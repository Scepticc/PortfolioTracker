import { useEffect, useState, type ReactNode } from "react";
import { api, type Tx } from "../api";
import { useApp } from "../context";
import { ago, dateTime, money, qty, ticker } from "../format";
import { biometricLabel, defaultPasskeyName, passkeysSupported, registerPasskey } from "../auth";
import { Card, ErrorNote, Segmented, Sheet, Spinner } from "../components/ui";
import {
  IChevron, IClock, ICurrency, IDevice, IDoc, IEyeOff, IFaceId, IHistory, IKey, ILaptop, ILock, ILogout, IShield, ITrash,
} from "../components/Icons";

function Row({ icon, label, value, onClick, children }: { icon: ReactNode; label: ReactNode; value?: ReactNode; onClick?: () => void; children?: ReactNode }) {
  return (
    <li className={`row setting ${onClick ? "clickable" : ""}`} onClick={onClick}>
      <span className="setting-icon">{icon}</span>
      <span className="row-main"><b>{label}</b></span>
      {children ?? <span className="muted small">{value}</span>}
      {onClick && <IChevron size={14} className="muted" />}
    </li>
  );
}

const deviceIcon = (ua: string) => (/iPhone|Android|iPad/.test(ua) ? <IDevice size={16} /> : <ILaptop size={16} />);
const uaShort = (ua: string) => {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Mac OS X/.test(ua) ? "Mac" : /Android/.test(ua) ? "Android" : /Windows/.test(ua) ? "Windows" : "Device";
  const br = /Edg\//.test(ua) ? "Edge" : /Chrome\//.test(ua) ? "Chrome" : /Firefox\//.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "";
  return `${os}${br ? ` · ${br}` : ""}`;
};

export function Account() {
  const { status, currency, setCurrency, hidden, toggleHidden, lock, refreshStatus, dataVersion } = useApp();
  const [passkeys, setPasskeys] = useState<Awaited<ReturnType<typeof api.passkeys>>>([]);
  const [sessions, setSessions] = useState<Awaited<ReturnType<typeof api.sessions>>>([]);
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [sheet, setSheet] = useState<null | "history" | "password" | "log">(null);
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);

  const load = () => {
    api.passkeys().then(setPasskeys).catch(setErr);
    api.sessions().then(setSessions).catch(setErr);
    api.transactions().then(setTxs).catch(setErr);
  };
  useEffect(load, [dataVersion]);

  const addPasskey = async () => {
    setBusy(true); setErr(null);
    try {
      const name = prompt("Name this passkey", defaultPasskeyName());
      if (name === null) return;
      await registerPasskey(name);
      load(); refreshStatus();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  const removePasskey = async (id: string, name: string) => {
    if (!confirm(`Remove passkey “${name}”? You can still sign in with password + code.`)) return;
    try { await api.deletePasskey(id); load(); refreshStatus(); } catch (e) { setErr(e); }
  };
  const setAutolock = async (m: number) => {
    await api.settings({ autolockMinutes: m });
    refreshStatus();
  };

  const holdings = txs ? new Set(txs.map((t) => t.symbol)).size : 0;
  const initials = (status.name ?? "?").split(/\s+/).map((s) => s[0]).join("").slice(0, 2).toUpperCase();

  return (
    <div className="page account">
      <header className="page-head"><h1>Account</h1></header>
      <ErrorNote error={err} />
      <div className="two-col">
        <div className="stack">
          <Card className="profile">
            <div className="avatar">{initials}</div>
            <div className="row-main">
              <b>{status.name}</b>
              <span className="muted small"><span className="pro">OWNER</span> since {new Date(status.memberSince ?? Date.now()).getFullYear()} · {holdings} assets · {status.passkeys} passkey{status.passkeys === 1 ? "" : "s"}</span>
            </div>
          </Card>
          <div className="tiles">
            <button className="tile" onClick={() => setSheet("history")}><IHistory /><span><b>History</b><small>{txs?.length ?? "…"} transactions</small></span></button>
            <a className="tile" href="/api/transactions.csv" download><IDoc /><span><b>Statements</b><small>Export CSV</small></span></a>
          </div>

          <Card title="DISPLAY">
            <ul className="list">
              <Row icon={<ICurrency size={16} />} label="Currency">
                <Segmented size="sm" value={currency} onChange={setCurrency} options={[{ value: "EUR", label: "EUR €" }, { value: "USD", label: "USD $" }]} />
              </Row>
              <Row icon={<IEyeOff size={16} />} label="Hide balances">
                <label className="switch"><input type="checkbox" checked={hidden} onChange={toggleHidden} /><i /></label>
              </Row>
            </ul>
            {currency === "USD" && <p className="hint">EUR equivalents are shown in small text next to USD amounts.</p>}
          </Card>
        </div>

        <div className="stack">
          <Card title="SECURITY">
            <ul className="list">
              <Row icon={<IClock size={16} />} label="Auto-lock">
                <Segmented size="sm" value={String(status.autolockMinutes ?? 5)} onChange={(v) => setAutolock(Number(v))}
                  options={["5", "15", "30", "0"].map((v) => ({ value: v, label: v === "0" ? "1 week" : `${v}m` }))} />
              </Row>
              {status.autolockMinutes === 0 && <li className="hint pad-x">Stays unlocked on this device for up to 7 days. Balances still blur in the app switcher, and you can always tap Lock now.</li>}
              <Row icon={<IKey size={16} />} label="Password" value="Change" onClick={() => setSheet("password")} />
              <Row icon={<IShield size={16} />} label="Two-factor code" value="On · required" />
              <Row icon={<IHistory size={16} />} label="Security log" value="View" onClick={() => setSheet("log")} />
            </ul>
          </Card>

          <Card title={biometricLabel() === "passkey" ? "PASSKEYS" : `${biometricLabel().toUpperCase()} · PASSKEYS`} action={passkeysSupported() && <button className="link small" disabled={busy} onClick={addPasskey}>{busy ? <Spinner /> : "+ Add"}</button>}>
            <ul className="list">
              {passkeys.length === 0 && <li className="muted small pad">No passkeys yet. Add one to unlock with {biometricLabel()}.</li>}
              {passkeys.map((p) => (
                <Row key={p.id} icon={<IFaceId size={16} />} label={p.name}>
                  <span className="muted small">{p.last_used_at ? `used ${ago(p.last_used_at)}` : "never used"}</span>
                  <button className="icon-btn subtle" aria-label="Remove" onClick={(e) => { e.stopPropagation(); removePasskey(p.id, p.name); }}><ITrash size={15} /></button>
                </Row>
              ))}
            </ul>
          </Card>

          <Card title={`ACTIVE SESSIONS · ${sessions.length}`} action={sessions.length > 1 && <button className="link small" onClick={() => api.revokeOthers().then(load)}>Sign out others</button>}>
            <ul className="list">
              {sessions.map((s) => (
                <Row key={s.id} icon={deviceIcon(s.user_agent)} label={<>{uaShort(s.user_agent)} {s.current && <span className="chip sm">this device</span>}</>}>
                  <span className="muted small">{s.method.replace("passkey:", "")} · {ago(s.last_seen_at)}</span>
                  {!s.current && <button className="icon-btn subtle" aria-label="Sign out" onClick={() => api.revokeSession(s.id).then(load)}><ILogout size={15} /></button>}
                </Row>
              ))}
            </ul>
          </Card>

          <button className="action wide" onClick={lock}><ILock size={16} /> Lock now</button>
        </div>
      </div>

      <Sheet open={sheet === "history"} onClose={() => setSheet(null)} title="Transaction history" wide>
        {!txs ? <Spinner /> : txs.length === 0 ? <p className="muted">No transactions yet.</p> : (
          <ul className="list">
            {txs.map((t) => (
              <li key={t.id} className="row">
                <span className={`tx-pill tx-${t.type}`}>{t.type.replace("_", " ")}</span>
                <div className="row-main"><b>{ticker(t.symbol)} · {qty(t.quantity)} @ {money(t.price, t.currency)}</b><span className="muted">{dateTime(t.date)} · {t.name}</span></div>
                <b>{money(t.quantity * t.price, t.currency, { decimals: 2, hidden })}</b>
              </li>
            ))}
          </ul>
        )}
      </Sheet>
      <PasswordSheet open={sheet === "password"} onClose={() => setSheet(null)} />
      <LogSheet open={sheet === "log"} onClose={() => setSheet(null)} />
    </div>
  );
}

function PasswordSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [f, setF] = useState({ current: "", next: "", confirm: "" });
  const [err, setErr] = useState<unknown>(null);
  const [done, setDone] = useState(false);
  const submit = async () => {
    setErr(null);
    try {
      if (f.next !== f.confirm) throw new Error("New passwords don't match");
      await api.changePassword(f.current, f.next);
      setDone(true); setF({ current: "", next: "", confirm: "" });
    } catch (e) { setErr(e); }
  };
  return (
    <Sheet open={open} onClose={() => { setDone(false); onClose(); }} title="Change password">
      {done ? <p>Password changed. All other sessions were signed out.</p> : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <input type="password" autoComplete="current-password" placeholder="Current password" value={f.current} onChange={(e) => setF({ ...f, current: e.target.value })} required />
          <input type="password" autoComplete="new-password" minLength={12} placeholder="New password (min. 12)" value={f.next} onChange={(e) => setF({ ...f, next: e.target.value })} required />
          <input type="password" autoComplete="new-password" placeholder="Repeat new password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} required />
          <button className="primary big">Change password</button>
          <ErrorNote error={err} />
        </form>
      )}
    </Sheet>
  );
}

function LogSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [log, setLog] = useState<Awaited<ReturnType<typeof api.audit>> | null>(null);
  useEffect(() => { if (open) api.audit().then(setLog).catch(() => setLog([])); }, [open]);
  return (
    <Sheet open={open} onClose={onClose} title="Security log" wide>
      {!log ? <Spinner /> : (
        <ul className="list log">
          {log.map((l, i) => (
            <li key={i} className={`row ${/fail|bad/.test(l.event) ? "warn" : ""}`}>
              <div className="row-main"><b>{l.event.replace(/_/g, " ")}</b><span className="muted">{uaShort(l.user_agent ?? "")} · {l.ip}{l.detail ? ` · ${l.detail}` : ""}</span></div>
              <span className="muted small">{dateTime(l.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </Sheet>
  );
}
