import { useEffect, useMemo, useState } from "react";
import { api, type Analytics as A, type Box3Year, type Targets } from "../api";
import { useApp } from "../context";
import { compact, money, ticker, type Cur } from "../format";
import { Legend, MultiChart } from "../components/MultiChart";
import { Card, ErrorNote, Segmented, Spinner } from "../components/ui";
import { usePortfolio } from "./Portfolio";
import { ViewSwitch } from "./Analytics";
import { useDesktop } from "../hooks";

const TYPE_LABEL: Record<string, string> = { crypto: "Crypto", stock: "Stocks", etf: "ETFs" };
const TYPE_COLOR: Record<string, string> = { crypto: "#bf5af2", stock: "#0a84ff", etf: "#ff9f0a" };
const lsGet = <T,>(k: string, d: T): T => { try { return { ...d, ...JSON.parse(localStorage.getItem(k) ?? "{}") }; } catch { return d; } };
const lsSet = (k: string, v: unknown) => { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* ignore */ } };
const num = (s: string) => Number(String(s).replace(",", "."));

export function Plan() {
  const { currency, setCurrency } = useApp();
  const desktop = useDesktop();
  const { data: pf, err } = usePortfolio();
  const [hist, setHist] = useState<A | null>(null);
  useEffect(() => { api.analytics("1Y").then(setHist).catch(() => setHist({ empty: true })); }, []);

  return (
    <div className="page plan">
      <header className="page-head">
        <div className="head-title"><h1 className="title-sm">Portfolio</h1></div>
        <div className="head-actions">
          {desktop && <ViewSwitch value="plan" />}
          <Segmented className="cur-seg" value={currency} onChange={setCurrency} options={[{ value: "EUR", label: desktop ? "€ EUR" : "€" }, { value: "USD", label: desktop ? "$ USD" : "$" }]} />
        </div>
      </header>
      {!desktop && <ViewSwitch value="plan" />}
      <ErrorNote error={err} />
      {!pf ? <div className="center"><Spinner /></div> : (
        <>
          <Projection start={currency === "EUR" ? pf.totals.value.eur : pf.totals.value.usd} cur={currency} hist={hist} />
          <Rebalance holdings={pf.holdings} cur={currency} hist={hist} />
          <Box3 />
        </>
      )}
    </div>
  );
}

// ======================= Projection cone =======================
function rng(seed: number) {
  return () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
}

