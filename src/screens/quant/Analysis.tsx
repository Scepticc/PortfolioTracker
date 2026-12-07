// Deep quant analysis of one asset: data loading, the trade plan helpers and the full
// "details" section (orders, key levels, checklist, indicators, odds, seasonality).
import { useEffect, useMemo, useState } from "react";
import { api, type Alert, type EventsResult, type Series, type SignalLogRow } from "../../api";
import { eventRisk } from "../../quant/events";
import { history } from "../../quant/data";
import { withLivePrice } from "../../quant/live";
import { trackRecord, type TrackRecord } from "../../quant/record";
export { withLivePrice };
import { deepAnalyze, SOURCE_LABEL, WEIGHT_LABEL, type DeepReport, type Zone } from "../../quant/deep";
import { Card } from "../../components/ui";
import { useApp } from "../../context";
import { dateShort, money, ticker } from "../../format";
import { usePortfolio } from "../Portfolio";
import { num, pctS, useUniverse } from "./shared";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
export const pc0 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${Math.round(v * 100)}%`);

export interface Meta { symbol: string; name: string; currency: string; type: string }
export interface ReportState { meta: Meta; r: DeepReport | null; daily: Series; weekly: Series | null; live: { price: number; time: number } | null; bench: Series | null; benchName: string; events: EventsResult | null }

const DAY = 86_400_000;


/** Load 2 years of daily and all-time weekly prices plus the live quote, and run the deep analysis. The live price refreshes every minute. */
export function useReport(symbol: string | null) {
  const [state, setState] = useState<ReportState | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [tick, setTick] = useState(0);
  const { list } = useUniverse();
  useEffect(() => {
    if (!symbol) return;
    const id = setInterval(() => { if (!document.hidden) setTick((x) => x + 1); }, 60_000);
    return () => clearInterval(id);
  }, [symbol]);
  useEffect(() => { setState(null); setErr(null); }, [symbol]);
  useEffect(() => {
    if (!symbol) return;
    let live = true;
    const known = list?.find((a) => a.symbol === symbol);
    api.asset(symbol).catch(() => null).then(async (detail) => {
      const q = detail?.quote;
      if (!known && !q) throw new Error(`Could not load ${symbol}`);
      const meta: Meta = known
        ? { symbol, name: known.name, currency: known.currency, type: known.type }
        : { symbol, name: q!.name, currency: q!.currency, type: q!.type };
      const benchSym = meta.type === "crypto" ? (symbol === "BTC-USD" ? "^GSPC" : "BTC-USD") : "^GSPC";
      const [d0, w0, b, ev] = await Promise.all([
        history(symbol, "2Y"), history(symbol, "ALL").catch(() => null), history(benchSym, "2Y").catch(() => null),
        eventsFor(symbol),
      ]);
      const d = withLivePrice(d0, q?.price, q?.time, DAY);
      const w = w0 ? withLivePrice(w0, q?.price, q?.time, 7 * DAY) : null;
      const benchName = benchSym === "^GSPC" ? "S&P 500" : "Bitcoin";
      const inf = ev?.info[symbol];
      const risk = ev && meta.type === "stock" ? eventRisk(ev.events, symbol, { hasEarnings: true, avgMove: inf?.avgMove ?? null }) : null;
      const r = deepAnalyze(d, w, b, benchName, { events: risk });
      const lq = q && Number.isFinite(q.price) && q.price > 0 ? { price: q.price, time: q.time ?? Date.now() } : null;
      if (live) setState({ meta, r, daily: d, weekly: w, live: lq, bench: b, benchName, events: ev });
    }).catch((e) => live && setErr(e));
    return () => { live = false; };
  }, [symbol, !!list, tick]); // eslint-disable-line react-hooks/exhaustive-deps
  return { state, err };
}

/** Events for one asset (plus macro), cached for 10 minutes so the per-minute refresh stays cheap. */
const evCache = new Map<string, { at: number; v: EventsResult | null }>();
async function eventsFor(symbol: string) {
  const hit = evCache.get(symbol);
  if (hit && Date.now() - hit.at < 10 * 60_000) return hit.v;
  const v = await api.events(symbol, 30).catch(() => null);
  evCache.set(symbol, { at: Date.now(), v });
  return v;
}

const records = new Map<string, TrackRecord | null>();
/**
 * The replayed track record of the signal for this asset (computed once per asset per day,
 * in small chunks so the app stays responsive), plus the live log of signal changes that the
 * background watcher recorded.
 */
export function useTrackRecord(state: ReportState | null) {
  const [rec, setRec] = useState<TrackRecord | null | undefined>(undefined);
  const [log, setLog] = useState<SignalLogRow[] | null>(null);
  const sym = state?.meta.symbol, day = state ? Math.floor(state.daily.t[state.daily.t.length - 1] / DAY) : 0;
  useEffect(() => {
    if (!state || !sym) return;
    const key = `${sym}|${day}`;
    if (records.has(key)) { setRec(records.get(key)!); return; }
    setRec(undefined);
    const ac = new AbortController();
    trackRecord(state.daily, state.weekly, state.bench, state.benchName, { signal: ac.signal })
      .then((r) => { if (ac.signal.aborted) return; records.set(key, r); setRec(r); })
      .catch(() => { if (!ac.signal.aborted) setRec(null); });
    return () => ac.abort();
  }, [sym, day]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!sym) return;
    let live = true;
    api.signalLog(sym).then((x) => live && setLog(x.log)).catch(() => live && setLog([]));
    return () => { live = false; };
  }, [sym]);
  return { rec, log };
}

/** A price level from the plan that can carry an alert (buy levels, stop, first target). */
export interface PlanLevel { key: string; label: string; price: number; condition: "above" | "below" }

/** Level alerts for the plan, the 1%-risk position size, and alert toggles. */
export function usePlan(meta: Meta, r: DeepReport) {
  const { bump } = useApp();
  const { data: pf } = usePortfolio();
  const [note, setNote] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const P = r.plan;
  const levels = useMemo<PlanLevel[]>(() => [
    ...P.tiers.filter((t) => !t.now).map((t, i) => ({ key: `B${i + 1}`, label: `Buy ${i + 1}`, price: t.limit, condition: "below" as const })),
    ...(P.stop !== null ? [{ key: "SL", label: "Stop", price: P.stop, condition: "below" as const }] : []),
    ...(P.targets[0] ? [{ key: "T1", label: "Target 1", price: P.targets[0].price, condition: "above" as const }] : []),
  ], [P]);
  const reload = () => api.alerts()
    .then((a) => setAlerts(a.alerts.filter((x) => x.symbol === meta.symbol && (x.condition === "above" || x.condition === "below"))))
    .catch(() => setAlerts([]));
  useEffect(() => { reload(); }, [meta.symbol]); // eslint-disable-line react-hooks/exhaustive-deps
  // An alert "belongs" to a level when it watches the same direction within 1.5% of it
  // (the plan levels move a little from day to day).
  const alertFor = (lv: PlanLevel) => alerts?.find((a) => a.status === "watching" && a.condition === lv.condition && Math.abs(a.threshold / lv.price - 1) < 0.015) ?? null;
  const add = (lv: PlanLevel) => api.addAlert({ symbol: meta.symbol, condition: lv.condition, threshold: Number(lv.price.toPrecision(6)), note: `Plan · ${lv.key} ${lv.label}` });
  const toggle = async (lv: PlanLevel) => {
    setBusy(lv.key);
    try {
      const a = alertFor(lv);
      if (a) { await api.deleteAlert(a.id); setNote(`Alert at ${lv.label.toLowerCase()} removed.`); }
      else { await add(lv); setNote(`You'll get a push when ${ticker(meta.symbol)} ${lv.condition === "below" ? "drops to" : "rises to"} ${money(lv.price, meta.currency)}.`); }
      await reload(); bump();
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not update the alert"); }
    setBusy(null);
  };
  const alertTiers = async () => {
    setBusy("all");
    try {
      const todo = levels.filter((lv) => lv.key.startsWith("B") && !alertFor(lv));
      for (const lv of todo) await add(lv);
      setNote(todo.length ? `Done: you'll get a push when ${ticker(meta.symbol)} reaches each buy level.` : "All buy levels already have an alert.");
      await reload(); bump();
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not create alerts"); }
    setBusy(null);
  };
  const size = useMemo(() => {
    if (!pf || P.avgEntry === null || P.stop === null) return null;
    const totUsd = (pf.totals.total ?? pf.totals.value).usd;
    const toCur = meta.currency === "USD" ? 1 : meta.currency === "EUR" && pf.eurUsd ? 1 / pf.eurUsd : null;
    if (!toCur || !totUsd) return null;
    const risk = P.avgEntry - P.stop;
    const raw = (0.01 * totUsd * toCur) / risk, cap = (0.2 * totUsd * toCur) / P.avgEntry;
    const units = Math.min(raw, cap);
    return { units, value: units * P.avgEntry, capped: raw > cap, share: (units * P.avgEntry) / (totUsd * toCur) };
  }, [pf, P, meta.currency]);
  return { alertTiers, size, note, levels, alertFor, toggle, busy, alerts };
}

