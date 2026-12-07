import { useCallback, useEffect, useRef, useState } from "react";
import { api, setApiHandlers, type Status } from "./api";
import { Ctx, type TxPrefill } from "./context";
import type { Cur } from "./format";
import { IAccount, IAgents, IFlag, IMarkets, INews, IPortfolio } from "./components/Icons";
import { Goal } from "./screens/Goal";
import { Lock, ReauthSheet } from "./screens/Lock";
import { Portfolio } from "./screens/Portfolio";
import { Analytics } from "./screens/Analytics";
import { Plan } from "./screens/Plan";
import { Markets } from "./screens/Markets";
import { Flow } from "./screens/Flow";
import { News } from "./screens/News";
import { QuantLab, QUANT_SECTIONS, type QuantSection } from "./screens/quant/Lab";
import { Account } from "./screens/Account";
import { AssetDetail } from "./screens/AssetDetail";
import { TxSheet } from "./screens/TxSheet";
import { Spinner } from "./components/ui";
import { ErrorBoundary } from "./components/ErrorBoundary";
import { applyTheme } from "./theme";
import { IChart, IShield, ITarget } from "./components/Icons";
import { biometricLabel } from "./auth";
import { useAlerts } from "./hooks";

const TABS = [
  { id: "portfolio", label: "Portfolio", Icon: IPortfolio },
  { id: "markets", label: "Markets", Icon: IMarkets },
  { id: "news", label: "News", Icon: INews },
  { id: "quant", label: "Quant", Icon: IAgents },
  { id: "account", label: "Account", Icon: IAccount },
] as const;