function Projection({ start, cur, hist }: { start: number; cur: Cur; hist: A | null }) {
  const { hidden } = useApp();
  const desktop = useDesktop();
  const stats = hist && !hist.empty ? hist.stats[cur === "EUR" ? "eur" : "usd"] : null;
  const histReturn = stats?.cagr ?? stats?.totalReturn ?? null;
  const histVol = stats?.volatility ?? null;
  const [p, setP] = useState(() => lsGet("projection", {
    years: "10", monthly: "250", goal: String(Math.max(10000, Math.ceil((start * 2) / 10000) * 10000)), scenario: "moderate", vol: "",
  }));
  const [hover, setHover] = useState<number | null>(null);
  const [log, setLog] = useState(false);
  const update = (k: keyof typeof p, v: string) => setP((x) => { const n = { ...x, [k]: v }; lsSet("projection", n); return n; });

  const scenarios: Record<string, { label: string; r: number }> = {
    conservative: { label: "Careful 4%", r: 0.04 },
    moderate: { label: "Average 7%", r: 0.07 },
    optimistic: { label: "Strong 10%", r: 0.1 },
    ...(histReturn !== null ? { history: { label: `Your past ${(Math.max(-0.5, Math.min(0.5, histReturn)) * 100).toFixed(0)}%`, r: Math.max(-0.5, Math.min(0.5, histReturn)) } } : {}),
  };
  const r = (scenarios[p.scenario] ?? scenarios.moderate).r;
  const vol = num(p.vol) > 0 ? num(p.vol) / 100 : Math.min(0.9, Math.max(0.08, histVol ?? 0.18));
  const years = Math.max(1, Math.min(40, Math.round(num(p.years) || 10)));
  const monthly = Math.max(0, num(p.monthly) || 0);
  const goal = Math.max(0, num(p.goal) || 0);

  const sim = useMemo(() => {
    const months = years * 12, N = 2000;
    const mu = Math.log(1 + r) / 12 - (vol * vol) / 24, sd = vol / Math.sqrt(12);
    const rand = rng(42);
    const gauss = () => { const u = 1 - rand(), v = rand(); return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v); };
    const cols: Float64Array[] = Array.from({ length: months + 1 }, () => new Float64Array(N));
    for (let i = 0; i < N; i++) {
      let v = start;
      cols[0][i] = v;
      for (let m = 1; m <= months; m++) { v = v * Math.exp(mu + sd * gauss()) + monthly; cols[m][i] = v; }
    }
    const q = (arr: Float64Array, f: number) => arr[Math.min(N - 1, Math.floor(f * N))];
    const pct = cols.map((c) => { const s = Float64Array.from(c).sort(); return [q(s, 0.1), q(s, 0.25), q(s, 0.5), q(s, 0.75), q(s, 0.9)]; });
    const end = cols[months];
    const hit = goal > 0 ? end.reduce((a, v) => a + (v >= goal ? 1 : 0), 0) / N : null;
    const putIn = start + monthly * months;
    const below = end.reduce((a, v) => a + (v < putIn ? 1 : 0), 0) / N;
    const medianHit = goal > 0 ? pct.findIndex((x) => x[2] >= goal) : -1;
    const now = Date.now();
    const t = pct.map((_, m) => { const d = new Date(now); d.setMonth(d.getMonth() + m); return d.getTime(); });
    return { t, pct, hit, below, medianHit, deposits: pct.map((_, m) => start + monthly * m), putIn };
  }, [start, r, vol, years, monthly, goal]);

  const h = hover ?? sim.t.length - 1;
  const f = (v: number) => (hidden ? "••••" : money(v, cur, { decimals: 0 }));
  const col = (i: number) => sim.pct.map((x) => x[i]);
  const yearOf = (m: number) => new Date(sim.t[m]).getFullYear();

  return (
    <Card title="FUTURE PROJECTION · 2,000 simulated futures" className="proj">
      <div className="proj-form">
        <label>Years<input inputMode="numeric" value={p.years} onChange={(e) => update("years", e.target.value)} /></label>
        <label>Add per month<input inputMode="decimal" value={p.monthly} onChange={(e) => update("monthly", e.target.value)} /></label>
        <label>Goal<input inputMode="decimal" value={p.goal} onChange={(e) => update("goal", e.target.value)} /></label>
        <label>Volatility %<input inputMode="decimal" placeholder={`${(vol * 100).toFixed(0)} (yours)`} value={p.vol} onChange={(e) => update("vol", e.target.value)} /></label>
      </div>
      <Segmented size="sm" className="scen" value={p.scenario in scenarios ? p.scenario : "moderate"} onChange={(v) => update("scenario", v)}
        options={Object.entries(scenarios).map(([k, v]) => ({ value: k, label: v.label }))} />

      <div className="proj-kpis">
        <div><span className="label">CHANCE OF GOAL</span><b className={sim.hit !== null && sim.hit >= 0.5 ? "up" : "warn"}>{sim.hit === null ? "—" : `${Math.round(sim.hit * 100)}%`}</b>
          <small>{goal ? `${f(goal)} by ${yearOf(sim.t.length - 1)}` : "Set a goal"}</small></div>
        <div><span className="label">LIKELY (MEDIAN)</span><b>{f(sim.pct[sim.t.length - 1][2])}</b><small>{sim.medianHit > 0 ? `goal reached around ${yearOf(sim.medianHit)}` : "goal not reached in median"}</small></div>
        <div><span className="label">RANGE 10–90%</span><b className="small-b">{f(sim.pct[sim.t.length - 1][0])} – {f(sim.pct[sim.t.length - 1][4])}</b><small>8 in 10 futures land here</small></div>
        <div><span className="label">BELOW WHAT YOU PUT IN</span><b className={sim.below > 0.2 ? "down" : ""}>{Math.round(sim.below * 100)}%</b><small>{f(sim.putIn)} deposited</small></div>
      </div>

      <Legend items={[
        { key: "m", name: "Median", color: "#f5f5f7", value: f(col(2)[h]) },
        { key: "b", name: "25–75%", color: "rgba(10,132,255,.55)", value: `${f(col(1)[h])} – ${f(col(3)[h])}` },
        { key: "o", name: "10–90%", color: "rgba(10,132,255,.25)" },
        { key: "d", name: "Deposits only", color: "#8e8e93", value: f(sim.deposits[h]), dash: true },
      ]} />
      <MultiChart
        t={sim.t} height={desktop ? 300 : 230} hover={hover} onHover={setHover} logScale={log}
        xFmt={(t) => String(new Date(t).getFullYear())} yFmt={(v) => (hidden ? "" : compact(v, cur))}
        bands={[
          { upper: col(4), lower: col(0), color: "rgba(10,132,255,.13)" },
          { upper: col(3), lower: col(1), color: "rgba(10,132,255,.25)" },
        ]}
        guides={goal ? [{ v: goal, label: `goal ${hidden ? "" : compact(goal, cur)}`, color: "#32d74b" }] : []}
        series={[
          { name: "Median", values: col(2), color: "#f5f5f7", width: 2.2, fmt: f },
          { name: "90th pct", values: col(4), color: "rgba(10,132,255,.6)", width: 1, fmt: f },
          { name: "10th pct", values: col(0), color: "rgba(10,132,255,.6)", width: 1, fmt: f },
          { name: "Deposits only", values: sim.deposits, color: "#8e8e93", dash: "4 4", width: 1.3, fmt: f },
        ]}
      />
      <div className="proj-foot">
        <label className="check small"><input type="checkbox" checked={log} onChange={(e) => setLog(e.target.checked)} /> log scale</label>
        <p className="hint">Each future grows at {(r * 100).toFixed(1)}% a year on average with {(vol * 100).toFixed(0)}% yearly swings (from your last year of data unless you set it), plus your monthly deposit. Not a prediction: a way to see the spread of what could happen.</p>
      </div>
    </Card>
  );
}

