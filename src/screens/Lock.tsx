import { useMemo, useState, type FormEvent } from "react";
import { LockBackground } from "../components/LockBackground";
import qrcode from "qrcode-generator";
import { api, ApiError, req, type Status } from "../api";
import { PinPad } from "../components/PinPad";
import { biometricLabel, defaultPasskeyName, loginWithPasskey, loginWithPassword, passkeysSupported, registerPasskey } from "../auth";
import { ErrorNote, Sheet, Spinner } from "../components/ui";
import { IFaceId, IFingerprint, IKey, ILock, IShield } from "../components/Icons";

const BioIcon = (p: { size?: number }) => (biometricLabel() === "Face ID" ? <IFaceId {...p} /> : <IFingerprint {...p} />);

export function QR({ text }: { text: string }) {
  const cells = useMemo(() => {
    const q = qrcode(0, "M");
    q.addData(text);
    q.make();
    const n = q.getModuleCount();
    const rects: string[] = [];
    for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (q.isDark(r, c)) rects.push(`M${c},${r}h1v1h-1z`);
    return { n, d: rects.join("") };
  }, [text]);
  return (
    <svg className="qr" viewBox={`-2 -2 ${cells.n + 4} ${cells.n + 4}`} role="img" aria-label="Authenticator QR code">
      <rect x="-2" y="-2" width={cells.n + 4} height={cells.n + 4} fill="#fff" />
      <path d={cells.d} fill="#000" />
    </svg>
  );
}

function niceError(e: unknown) {
  const m = e instanceof Error ? e.message : String(e);
  if (/NotAllowedError|not allowed|cancel/i.test(m)) return new Error("Cancelled. Try again when you're ready.");
  return e;
}

export function Lock({ status, onUnlocked }: { status: Status; onUnlocked: (known?: Status) => Promise<void> }) {
  return (
    <div className="lock">
      <LockBackground />
      <div className={`lock-inner ${status.setupDone ? "is-login" : ""}`}>
        <div className="lock-logo"><img src="/icon.svg" alt="" width="64" height="64" /></div>
        {status.setupDone ? <Login key={`${status.locked}-${status.pin}`} status={status} onUnlocked={onUnlocked} /> : <Setup onDone={onUnlocked} />}
      </div>
    </div>
  );
}

function Login({ status, onUnlocked }: { status: Status; onUnlocked: (known?: Status) => Promise<void> }) {
  const canPasskey = status.passkeys > 0 && passkeysSupported();
  // A locked device (signed in this week) can be opened with the PIN; otherwise a full sign-in is needed.
  const pinOk = !!(status.locked && status.pin);
  const needCode = status.totp !== false;
  const pwLabel = needCode ? "Use password + code" : "Use password";
  const [mode, setMode] = useState<"pin" | "passkey" | "password">(pinOk ? "pin" : canPasskey ? "passkey" : "password");
  const [pinErr, setPinErr] = useState<string | null>(null);
  const [shake, setShake] = useState(0);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");

  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); await onUnlocked(); } catch (e) { setErr(niceError(e)); } finally { setBusy(false); }
  };

  const submitPin = async (pin: string) => {
    setBusy(true); setPinErr(null);
    try {
      const r = await api.unlockPin(pin);
      await onUnlocked(r.status);
    } catch (e) {
      setPinErr(e instanceof Error ? e.message : "Wrong PIN");
      setShake((n) => n + 1);
      if (e instanceof ApiError && e.status === 401 && /Too many|Signed out/.test(e.message)) await onUnlocked();
    } finally { setBusy(false); }
  };

  if (mode === "pin") {
    return (
      <>
        <div className="lock-copy">
          <h1>Enter your PIN</h1>
          <p className="muted">or use {biometricLabel()}</p>
        </div>
        <div className="lock-actions pin-mode">
          <PinPad
            length={status.pinLength}
            onSubmit={submitPin}
            busy={busy}
            error={pinErr ?? (err instanceof Error ? err.message : null)}
            shake={shake}
            extraKey={canPasskey ? { label: `Unlock with ${biometricLabel()}`, icon: <BioIcon size={26} />, onClick: () => run(loginWithPasskey) } : undefined}
          />
          <button type="button" className="link" onClick={() => setMode("password")}>{pwLabel}</button>
        </div>
      </>
    );
  }

  return (
    <>
      <div className="lock-copy">
        <h1>Meridian is locked</h1>
        <p className="muted">Your balances stay hidden until you unlock.</p>
      </div>
      <div className="lock-actions">
        {pinOk && <button className="secondary big" onClick={() => setMode("pin")}>Use PIN</button>}
        {mode === "passkey" ? (
          <>
            <button className="primary big xl" disabled={busy} onClick={() => run(loginWithPasskey)}>
              {busy ? <Spinner /> : <BioIcon size={22} />} Unlock with {biometricLabel()}
            </button>
            <button className="secondary big" onClick={() => setMode("password")}>{pwLabel}</button>
          </>
        ) : (
          <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => loginWithPassword(password, code)); }}>
            <input type="password" autoComplete="current-password" placeholder="Password" aria-label="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
            {needCode && <input inputMode="numeric" autoComplete="one-time-code" pattern="\d{6}" maxLength={6} placeholder="6-digit code from authenticator" aria-label="Authenticator code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required />}
            <button className="primary big xl" disabled={busy}>{busy ? <Spinner /> : <ILock size={18} />} Unlock</button>
            {canPasskey && <button type="button" className="secondary big" onClick={() => setMode("passkey")}>Use {biometricLabel()} instead</button>}
          </form>
        )}
        <ErrorNote error={err} />
        <div className="lock-status"><IShield size={13} /> {status.passkeys > 0 ? "PASSKEY · " : ""}{status.pin ? "PIN · " : ""}{status.totp !== false ? "2FA ON · " : ""}AUTO-LOCK</div>
      </div>
    </>
  );
}