type Rec = ReturnType<typeof useTrackRecord>;
const months = (a: number, b: number) => Math.max(1, Math.round((b - a) / (30.4 * DAY)));

/** One line for the plan panel: how this signal did on this asset in the past. */
export function TrackLine({ sym, rec }: { sym: string; rec: Rec["rec"] }) {
  if (rec === undefined) return <p className="tp-track muted">Checking how past signals on {ticker(sym)} worked out…</p>;
  if (!rec) return <p className="tp-track muted">Not enough history yet for a track record.</p>;
  const b = rec.buy;
  if (!b.n) return <p className="tp-track muted">No buy signals on {ticker(sym)} in the last {months(rec.from, rec.to)} months.</p>;
  const good = b.up !== null && rec.all.up !== null && b.up > rec.all.up;
  return (
    <p className="tp-track">
      <span className="label">Track record</span>
      Buy signals on {ticker(sym)}: <b className={good ? "u" : "d"}>{Math.round((b.up ?? 0) * b.n)} of {b.n}</b> higher after {rec.horizon} days
      {b.med !== null && <> · median <b className={b.med >= 0 ? "u" : "d"}>{pctS(b.med)}</b></>}
      <span className="muted"> (all days: {pc0(rec.all.up)})</span>
    </p>
  );
}