// ======================= Rebalancing =======================
function Rebalance({ holdings, cur, hist }: { holdings: { symbol: string; type: string; value: { usd: number; eur: number } }[]; cur: Cur; hist: A | null }) {
  const { hidden } = useApp();
  const desktop = useDesktop();
  const [targets, setTargets] = useState<Targets | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [cash, setCash] = useState("1000");
  const [full, setFull] = useState(false);
  const [msg, setMsg] = useState<unknown>(null);
  const [hover, setHover] = useState<number | null>(null);
  useEffect(() => { api.targets().then((t) => { setTargets(t); setDraft(Object.fromEntries(Object.entries(t.weights).map(([k, v]) => [k, String(v)]))); }).catch(setMsg); }, []);
  if (!targets) return <Card title="REBALANCING"><Spinner /></Card>;

  const c = cur === "EUR" ? "eur" : "usd";
  const mode = targets.mode;
  const buckets = mode === "type"
    ? ["etf", "stock", "crypto"].map((k) => ({ key: k, label: TYPE_LABEL[k], color: TYPE_COLOR[k], value: holdings.filter((h) => h.type === k).reduce((s, h) => s + h.value[c], 0) }))
    : holdings.map((h, i) => ({ key: h.symbol, label: ticker(h.symbol).split(".")[0], color: ["#ff9f0a", "#0a84ff", "#bf5af2", "#32d74b", "#64d2ff", "#ff375f", "#ffd60a", "#a1a1a6"][i % 8], value: h.value[c] }));
  const total = buckets.reduce((s, b) => s + b.value, 0) || 1;
  const w = (k: string) => num(draft[k] ?? "0") || 0;
  const sumW = buckets.reduce((s, b) => s + w(b.key), 0);
  const add = Math.max(0, num(cash) || 0);
  const after = total + add;
  const deficits = buckets.map((b) => Math.max(0, (w(b.key) / 100) * after - b.value));
  const defSum = deficits.reduce((a, b) => a + b, 0);
  const plan = buckets.map((b, i) => {
    const target = (w(b.key) / 100) * after;
    const trade = full ? target - b.value
      : defSum >= add ? (defSum ? (add * deficits[i]) / defSum : 0) : deficits[i] + (add - defSum) * (w(b.key) / 100);
    return { ...b, cw: b.value / total, tw: w(b.key) / 100, trade };
  });
  const maxDrift = Math.max(...plan.map((p) => Math.abs(p.cw - p.tw)));
  const f = (v: number) => (hidden ? "••••" : money(v, cur, { decimals: 0 }));

  const save = async (m = mode, weights = Object.fromEntries(buckets.map((b) => [b.key, w(b.key)]))) => {
    setMsg(null);
    try { await api.saveTargets({ mode: m, weights }); setTargets({ mode: m, weights }); setMsg("Saved"); } catch (e) { setMsg(e); }
  };
  const switchMode = (m: "type" | "asset") => {
    const keys = m === "type" ? ["etf", "stock", "crypto"] : holdings.map((h) => h.symbol);
    const even = Object.fromEntries(keys.map((k, i) => [k, String(i === 0 ? 100 - Math.floor(100 / keys.length) * (keys.length - 1) : Math.floor(100 / keys.length))]));
    setDraft(even);
    setTargets({ mode: m, weights: Object.fromEntries(Object.entries(even).map(([k, v]) => [k, Number(v)])) });
  };

  // Allocation history (by asset class) from the last year.
  const histOk = hist && !hist.empty && mode === "type";
  const stack = histOk ? (() => {
    const a = hist.allocByType;
    const c1 = a.crypto, c2 = a.crypto.map((x, k) => x + a.stock[k]), c3 = c2.map((x, k) => x + a.etf[k]);
    return { c1, c2, c3, zero: a.crypto.map(() => 0) };
  })() : null;

  return (
    <Card title="REBALANCING" action={<Segmented size="sm" value={mode} onChange={switchMode} options={[{ value: "type", label: "By class" }, { value: "asset", label: "By asset" }]} />}>
      <div className="rb-grid">
        <div className="rb-rows">
          {plan.map((p) => {
            const drift = (p.cw - p.tw) * 100;
            return (
              <div key={p.key} className="rb-row">
                <span className="rb-name"><i style={{ background: p.color }} />{p.label}</span>
                <div className="bullet" aria-label={`${p.label}: ${(p.cw * 100).toFixed(1)}% now, target ${(p.tw * 100).toFixed(0)}%`}>
                  <span className="bullet-fill" style={{ width: `${Math.min(100, p.cw * 100)}%`, background: p.color }} />
                  <span className="bullet-target" style={{ left: `${Math.min(100, p.tw * 100)}%` }} />
                </div>
                <span className="rb-now">{(p.cw * 100).toFixed(1)}%</span>
                <label className="rb-target"><span className="sr-only">Target for {p.label}</span>
                  <input inputMode="decimal" value={draft[p.key] ?? ""} onChange={(e) => setDraft((d) => ({ ...d, [p.key]: e.target.value }))} />%
                </label>
                <span className={`rb-drift ${Math.abs(drift) > 5 ? "warn" : "muted"}`}>{drift >= 0 ? "+" : "−"}{Math.abs(drift).toFixed(1)} pt</span>
              </div>
            );
          })}
          <div className="rb-sum">
            <span className={Math.abs(sumW - 100) > 0.5 ? "down" : "muted"}>Targets add up to {sumW.toFixed(0)}%</span>
            <button type="button" className="ghost small" disabled={Math.abs(sumW - 100) > 0.5} onClick={() => save()}>Save targets</button>
          </div>
          <ErrorNote error={msg instanceof Error ? msg : null} />
          {msg === "Saved" && <span className="small up">Targets saved.</span>}
        </div>

        <div className="rb-plan">
          <div className="rb-cash">
            <label>I want to invest<input inputMode="decimal" value={cash} onChange={(e) => setCash(e.target.value)} /></label>
            <label className="check small"><input type="checkbox" checked={full} onChange={(e) => setFull(e.target.checked)} /> also sell to rebalance fully</label>
          </div>
          <ul className="list rb-trades">
            {plan.filter((p) => Math.abs(p.trade) >= 1).sort((a, b) => b.trade - a.trade).map((p) => (
              <li key={p.key} className="row">
                <span className={`tx-pill ${p.trade >= 0 ? "tx-buy" : "tx-sell"}`}>{p.trade >= 0 ? "Buy" : "Sell"}</span>
                <span className="row-main"><b>{p.label}</b></span>
                <b>{f(Math.abs(p.trade))}</b>
              </li>
            ))}
            {plan.every((p) => Math.abs(p.trade) < 1) && <li className="muted small pad">Enter an amount to see how to split it.</li>}
          </ul>
          <p className="hint">{maxDrift < 0.02 ? "You're within 2 points of every target. Nice and balanced." : `Biggest drift: ${(maxDrift * 100).toFixed(1)} points. New money goes to what's furthest below target first.`}</p>
        </div>
      </div>

      {stack && hist && !hist.empty && (
        <>
          <div className="mc-sep" />
          <Legend items={["crypto", "stock", "etf"].map((k) => ({ key: k, name: `${TYPE_LABEL[k]} (target ${w(k).toFixed(0)}%)`, color: TYPE_COLOR[k] }))} />
          <MultiChart
            t={hist.t} height={desktop ? 180 : 150} hover={hover} onHover={setHover} yDomain={[0, 1]} yFmt={(v) => `${Math.round(v * 100)}%`}
            xFmt={(t) => new Date(t).toLocaleDateString("en-US", { month: "short", year: "2-digit" })}
            title={<span className="label">ALLOCATION OVER THE LAST YEAR · dashed lines = targets</span>}
            bands={[
              { upper: stack.c1, lower: stack.zero, color: "rgba(191,90,242,.55)" },
              { upper: stack.c2, lower: stack.c1, color: "rgba(10,132,255,.5)" },
              { upper: stack.c3, lower: stack.c2, color: "rgba(255,159,10,.5)" },
            ]}
            guides={[{ v: w("crypto") / 100, color: "#bf5af2" }, { v: (w("crypto") + w("stock")) / 100, color: "#0a84ff" }]}
            series={[
              { name: "Crypto", values: hist.allocByType.crypto, color: "transparent", width: 0, fmt: (v) => `${(v * 100).toFixed(1)}%` },
              { name: "Stocks", values: hist.allocByType.stock, color: "transparent", width: 0, fmt: (v) => `${(v * 100).toFixed(1)}%` },
              { name: "ETFs", values: hist.allocByType.etf, color: "transparent", width: 0, fmt: (v) => `${(v * 100).toFixed(1)}%` },
            ]}
          />
        </>
      )}
    </Card>
  );
}