function Setup({ onDone }: { onDone: () => Promise<void> }) {
  const [step, setStep] = useState<1 | 2 | 3>(1);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [f, setF] = useState({ token: "", name: "", password: "", confirm: "" });
  const [totp, setTotp] = useState<{ secret: string; otpauth: string } | null>(null);
  const [code, setCode] = useState("");

  const wrap = (fn: () => Promise<void>) => async (e?: FormEvent) => {
    e?.preventDefault();
    setBusy(true); setErr(null);
    try { await fn(); } catch (x) { setErr(niceError(x)); } finally { setBusy(false); }
  };

  if (step === 1) {
    return (
      <form className="stack" onSubmit={wrap(async () => {
        if (f.password !== f.confirm) throw new Error("Passwords don't match");
        setTotp(await req("/auth/setup/start", { method: "POST", json: { token: f.token, name: f.name, password: f.password } }));
        setStep(2);
      })}>
        <h1>Set up Meridian</h1>
        <p className="muted">One-time setup. Only you will be able to sign in afterwards.</p>
        <input placeholder="Setup token (from your Cloudflare secret)" value={f.token} onChange={(e) => setF({ ...f, token: e.target.value })} autoComplete="off" required />
        <input placeholder="Your name" value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} autoComplete="name" required />
        <input type="password" placeholder="Password (min. 12 characters)" minLength={12} value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" required />
        <input type="password" placeholder="Repeat password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} autoComplete="new-password" required />
        <button className="primary big" disabled={busy}>{busy ? <Spinner /> : null} Continue</button>
        <ErrorNote error={err} />
      </form>
    );
  }
  if (step === 2 && totp) {
    return (
      <form className="stack" onSubmit={wrap(async () => {
        await req("/auth/setup/finish", { method: "POST", json: { code } });
        setStep(3);
      })}>
        <h1>Add two-factor code</h1>
        <p className="muted">Scan with an authenticator app (Apple Passwords, 1Password, Google Authenticator). It's needed whenever you sign in with your password.</p>
        <QR text={totp.otpauth} />
        <code className="secret">{totp.secret.match(/.{1,4}/g)?.join(" ")}</code>
        <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="Enter the 6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required />
        <button className="primary big" disabled={busy || code.length !== 6}>{busy ? <Spinner /> : <IShield size={18} />} Verify</button>
        <ErrorNote error={err} />
      </form>
    );
  }
  return (
    <div className="stack">
      <h1>Turn on {biometricLabel()}</h1>
      <p className="muted">Create a passkey so you can unlock with {biometricLabel()}. Your biometrics never leave this device.</p>
      <button className="primary big" disabled={busy || !passkeysSupported()} onClick={wrap(async () => { await registerPasskey(defaultPasskeyName()); await onDone(); })}>
        {busy ? <Spinner /> : <BioIcon size={20} />} Enable {biometricLabel()}
      </button>
      <button className="link" onClick={() => onDone()}>Skip for now</button>
      <ErrorNote error={err} />
    </div>
  );
}

/** Step-up confirmation for sensitive actions (adding/removing passkeys, changing password). */
export function ReauthSheet({ open, onDone, totp = true }: { open: boolean; onDone: (ok: boolean) => void; totp?: boolean }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);
  const [usePw, setUsePw] = useState(false);
  const [password, setPassword] = useState("");
  const [code, setCode] = useState("");
  const run = async (fn: () => Promise<void>) => {
    setBusy(true); setErr(null);
    try { await fn(); onDone(true); } catch (e) { setErr(niceError(e)); } finally { setBusy(false); }
  };
  return (
    <Sheet open={open} onClose={() => onDone(false)} title="Confirm it's you">
      <p className="muted">This action changes your security settings.</p>
      {!usePw && passkeysSupported() ? (
        <div className="stack">
          <button className="primary big" disabled={busy} onClick={() => run(loginWithPasskey)}>
            {busy ? <Spinner /> : <BioIcon size={20} />} Confirm with {biometricLabel()}
          </button>
          <button className="link" onClick={() => setUsePw(true)}><IKey size={14} /> Use password</button>
        </div>
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); run(() => loginWithPassword(password, code)); }}>
          <input type="password" autoComplete="current-password" placeholder="Password" value={password} onChange={(e) => setPassword(e.target.value)} required />
          {totp && <input inputMode="numeric" autoComplete="one-time-code" maxLength={6} placeholder="6-digit code" value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} required />}
          <button className="primary big" disabled={busy}>Confirm</button>
        </form>
      )}
      <ErrorNote error={err} />
    </Sheet>
  );
}