/** Full track record: replayed signals, their outcomes and the live log of changes. */
export function TrackCard({ meta, rec, log }: { meta: Meta; rec: Rec["rec"]; log: Rec["log"] }) {
  const m = (v: number) => (v >= 1000 ? Math.round(v).toLocaleString("en-US") : money(v, meta.currency));
  const row = (label: string, b: TrackRecord["buy"]) => (
    <tr><td>{label}</td><td>{b.n}</td><td>{pc0(b.up)}</td><td className={b.med === null ? "" : b.med >= 0 ? "u" : "d"}>{pctS(b.med)}</td><td>{pc0(b.hitTarget)}</td></tr>
  );
  return (
    <Card className="qa-track" title="TRACK RECORD">
      {rec === undefined ? <p className="muted small">Replaying past signals…</p> : !rec ? <p className="muted small">Not enough history yet (needs about 14 months).</p> : (
        <>
          <p className="hint">The signal replayed over the last {months(rec.from, rec.to)} months, each time using only the prices known on that day. A signal counts once, when it starts.</p>
          <table className="qa-ttable">
            <thead><tr><th /><th>Signals</th><th>Higher after {rec.horizon}d</th><th>Median</th><th>Target before stop</th></tr></thead>
            <tbody>
              {row("Buy signals", rec.buy)}
              {row("Avoid / weak", rec.avoid)}
              <tr className="muted"><td>Any day</td><td>{rec.all.n}</td><td>{pc0(rec.all.up)}</td><td>{pctS(rec.all.med)}</td><td>—</td></tr>
            </tbody>
          </table>
          {rec.events.length > 0 && (
            <ul className="qa-events">
              {rec.events.slice(0, 8).map((e) => (
                <li key={e.t}>
                  <span className="mono muted nowrap">{new Date(e.t).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "2-digit" })}</span>
                  <b className={e.tone === "up" ? "u" : "d"}>{e.label}</b>
                  <span className="mono">{m(e.price)}</span>
                  <span className={`mono ${e.fwd === null ? "muted" : e.fwd >= 0 ? "u" : "d"}`}>{e.fwd === null ? "running" : pctS(e.fwd)}</span>
                  <span className="muted small">{e.hit === "target" ? "hit target" : e.hit === "stop" ? "hit stop" : e.hit === "open" ? "open" : ""}</span>
                </li>
              ))}
            </ul>
          )}
        </>
      )}
      <div className="qa-live">
        <span className="label">Live log</span>
        {log === null ? <p className="muted small">Loading…</p> : !log.length
          ? <p className="muted small">The background watcher checks this asset every 20–60 minutes and logs each signal change here. You get a push when it changes (at most once a day).</p>
          : <ul className="qa-events">{log.slice(0, 10).map((x) => (
              <li key={x.at}>
                <span className="mono muted nowrap">{dateShort(x.at)}</span>
                <b className={x.tone === "up" ? "u" : x.tone === "down" ? "d" : ""}>{x.from_label ? `${x.from_label} → ${x.label}` : `${x.label} (start)`}</b>
                <span className="mono">{m(x.price)}</span>
              </li>
            ))}</ul>}
      </div>
    </Card>
  );
}

