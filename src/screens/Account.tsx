import { useEffect, useState, type ReactNode } from "react";
import { api, type HealthReport, type Tx } from "../api";
import { useApp } from "../context";
import { applyTheme } from "../theme";
import { ago, dateTime, money, qty, ticker } from "../format";
import { biometricLabel, defaultPasskeyName, passkeysSupported, registerPasskey } from "../auth";
import { Card, ErrorNote, Segmented, Sheet, Spinner } from "../components/ui";
import { PinPad } from "../components/PinPad";
import { QR } from "./Lock";
import {
  IChevron, IClock, IEdit, IGrid, IPulse, ICurrency, IDevice, IDoc, IEyeOff, IFaceId, IHistory, IKey, ILaptop, ILock, ILogout, IShield, ITrash,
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
  const { status, currency, setCurrency, hidden, toggleHidden, lock, refreshStatus, dataVersion, openTx } = useApp();
  const [passkeys, setPasskeys] = useState<Awaited<ReturnType<typeof api.passkeys>>>([]);
  const [sessions, setSessions] = useState<Awaited<ReturnType<typeof api.sessions>>>([]);
  const [txs, setTxs] = useState<Tx[] | null>(null);
  const [sheet, setSheet] = useState<null | "history" | "password" | "log" | "pin" | "totp" | "health">(null);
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

          <BackupCard />
          <Card title="DISPLAY">
            <ul className="list">
              <Row icon={<IGrid size={16} />} label="Theme">
                <div className="theme-pick" role="radiogroup" aria-label="Colour theme">
                  {([["black", "Black", "linear-gradient(135deg,#000 0 50%,#1c1c1e 50%)"], ["meridian", "Meridian", "linear-gradient(135deg,#0F3D2E 0 50%,#7CE3B0 50%)"]] as const).map(([v, label, bg]) => (
                    <button key={v} type="button" role="radio" aria-checked={(status.theme ?? "black") === v} className={(status.theme ?? "black") === v ? "on" : ""}
                      onClick={() => { applyTheme(v); api.settings({ theme: v }).then(() => refreshStatus()).catch(() => {}); }}>
                      <i style={{ background: bg }} />{label}
                    </button>
                  ))}
                </div>
              </Row>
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
                <Segmented size="sm" className="autolock-seg" value={String(status.autolockMinutes ?? 5)} onChange={(v) => setAutolock(Number(v))}
                  options={["-1", "5", "15", "30", "0"].map((v) => ({ value: v, label: v === "-1" ? "On close" : v === "0" ? "Never" : `${v}m` }))} />
              </Row>
              <li className="hint pad-x">
                {status.autolockMinutes === -1 ? "Locks as soon as you leave the app. " : status.autolockMinutes === 0 ? "Never locks by itself; balances still blur in the app switcher. " : `Locks after ${status.autolockMinutes ?? 5} minutes without use. `}
                Unlock with {biometricLabel()}{status.pin ? " or your PIN" : ""}. A full sign-in is needed once a week.
              </li>
              <Row icon={<IGrid size={16} />} label="App PIN" value={status.pin ? `On · ${status.pinLength ?? ""} digits` : "Set up"} onClick={() => setSheet("pin")} />
              <Row icon={<IKey size={16} />} label="Password" value="Change" onClick={() => setSheet("password")} />
              <Row icon={<IShield size={16} />} label="Two-factor code" value={status.totp !== false ? "On" : "Off"} onClick={() => setSheet("totp")} />
              <Row icon={<IHistory size={16} />} label="Security log" value="View" onClick={() => setSheet("log")} />
              <Row icon={<IPulse size={16} />} label="Data health" value="Check" onClick={() => setSheet("health")} />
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

          <div className="actions-2">
            <button className="action" onClick={lock}><ILock size={16} /> Lock now</button>
            <button className="action" onClick={async () => { if (confirm("Sign out of this device? You'll need Face ID or your password + code to get back in.")) { await api.logout().catch(() => {}); location.reload(); } }}><ILogout size={16} /> Sign out</button>
          </div>
        </div>
      </div>

      <Sheet open={sheet === "history"} onClose={() => setSheet(null)} title="Transaction history" wide>
        {!txs ? <Spinner /> : txs.length === 0 ? <p className="muted">No transactions yet.</p> : (
          <ul className="list">
            {txs.map((t) => (
              <li key={t.id} className="row clickable" onClick={() => { setSheet(null); openTx({ edit: t }); }}>
                <span className={`tx-pill tx-${t.type}`}>{t.type.replace("_", " ")}</span>
                <div className="row-main"><b>{ticker(t.symbol)} · {qty(t.quantity)} @ {money(t.price, t.currency)}</b><span className="muted">{dateTime(t.date)} · {t.broker ?? "no broker"} · {t.name}</span></div>
                <b>{money(t.quantity * t.price, t.currency, { decimals: 2, hidden })}</b>
                <IEdit size={14} className="muted" />
              </li>
            ))}
          </ul>
        )}
      </Sheet>
      <PasswordSheet open={sheet === "password"} onClose={() => setSheet(null)} />
      <LogSheet open={sheet === "log"} onClose={() => setSheet(null)} />
      <HealthSheet open={sheet === "health"} onClose={() => setSheet(null)} />
      <TotpSheet open={sheet === "totp"} on={status.totp !== false} onClose={() => { setSheet(null); refreshStatus(); }} />
      <PinSheet open={sheet === "pin"} hasPin={!!status.pin} onClose={() => { setSheet(null); refreshStatus(); }} />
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

function PinSheet({ open, hasPin, onClose }: { open: boolean; hasPin: boolean; onClose: () => void }) {
  const [step, setStep] = useState<"new" | "confirm" | "done">("new");
  const [first, setFirst] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setStep("new"); setFirst(""); setErr(null); } }, [open]);

  const onPin = async (pin: string) => {
    if (step === "new") {
      if (pin.length < 4) return;
      setFirst(pin); setErr(null); setStep("confirm"); setShake((n) => n + 1);
      return;
    }
    if (pin !== first) { setErr("PINs don't match. Start again."); setStep("new"); setFirst(""); setShake((n) => n + 1); return; }
    setBusy(true);
    try { await api.setPin(pin); setStep("done"); }
    catch (e) { setErr(e instanceof Error ? e.message : "Could not save PIN"); setStep("new"); setFirst(""); setShake((n) => n + 1); }
    finally { setBusy(false); }
  };
  const remove = async () => {
    if (!confirm("Remove the app PIN? You'll unlock with Face ID or password + code only.")) return;
    try { await api.removePin(); onClose(); } catch (e) { setErr(e instanceof Error ? e.message : "Could not remove PIN"); }
  };

  return (
    <Sheet open={open} onClose={onClose} title={hasPin ? "Change app PIN" : "Set an app PIN"}>
      {step === "done" ? (
        <div className="stack">
          <p>PIN saved. Use it to unlock the app on any device you've signed in on this week.</p>
          <button className="primary big" onClick={onClose}>Done</button>
        </div>
      ) : (
        <div className="stack pin-sheet">
          <p className="muted">{step === "new" ? "Choose 4 to 8 digits, then tap ✓. Avoid 1234 or 0000." : "Enter the same PIN again."}</p>
          <PinPad key={step} onSubmit={onPin} error={err} shake={shake} busy={busy} />
          {hasPin && step === "new" && <button type="button" className="link" onClick={remove}><ITrash size={14} /> Remove PIN</button>}
          <p className="hint">Five wrong PINs sign the device out. The PIN only unlocks a device that already signed in with {biometricLabel()} or password + code this week.</p>
        </div>
      )}
    </Sheet>
  );
}