// ======================= Box 3 =======================
function Box3() {
  const { hidden } = useApp();
  const [years, setYears] = useState<Box3Year[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [open, setOpen] = useState<number | null>(null);
  const [cfg, setCfg] = useState(() => lsGet("box3", { free: "57684", rate: "5.88", tax: "36", partner: false }));
  useEffect(() => { api.box3().then((r) => setYears(r.years)).catch(setErr); }, []);
  const upd = (k: keyof typeof cfg, v: string | boolean) => setCfg((c) => { const n = { ...c, [k]: v }; lsSet("box3", n); return n; });
  const free = (num(cfg.free) || 0) * (cfg.partner ? 2 : 1);
  const est = (v: number) => Math.max(0, v - free) * ((num(cfg.rate) || 0) / 100) * ((num(cfg.tax) || 0) / 100);
  const f = (v: number | null) => (v === null ? "—" : hidden ? "••••" : money(v, "EUR", { decimals: 0 }));

  const exportCsv = () => {
    if (!years) return;
    const lines = ["year,peildatum,symbol,name,quantity,value_eur"];
    for (const y of years) for (const i of y.items) lines.push([y.year, new Date(y.date).toISOString().slice(0, 10), i.symbol, `"${i.name.replace(/"/g, '""')}"`, i.qty, i.eur?.toFixed(2) ?? ""].join(","));
    const url = URL.createObjectURL(new Blob([lines.join("\n")], { type: "text/csv" }));
    const a = document.createElement("a");
    a.href = url; a.download = "box3-peildatum-values.csv"; a.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  };

  return (
    <Card title="BOX 3 · VALUE ON 1 JANUARY" action={<button type="button" className="link small" onClick={exportCsv} disabled={!years?.length}>Export CSV</button>}>
      <ErrorNote error={err} />
      {!years ? <Spinner /> : years.length === 0 ? <p className="muted small">No holdings yet.</p> : (
        <>
          <ul className="list box3">
            {years.map((y) => (
              <li key={y.year} className="box3-year">
                <button type="button" className="row clickable box3-head" aria-expanded={open === y.year} onClick={() => setOpen(open === y.year ? null : y.year)}>
                  <span className="row-main">
                    <b>1 January {y.year} {y.estimate && <span className="chip sm">estimate · today's prices</span>}</b>
                    <span className="muted">{y.items.length} assets{!y.complete && " · some prices missing"}</span>
                  </span>
                  <span className="row-end"><b>{f(y.totalEur)}</b><span className="muted tiny">tax ≈ {f(est(y.totalEur))}</span></span>
                </button>
                {open === y.year && (
                  <ul className="box3-items">
                    {y.items.map((i) => (
                      <li key={i.symbol}><span>{i.name}</span><span className="muted">{i.qty.toLocaleString("en-US", { maximumFractionDigits: 6 })}</span><b>{f(i.eur)}</b></li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          <div className="box3-cfg">
            <label>Tax-free allowance €<input inputMode="decimal" value={cfg.free} onChange={(e) => upd("free", e.target.value)} /></label>
            <label>Deemed return %<input inputMode="decimal" value={cfg.rate} onChange={(e) => upd("rate", e.target.value)} /></label>
            <label>Tax rate %<input inputMode="decimal" value={cfg.tax} onChange={(e) => upd("tax", e.target.value)} /></label>
            <label className="check small"><input type="checkbox" checked={cfg.partner} onChange={(e) => upd("partner", e.target.checked)} /> fiscal partner (double allowance)</label>
          </div>
          <p className="hint">Indication only. Box 3 also counts savings and debts, which this app doesn't track. Rates are pre-filled with the 2025 figures I know of. Check belastingdienst.nl for your year and adjust above.</p>
        </>
      )}
    </Card>
  );
}