/** Everything behind "Full analysis". */
export function Details({ meta, r, size, track }: { meta: Meta; r: DeepReport; size: ReturnType<typeof usePlan>["size"]; track?: Rec }) {
  const m = (v: number) => money(v, meta.currency);
  const P = r.plan;
  return (
    <>
      {track && <TrackCard meta={meta} rec={track.rec} log={track.log} />}
          <div className="qa-grid">
            <div className="qa-col">
        <Card className="qa-ladder" title="KEY LEVELS">
          <Ladder r={r} fmt={m} />
          <p className="hint">Strength combines how many methods point at the zone with how it held up in the past. “Buyers early” means past bounces turned before reaching the middle of the zone, which is why the buy orders sit a little above it.</p>
        </Card>
            </div>
            <div className="qa-col">
        <Card className="qa-plan" title="GAME PLAN">
          {P.status === "no_support" ? <p className="muted">No support zone is strong enough to buy against. Wait for price to build a base.</p> : (
            <>
              <p className={`qa-status ${P.status}`}>
                {P.status === "in_zone" ? "Price is in the first buy zone now" : P.status === "near" ? "Close to the first buy level: orders can go in" : "Waiting: price is above the buy levels"}
              </p>
              <div className="qa-plan-scroll">
                <table className="qa-orders">
                  <thead><tr><th>Order</th><th>Limit</th><th>Size</th><th>Fill 1M</th></tr></thead>
                  <tbody>
                    {P.tiers.map((t, i) => (
                      <tr key={i} title={`Zone ${m(t.zone.lo)}–${m(t.zone.hi)} · strength ${t.zone.strength}`}>
                        <td className="buy">BUY {i + 1}</td><td>{t.now ? "now" : m(t.limit)}</td><td>{Math.round(t.weight * 100)}%</td><td>{t.now ? "active" : pc0(t.fillProb20)}</td>
                      </tr>
                    ))}
                    <tr className="sum"><td>Avg entry</td><td>{m(P.avgEntry!)}</td><td colSpan={2}>100%</td></tr>
                    <tr><td className="down">Stop</td><td className="down">{m(P.stop!)}</td><td colSpan={2} className="down">{pctS(P.stop! / P.avgEntry! - 1)}</td></tr>
                    {P.targets.map((t, i) => (
                      <tr key={`t${i}`} title={t.why}><td className="up">Target {i + 1}</td><td className="up">{m(t.price)}</td><td colSpan={2} className="muted">{pctS(t.price / P.avgEntry! - 1)} · {t.rr.toFixed(1)}R</td></tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="qa-notes">
                <p><b>Buy levels.</b> {P.tiers.map((t, i) => `Buy ${i + 1}: ${t.why[0]}`).join(". ")}.</p>
                <p><b>Stop.</b> {P.stopWhy.join("; ")}.</p>
                {size && <p><b>Size for 1% portfolio risk{size.capped ? " (capped at 20%)" : ""}:</b> <span className="mono">{size.units < 1 ? size.units.toFixed(4) : size.units.toFixed(size.units < 10 ? 2 : 0)} units ≈ {m(size.value)}</span> · {(size.share * 100).toFixed(1)}% of portfolio</p>}
              </div>
              {P.breakout && <p className="qa-alt small"><b>Breakout alternative:</b> buy-stop at {m(P.breakout.trigger)}. {P.breakout.why}.</p>}
            </>
          )}
        </Card>        <Card className="qa-check" title={`CHECKLIST · SCORE ${r.verdict.score > 0 ? "+" : ""}${r.verdict.score}`}>
          {([3, 2, 1] as const).map((w) => {
            const items = r.checklist.filter((c) => c.weight === w);
            if (!items.length) return null;
            return (
              <div key={w} className="qa-cgroup">
                <div className="qa-cgroup-h"><span>{WEIGHT_LABEL[w]}</span><span className="mono">{items.filter((c) => c.ok).length}/{items.length} · counts {w}×</span></div>
                <ul className="qa-checklist">
                  {items.map((c, i) => <li key={i} className={c.ok === true ? "ok" : c.ok === false ? "bad" : "na"}><span>{c.ok === true ? "PASS" : c.ok === false ? "FAIL" : "N/A"}</span>{c.text}</li>)}
                </ul>
              </div>
            );
          })}
        </Card>
            </div>
          </div>
      <div className="qa-cards">
        <Card title="TREND & STRUCTURE">
          <dl className="qa-kv">
            <div><dt>Structure</dt><dd>{r.structure.text}</dd></div>
            <div><dt>Order of averages</dt><dd className="small">{r.structure.maStack}</dd></div>
            <div><dt>200-day slope (1 month)</dt><dd className={r.structure.s200Slope === null ? "" : r.structure.s200Slope >= 0 ? "up" : "down"}>{pctS(r.structure.s200Slope, 2)}</dd></div>
            <div><dt>ADX · +DI / −DI</dt><dd>{num(r.structure.adx, 0)} · {num(r.structure.pdi, 0)} / {num(r.structure.mdi, 0)}</dd></div>
            <div><dt>21-EMA · 50 · 200-day</dt><dd className="mono small">{[r.structure.ema21, r.structure.sma50, r.structure.sma200].map((v) => (v === null ? "—" : m(v))).join(" · ")}</dd></div>
            {r.structure.wk200 !== null && <div><dt>200-week average</dt><dd className="mono">{m(r.structure.wk200)} <small>({pctS(r.price / r.structure.wk200 - 1)})</small></dd></div>}
            <div><dt>From all-time high</dt><dd className="down">{pctS(r.drawdown.fromAth)} <small className="muted">{r.drawdown.daysSinceAth !== null ? `(${r.drawdown.daysSinceAth} days ago)` : ""}</small></dd></div>
            <div><dt>From 52-week high</dt><dd>{pctS(r.drawdown.fromHi52)}</dd></div>
            {r.rs && <div><dt>vs {r.rs.bench} 3M · 6M</dt><dd><span className={(r.rs.d3m ?? 0) >= 0 ? "up" : "down"}>{pctS(r.rs.d3m)}</span> · <span className={(r.rs.d6m ?? 0) >= 0 ? "up" : "down"}>{pctS(r.rs.d6m)}</span></dd></div>}
          </dl>
        </Card>
        <Card title="MOMENTUM">
          <dl className="qa-kv">
            <div><dt>RSI (14)</dt><dd><Gauge v={r.momentum.rsi} lo={30} hi={70} /> {num(r.momentum.rsi, 0)}</dd></div>
            <div><dt>Stochastic %K / %D</dt><dd><Gauge v={r.momentum.stochK} lo={20} hi={80} /> {num(r.momentum.stochK, 0)} / {num(r.momentum.stochD, 0)}</dd></div>
            <div><dt>MACD</dt><dd>{r.momentum.macdUp === null ? "—" : `${r.momentum.macdUp ? "above" : "below"} signal${r.momentum.macdCrossDays !== null ? `, crossed ${r.momentum.macdCrossDays} days ago` : ""}`}</dd></div>
            <div><dt>Return 1M · 3M · 6M</dt><dd className="mono small">{pctS(r.momentum.roc1m)} · {pctS(r.momentum.roc3m)} · {pctS(r.momentum.roc6m)}</dd></div>
            {r.momentum.divergences.map((d, i) => <div key={i} className="wide"><dt className={d.kind === "bullish" ? "up" : "down"}>{d.kind === "bullish" ? "▲" : "▼"} Divergence</dt><dd className="small">{d.text}</dd></div>)}
          </dl>
        </Card>
        <Card title="VOLATILITY & EXPECTED MOVE">
          <dl className="qa-kv">
            <div><dt>Daily range (ATR)</dt><dd>{(r.atrPct * 100).toFixed(2)}% · higher than {pc0(r.volatility.atrPctile)} of last year</dd></div>
            <div><dt>Volatility 20d · 100d</dt><dd>{(r.volatility.hv20 * 100).toFixed(0)}% · {(r.volatility.hv100 * 100).toFixed(0)}% <small className="muted">{r.volatility.hv20 > r.volatility.hv100 * 1.15 ? "expanding" : r.volatility.hv20 < r.volatility.hv100 * 0.85 ? "calming" : "normal"}</small></dd></div>
            <div><dt>Bollinger squeeze</dt><dd>{r.volatility.squeeze ? <b className="up">Yes: bands are tight, a big move often follows</b> : `no (band width at ${pc0(r.volatility.bbWidthPctile)} of the year)`}</dd></div>
            <div><dt>Likely range in 1 week</dt><dd className="mono small">{m(r.price * (1 + r.volatility.move5[0]))} – {m(r.price * (1 + r.volatility.move5[1]))}</dd></div>
            <div><dt>Likely range in 1 month</dt><dd className="mono small">{m(r.price * (1 + r.volatility.move20[0]))} – {m(r.price * (1 + r.volatility.move20[1]))}</dd></div>
          </dl>
          <p className="hint">“Likely range” is ±1 standard deviation: price ends inside it about 2 times out of 3.</p>
        </Card>
        <Card title="VOLUME & CANDLES">
          <dl className="qa-kv">
            {!r.volume.has ? <div><dt>Volume</dt><dd className="muted">no volume data for this asset</dd></div> : <>
              <div><dt>Volume this week vs normal</dt><dd>{r.volume.rel === null ? "—" : `${r.volume.rel.toFixed(2)}×`}</dd></div>
              <div><dt>Money flow (OBV)</dt><dd className={r.volume.obvTrend === "accumulation" ? "up" : r.volume.obvTrend === "distribution" ? "down" : ""}>{r.volume.obvTrend}</dd></div>
              <div><dt>Up-day vs down-day volume</dt><dd>{r.volume.upDownRatio === null ? "—" : `${r.volume.upDownRatio.toFixed(2)}×`}</dd></div>
              {r.volume.climax && <div className="wide"><dt>Volume spike</dt><dd className="small">{dateShort(r.volume.climax.t)}: {r.volume.climax.up ? "heavy buying" : "heavy selling (possible capitulation)"}</dd></div>}
            </>}
            {r.candles.length === 0 ? <div className="wide"><dt>Candle patterns (5 days)</dt><dd className="muted small">none</dd></div>
              : r.candles.map((c, i) => <div key={i} className="wide"><dt className={c.bull ? "up" : "down"}>{c.name}{c.atZone ? " at a key level" : ""}</dt><dd className="small">{dateShort(c.t)}: {c.text}</dd></div>)}
          </dl>
        </Card>
        <Card title="HISTORICAL ODDS">
          {!r.analog ? <p className="muted small">Not enough history to find similar setups.</p> : (
            <>
              <p className="small">The {r.analog.n} past days that looked most like today (same RSI, distance from the 50/200-day averages, recent move and place in the yearly range), and what happened next:</p>
              <dl className="qa-kv">
                <div><dt>After 10 days</dt><dd>up {pc0(r.analog.h10.win)} of the time · median <span className={r.analog.h10.med >= 0 ? "up" : "down"}>{pctS(r.analog.h10.med)}</span></dd></div>
                <div><dt>After 20 days</dt><dd>up {pc0(r.analog.h20.win)} of the time · median <span className={r.analog.h20.med >= 0 ? "up" : "down"}>{pctS(r.analog.h20.med)}</span></dd></div>
                <div><dt>Range (worst 10% – best 10%)</dt><dd className="mono small">{pctS(r.analog.h20.p10)} … {pctS(r.analog.h20.p90)}</dd></div>
                <div><dt>Typical dip first</dt><dd className="down">{pctS(r.analog.h20.dip)} <small className="muted">≈ {m(r.price * (1 + r.analog.h20.dip))}</small></dd></div>
                <div><dt>Any random day (baseline)</dt><dd className="muted">up {pc0(r.analog.base20.win)} · median {pctS(r.analog.base20.med)}</dd></div>
              </dl>
            </>
          )}
        </Card>
        {r.seasons.length > 0 && (
          <Card title="SEASONALITY">
            <Seasons r={r} />
            <p className="hint">Average return per calendar month over all available years. Weak evidence on its own; use it as a tie-breaker.</p>
          </Card>
        )}
      </div>
      <p className="hint pad-x">How this works: support and resistance come from swing highs and lows (daily and weekly), the 50/100/200-day and 50/200-week averages, the volume profile, Fibonacci retracements, round numbers, VWAPs and 52-week/all-time extremes. Every zone is replayed against 2 years of prices to see how often it held. Mechanical analysis of past prices, not financial advice.</p>
    </>
  );
}

function Ladder({ r, fmt }: { r: DeepReport; fmt: (v: number) => string }) {
  const [all, setAll] = useState(false);
  const inPlan = (z: Zone) => r.plan.tiers.some((t) => t.zone === z) || r.plan.targets.some((t) => t.zone === z);
  // Key levels: the plan's zones, the zone price is in, and the nearest strong levels on each side.
  const strongRes = r.zones.filter((z) => z.kind === "resistance" && z.strength >= 50).sort((a, b) => a.mid - b.mid).slice(0, 2);
  const strongSup = r.zones.filter((z) => z.kind === "support" && z.strength >= 50).sort((a, b) => b.mid - a.mid).slice(0, 4);
  const keySet = new Set([...strongRes, ...strongSup, ...r.zones.filter((z) => inPlan(z) || z.kind === "inside")]);
  const key = r.zones.filter((z) => keySet.has(z));
  const list = all ? r.zones : key;
  const rows: (Zone | "price")[] = [];
  let placed = false;
  for (const z of list) {
    if (!placed && z.mid < r.price && z.kind !== "inside") { rows.push("price"); placed = true; }
    rows.push(z);
  }
  if (!placed) rows.push("price");
  const hiddenN = r.zones.length - key.length;
  const tierOf = (z: Zone) => r.plan.tiers.findIndex((t) => t.zone === z);
  return (
    <div className="qa-ladder-list">
      {rows.map((z, i) => z === "price" ? (
        <div key="price" className="qa-now"><span>NOW</span><b className="mono">{fmt(r.price)}</b></div>
      ) : (
        <div key={i} className={`qa-zone ${z.kind}`}>
          <div className="qa-zone-top">
            <b className="mono">{fmt(z.lo)} – {fmt(z.hi)}</b>
            <span className={`qa-kind ${z.kind}`}>{z.kind === "inside" ? "price inside" : z.kind}</span>
            {tierOf(z) >= 0 && <span className="qa-tag">buy {tierOf(z) + 1}</span>}
            <span className="qa-dist muted small">{pctS(z.distPct)}</span>
          </div>
          <div className="qa-strength"><i style={{ width: `${z.strength}%` }} /><span>{z.strength}</span></div>
          <div className="qa-src">{z.sources.map((s) => <span key={s.source} className="chip sm">{SOURCE_LABEL[s.source]}{s.count > 1 ? ` ×${s.count}` : ""}</span>)}{z.round !== null && !z.sources.some((s) => s.source === "round") && <span className="chip sm">round {fmt(z.round)}</span>}</div>
          <div className="qa-hist small muted">
            {z.reaction.tests === 0 ? "Not tested in the last 2 years" : <>
              Tested {z.reaction.tests}× · {z.kind === "resistance" ? "rejected" : "held"} <b>{z.reaction.holds}</b>, broke <b>{z.reaction.breaks}</b>
              {z.reaction.avgMove !== null && <> · avg {z.kind === "resistance" ? "drop" : "bounce"} {pctS(z.kind === "resistance" ? -z.reaction.avgMove : z.reaction.avgMove)}</>}
              {z.reaction.frontRunAtr !== null && z.reaction.holds >= 2 && <> · {z.reaction.frontRunAtr > 0.1 ? (z.kind === "resistance" ? "sellers early" : "buyers early") : z.reaction.frontRunAtr < -0.1 ? "dips into zone" : "turns at the middle"}</>}
              {(z.reaction.sweepRate ?? 0) > 0.2 && <> · stop-hunts {pc0(z.reaction.sweepRate)}</>}
            </>}
            {" "}· {pc0(z.touchProb20)} chance to reach within a month
          </div>
        </div>
      ))}
      {hiddenN > 0 && <button type="button" className="ghost small" onClick={() => setAll((a) => !a)}>{all ? "Show key levels only" : `Show ${hiddenN} weaker levels`}</button>}
    </div>
  );
}

function Gauge({ v, lo, hi }: { v: number | null; lo: number; hi: number }) {
  if (v === null) return null;
  return <span className={`qa-gauge ${v <= lo ? "low" : v >= hi ? "high" : ""}`}><i style={{ left: `${Math.max(0, Math.min(100, v))}%` }} /></span>;
}

function Seasons({ r }: { r: DeepReport }) {
  const max = Math.max(0.01, ...r.seasons.map((s) => Math.abs(s.avg)));
  const now = new Date(r.asOf).getUTCMonth();
  return (
    <div className="qa-seasons">
      {r.seasons.map((s) => (
        <div key={s.month} className={`qa-season ${s.month === now ? "now" : ""}`} title={`${MONTHS[s.month]}: avg ${pctS(s.avg)}, up ${pc0(s.win)} of ${s.n} years`}>
          <div className="qa-season-bar"><i className={s.avg >= 0 ? "pos" : "neg"} style={{ height: `${(Math.abs(s.avg) / max) * 50}%` }} /></div>
          <span>{MONTHS[s.month][0]}</span>
        </div>
      ))}
    </div>
  );
}