function TotpSheet({ open, on, onClose }: { open: boolean; on: boolean; onClose: () => void }) {
  const [setup, setSetup] = useState<{ secret: string; otpauth: string } | null>(null);
  const [code, setCode] = useState("");
  const [err, setErr] = useState<unknown>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (open) { setSetup(null); setCode(""); setErr(null); } }, [open]);
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={onClose} title="Two-factor code">
      {on ? (
        <div className="stack">
          <p className="muted">Signing in with your password also asks for the 6-digit code from your authenticator app.</p>
          <p className="hint">Turning it off means your password alone signs you in. Face ID, the app PIN and login rate-limiting still apply. If you use Cloudflare Access, that stays as a second lock.</p>
          <button className="secondary big danger-text" disabled={busy} onClick={() => run(async () => { await api.disableTotp(); onClose(); })}>{busy ? <Spinner /> : null} Turn off two-factor code</button>
        </div>
      ) : setup ? (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(async () => { await api.confirmTotp(code); onClose(); }); }}>
          <p className="muted">Scan with your authenticator app, then enter the code.</p>
          <QR text={setup.otpauth} />
          <code className="secret">{setup.secret.match(/.{1,4}/g)?.join(" ")}</code>
          <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required />
          <button className="primary big" disabled={busy || code.length !== 6}>Turn on</button>
        </form>
      ) : (
        <div className="stack">
          <p className="muted">Off: your password alone signs you in. Turn it on to also require a code from an authenticator app.</p>
          <button className="primary big" disabled={busy} onClick={() => run(async () => setSetup(await api.startTotp()))}>{busy ? <Spinner /> : null} Set up two-factor code</button>
        </div>
      )}
      <ErrorNote error={err} />
    </Sheet>
  );
}