const readRoute = () => (location.hash.replace(/^#\/?/, "") || "portfolio").split("/").map(decodeURIComponent);
const lsGet = (k: string) => { try { return localStorage.getItem(k); } catch { return null; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

export default function App() {
  const [status, setStatus] = useState<Status | null>(null);
  const [route, setRoute] = useState(readRoute);
  const [hidden, setHidden] = useState(() => lsGet("hidden") === "1");
  const [currency, setCur] = useState<Cur>("EUR");
  const [tx, setTx] = useState<TxPrefill | null>(null);
  const [dataVersion, setDataVersion] = useState(0);
  const [reauth, setReauth] = useState<((ok: boolean) => void) | null>(null);
  const [privacy, setPrivacy] = useState(false);

  /** Reload auth state, or apply one the server already returned (saves a round trip). */
  const refreshStatus = useCallback(async (known?: Status) => {
    const s = known ?? (await api.status());
    setStatus(s);
    if (s.currency) setCur(s.currency);
  }, []);

  // Lock = keep the weekly sign-in, but require Face ID or the PIN before showing anything again.
  const lock = useCallback(() => {
    fetch("/api/auth/lock", { method: "POST", keepalive: true, credentials: "same-origin", headers: { "Content-Type": "application/json" }, body: "{}" }).catch(() => {});
    setStatus((s) => (s ? { ...s, authenticated: false, locked: true } : s));
  }, []);

  useEffect(() => {
    refreshStatus().catch(() => setStatus({ setupDone: true, authenticated: false, passkeys: 0 }));
    setApiHandlers({
      onLocked: () => { api.status().then(setStatus).catch(() => setStatus((s) => (s ? { ...s, authenticated: false } : s))); },
      onReauth: () => new Promise<boolean>((resolve) => setReauth(() => resolve)),
    });
    const onHash = () => setRoute(readRoute());
    window.addEventListener("hashchange", onHash);
    return () => window.removeEventListener("hashchange", onHash);
  }, [refreshStatus]);

  // Auto-lock after inactivity, and blur the UI when the app goes to the background (app switcher).
  const lastActive = useRef(Date.now());
  useEffect(() => {
    if (!status?.authenticated) return;
    const mins = status.autolockMinutes ?? 5;
    const mark = () => (lastActive.current = Date.now());
    // -1 = lock when the app is closed, 0 = never (only the weekly sign-in), else idle minutes.
    const check = () => { if (mins > 0 && Date.now() - lastActive.current > mins * 60_000) lock(); };
    const onVis = () => {
      setPrivacy(document.hidden);
      if (document.hidden && mins === -1) { lock(); return; }
      if (!document.hidden) check(); else mark();
    };
    const evs = ["pointerdown", "keydown", "wheel", "touchstart"] as const;
    evs.forEach((e) => window.addEventListener(e, mark, { passive: true }));
    document.addEventListener("visibilitychange", onVis);
    const id = setInterval(check, 15_000);
    return () => {
      evs.forEach((e) => window.removeEventListener(e, mark));
      document.removeEventListener("visibilitychange", onVis);
      clearInterval(id);
    };
  }, [status?.authenticated, status?.autolockMinutes, lock]);

  // Colour theme follows the account setting (cached locally so the lock screen matches).
  const theme = status?.theme;
  useEffect(() => {
    if (!theme) return;
    applyTheme(theme);
  }, [theme]);

  if (!status) return <div className="boot"><Spinner /></div>;
  if (!status.authenticated) return <Lock status={status} onUnlocked={refreshStatus} />;

  const navigate = (p: string) => (location.hash = `/${p}`);
  const [tab, sub, third] = route;
  // Old links (#/agents, #/quant/desk, #/quant/analysis/SYM) keep working.
  const quantSection: QuantSection = tab === "agents" || sub === "agents" ? "agents" : sub === "calendar" ? "calendar" : "watchlist";
  const quantSymbol = sub === "analysis" || sub === "watchlist" ? third : undefined;
  const activeTab = tab === "asset" || tab === "flow" ? "markets" : tab === "analytics" || tab === "plan" || tab === "goal" ? "portfolio" : tab === "agents" ? "quant" : TABS.some((t) => t.id === tab) ? tab : "portfolio";

  const ctx = {
    status, currency, hidden, navigate, dataVersion, lock, refreshStatus,
    setCurrency: (c: Cur) => { setCur(c); api.settings({ currency: c }).catch(() => {}); },
    toggleHidden: () => setHidden((h) => { lsSet("hidden", h ? "0" : "1"); return !h; }),
    openTx: (p?: TxPrefill) => setTx(p ?? {}),
    bump: () => setDataVersion((v) => v + 1),
  };

  return (
    <Ctx.Provider value={ctx}>
      <div className={`app ${privacy ? "privacy" : ""}`}>
        <nav className="sidebar" aria-label="Main">
          <div className="brand"><img src="/icon.svg" alt="" width="30" height="30" /><span className="brand-text"><b>Meridian</b><small>Markets, mapped</small></span></div>
          {TABS.map(({ id, label, Icon }) => (
            <a key={id} href={`#/${id}`} className={activeTab === id ? "on" : ""} aria-current={activeTab === id ? "page" : undefined}>
              <Icon size={19} /> {label}
              {id === "quant" && <AgentsBadge />}
            </a>
          )).flatMap((el, i) => (i === 0 ? [el, (
            <a key="analytics" href="#/analytics" className={`sub ${tab === "analytics" ? "on" : ""}`} aria-current={tab === "analytics" ? "page" : undefined}>
              <IChart size={17} /> Analytics
            </a>
          ), (
            <a key="plan" href="#/plan" className={`sub ${tab === "plan" ? "on" : ""}`} aria-current={tab === "plan" ? "page" : undefined}>
              <ITarget size={17} /> Plan
            </a>
          ), (
            <a key="goal" href="#/goal" className={`sub ${tab === "goal" ? "on" : ""}`} aria-current={tab === "goal" ? "page" : undefined}>
              <IFlag size={17} /> Goal
            </a>
          )] : TABS[i].id === "quant" && activeTab === "quant" ? [el, ...QUANT_SECTIONS.map((q) => (
            <a key={`q-${q.id}`} href={`#/quant/${q.id}`} className={`sub ${quantSection === q.id ? "on" : ""}`} aria-current={quantSection === q.id ? "page" : undefined}>
              {q.label}
            </a>
          ))] : [el]))}
          <div className="sidebar-foot">
            <div className="sec-chip">
              <IShield size={15} />
              {status.passkeys > 0 ? biometricLabel() : "Password + 2FA"} · {status.autolockMinutes === 0 ? "never locks" : status.autolockMinutes === -1 ? "locks when closed" : `locks in ${status.autolockMinutes ?? 5} min`}
            </div>
            <button className="ghost" onClick={lock}>Lock now</button>
          </div>
        </nav>
        <main className="main">
          <ErrorBoundary where={tab || "portfolio"}>
          {tab === "asset" && sub ? <AssetDetail symbol={sub} key={sub} /> :
            activeTab === "markets" ? <Markets /> :
            tab === "flow" ? <Flow initial={sub} /> :
            activeTab === "news" ? <News /> :
            activeTab === "quant" ? <QuantLab section={quantSection} symbol={quantSymbol} /> :
            activeTab === "account" ? <Account /> :
            tab === "analytics" ? <Analytics /> :
            tab === "plan" ? <Plan /> :
            tab === "goal" ? <Goal /> : <Portfolio />}
          </ErrorBoundary>
        </main>
        <nav className="tabbar" aria-label="Tabs">
          {TABS.map(({ id, label, Icon }) => (
            <a key={id} href={`#/${id}`} className={activeTab === id ? "on" : ""}>
              <span className="tab-icon"><Icon size={20} /></span>
              {label}
            </a>
          ))}
        </nav>
        <TxSheet prefill={tx} onClose={() => setTx(null)} />
        <ReauthSheet
          totp={status.totp !== false}
          open={!!reauth}
          onDone={(ok) => { reauth?.(ok); setReauth(null); }}
        />
        {privacy && <div className="privacy-shield"><img src="/icon.svg" alt="" width="64" height="64" /></div>}
      </div>
    </Ctx.Provider>
  );
}

function AgentsBadge() {
  const alerts = useAlerts();
  const n = (alerts ?? []).filter((a) => a.status !== "paused").length;
  return n > 0 ? <span className="nav-badge">{n}</span> : null;
}