function BackupCard() {
  const { bump } = useApp();
  const [auto, setAuto] = useState<Awaited<ReturnType<typeof api.backups>> | null>(null);
  const [pending, setPending] = useState<{ data: unknown; label: string; tx: number } | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const load = () => api.backups().then(setAuto).catch(() => setAuto({ last: null, backups: [] }));
  useEffect(() => { load(); }, []);

  const pickFile = async (file: File | undefined) => {
    setErr(null); setMsg(null);
    if (!file) return;
    try {
      if (file.size > 20_000_000) throw new Error("File is too large");
      const data = JSON.parse(await file.text());
      if (data?.app !== "portfolio-tracker" || !Array.isArray(data.transactions)) throw new Error("This file isn't a portfolio backup");
      setPending({ data, label: `${file.name} · ${new Date(data.exportedAt).toLocaleDateString("en-GB")}`, tx: data.transactions.length });
    } catch (e) { setErr(e); }
  };
  const doRestore = async (b: { backup?: unknown; key?: string }, label: string) => {
    if (!confirm(`Replace ALL current transactions, alerts, watchlist and cash with the backup "${label}"? A copy of your current data is kept for 30 days.`)) return;
    setBusy(true); setErr(null); setMsg(null);
    try {
      const r = await api.restore(b);
      setMsg(`Restored ${r.transactions} transactions.`);
      setPending(null);
      bump();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  return (
    <Card title="BACKUP & RESTORE">
      <div className="backup-actions">
        <a className="action" href="/api/backup" download><IDoc size={16} /> Download backup</a>
        <label className="action file-pick">
          <IHistory size={16} /> Restore from file
          <input type="file" accept="application/json,.json" onChange={(e) => { pickFile(e.target.files?.[0]); e.target.value = ""; }} />
        </label>
      </div>
      {pending && (
        <div className="restore-confirm">
          <span className="small">{pending.label} · {pending.tx} transactions</span>
          <button type="button" className="primary" disabled={busy} onClick={() => doRestore({ backup: pending.data }, pending.label)}>{busy ? <Spinner /> : null} Restore</button>
          <button type="button" className="link small" onClick={() => setPending(null)}>Cancel</button>
        </div>
      )}
      <div className="auto-backups">
        <div className="section-head"><span className="label">AUTOMATIC · WEEKLY</span>
          <button type="button" className="link small" disabled={busy} onClick={async () => { setBusy(true); try { await api.backupNow(); await load(); setMsg("Backup saved."); } catch (e) { setErr(e); } finally { setBusy(false); } }}>Back up now</button></div>
        {!auto ? <Spinner /> : auto.backups.length === 0 ? <p className="muted small">The first automatic backup is made within a few minutes.</p> : (
          <ul className="list">
            {auto.backups.map((b) => (
              <li key={b.key} className="row">
                <span className="row-main"><b>{new Date(b.key).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</b><span className="muted">{b.transactions ?? "?"} transactions</span></span>
                <a className="link small" href={`/api/backup/auto/${b.key}`} download>Download</a>
                <button type="button" className="link small" disabled={busy} onClick={() => doRestore({ key: b.key }, b.key)}>Restore</button>
              </li>
            ))}
          </ul>
        )}
      </div>
      {msg && <p className="small up">{msg}</p>}
      <ErrorNote error={err} />
      <p className="hint">Backups contain your transactions, alerts, watchlist, cash and targets, not your password, PIN or passkeys. Keep the downloaded file somewhere safe.</p>
    </Card>
  );
}

const LOG_LABEL: Record<string, string> = {
  prices: "Stock prices", "prices-eu": "European ETF prices", crypto: "Crypto prices", fx: "Exchange rates", benchmarks: "Benchmarks",
  history: "Price history", search: "Search", news: "News", dividends: "Dividends", kraken: "Order book", quant: "Quant analysis",
  push: "Push notifications", kv: "Cache (KV)", db: "Database", cron: "Scheduled jobs (every 5 min)",
  "cron:alerts": "Agents check", "cron:backup": "Weekly backup", "cron:quant": "Daily quant run", "cron:signals": "Signal watcher", "cron:events": "Events calendar", hyperliquid: "Hyperliquid (crypto derivatives)",
};

function HealthSheet({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [rep, setRep] = useState<HealthReport | null>(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const run = () => { setBusy(true); setErr(null); api.health().then(setRep).catch(setErr).finally(() => setBusy(false)); };
  useEffect(() => { if (open) run(); }, [open]);
  const bad = rep?.probes.filter((p) => !p.ok).length ?? 0;
  const slow = rep?.probes.filter((p) => p.ok && p.warn).length ?? 0;
  const recentErrors = (rep?.log ?? []).filter((l) => l.last_err && (!l.last_ok || l.last_err > l.last_ok));
  const cron = rep?.log.find((l) => l.source === "cron");
  const cronStale = !cron?.last_ok || Date.now() - cron.last_ok > 20 * 60_000;

  return (
    <Sheet open={open} onClose={onClose} title="Data health" wide>
      {!rep ? <div className="center"><Spinner /></div> : (
        <div className="stack">
          <div className={`health-summary ${bad ? "bad" : slow || recentErrors.length || cronStale ? "warn" : "good"}`}>
            <b>{bad ? `${bad} source${bad === 1 ? "" : "s"} failing` : recentErrors.length ? "Working now, with recent errors" : "Everything is working"}</b>
            <span className="small">Checked {new Date(rep.checkedAt).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit", second: "2-digit" })}{rep.mock ? " · mock data mode" : ""}</span>
          </div>
          <ul className="list health-list">
            {rep.probes.map((p) => (
              <li key={p.source} className="row">
                <span className={`hdot ${!p.ok ? "bad" : p.warn ? "warn" : "good"}`} aria-label={!p.ok ? "failing" : p.warn ? "slow" : "ok"} />
                <span className="row-main"><b>{p.label}</b><span className={p.ok ? "muted" : "down"}>{p.detail}</span></span>
                <span className="muted small mono">{p.ms} ms</span>
              </li>
            ))}
            <li className="row">
              <span className={`hdot ${cronStale ? "warn" : "good"}`} />
              <span className="row-main"><b>Scheduled jobs</b><span className="muted">{cron?.last_ok ? `last ran ${ago(cron.last_ok)} (runs every 5 min)` : "no run recorded yet: runs every 5 minutes once deployed"}</span></span>
            </li>
            <li className="row">
              <span className={`hdot ${rep.access ? "good" : "warn"}`} />
              <span className="row-main"><b>Cloudflare Access</b><span className="muted">{rep.access ? "verified on every request" : "not configured (recommended extra lock, see README)"}</span></span>
            </li>
          </ul>
          {rep.log.some((l) => l.err_count > 0) && (
            <>
              <div className="section-head"><span className="label">RECENT ERRORS FROM REAL USE</span>
                <button type="button" className="link small" onClick={() => api.clearHealth().then(run)}>Clear</button></div>
              <ul className="list health-list">
                {rep.log.filter((l) => l.err_count > 0).map((l) => (
                  <li key={l.source} className="row">
                    <span className={`hdot ${l.last_ok && l.last_err && l.last_ok > l.last_err ? "warn" : "bad"}`} />
                    <span className="row-main"><b>{LOG_LABEL[l.source] ?? l.source} · {l.err_count}×</b><span className="muted">{l.err_msg}</span></span>
                    <span className="muted small">{l.last_err ? ago(l.last_err) : ""}{l.last_ok ? ` · ok ${ago(l.last_ok)}` : ""}</span>
                  </li>
                ))}
              </ul>
            </>
          )}
          <button type="button" className="secondary big" disabled={busy} onClick={run}>{busy ? <Spinner /> : null} Run check again</button>
        </div>
      )}
      <ErrorNote error={err} />
    </Sheet>
  );
}
