// The Quant tab: a watchlist with signals, a TradingView-style chart with every common
// indicator, and the trade plan for the selected asset. Phones show the list first and open
// the chart on tap. Mechanical analysis of past prices, not financial advice.
import { useEffect, useMemo, useState } from "react";
import { api, type PerpData, type ScanItem, type Series } from "../../api";
import { toBars } from "../../quant/deep";
import { ema, resample, resampleMs, rsi, sma } from "../../quant/ta";
import { edge, mtf, smc, trigger, type Mtf, type Trigger } from "../../quant/edge";
import { DEFAULT_IND, ProChart, type ChartLine, type ChartZone, type IndKey } from "../../components/ProChart";
import { Empty, ErrorNote, Spinner } from "../../components/ui";
import { IBell, IDown, IRefresh } from "../../components/Icons";
import { useApp } from "../../context";
import { compact, money, ticker } from "../../format";
import { useDesktop } from "../../hooks";
import { Details, TrackLine, pc0, useReport, usePlan, useTrackRecord, withLivePrice, type Meta } from "./Analysis";
import { pctS } from "./shared";
import { distToBuy, useScanner } from "./signals";
import { EventsBlock } from "./Calendar";
import type { DeepReport } from "../../quant/deep";

type Tf = "1H" | "4H" | "1D" | "3D" | "1W";
const HOUR = 3_600_000;
const TF_MS: Record<Tf, number> = { "1H": HOUR, "4H": 4 * HOUR, "1D": 24 * HOUR, "3D": 72 * HOUR, "1W": 168 * HOUR };
const TFS: Tf[] = ["1H", "4H", "1D", "3D", "1W"];

const ls = {
  get<T>(k: string, d: T): T { try { const v = localStorage.getItem(k); return v ? { ...d, ...JSON.parse(v) } : d; } catch { return d; } },
  set(k: string, v: unknown) { try { localStorage.setItem(k, JSON.stringify(v)); } catch { /* private mode */ } },
};
const fin = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v);
const short = (v: number | null | undefined) => (!fin(v) ? "—" : v >= 1000 ? Math.round(v).toLocaleString("en-US") : v >= 10 ? v.toFixed(2) : v.toPrecision(4));
const chgTxt = (v: number | null | undefined) => (!fin(v) ? "—" : `${v >= 0 ? "+" : ""}${v.toFixed(2)}%`);

function Spark({ c }: { c: number[] }) {
  const xs = (c ?? []).slice(-60).filter(fin);
  if (xs.length < 2) return <svg width={80} height={28} aria-hidden="true" />;
  const lo = Math.min(...xs), hi = Math.max(...xs);
  const d = xs.map((v, i) => `${i ? "L" : "M"}${((i / (xs.length - 1)) * 80).toFixed(1)} ${(26 - ((v - lo) / (hi - lo || 1)) * 24).toFixed(1)}`).join("");
  return <svg width={80} height={28} aria-hidden="true"><path d={d} fill="none" stroke={xs[xs.length - 1] >= xs[0] ? "#26A69A" : "#EF5350"} strokeWidth={1.4} /></svg>;
}

const TONE_CLS: Record<string, string> = { up: "b", flat: "h", down: "a" };
type Filter = "all" | "setups" | "held";

/** One line under the symbol: what matters right now for this asset. */
function scanStatus(x: ScanItem) {
  const s = x.signal;
  if (x.noData) return "Not enough history yet";
  if (!s) return "Checking…";
  const t = s.trigger?.state, d = distToBuy(x);
  if (t === "triggered") return `⚡ Entry trigger${s.trigger?.entry ? ` at ${short(s.trigger.entry)}` : ""}`;
  if (t === "armed") return s.tone === "down" ? "At the buy zone · daily trend down, bounce only" : "At the buy zone · waiting for the 1H turn";
  if (t === "failed") return "Buy zone broke · wait for a reclaim";
  if (s.tone === "up" && d !== null) return `${(d * 100).toFixed(1)}% above buy 1 (${short(s.b1)})`;
  if (s.mtf?.length) return `Trend ${s.mtf.map((m) => `${m.tf} ${m.trend === "up" ? "↑" : m.trend === "down" ? "↓" : "→"}`).join(" ")}`;
  return s.text ?? "";
}

/** "E 3d": earnings within a week (the watcher flags it). */
function evChip(s: ScanItem["signal"]) {
  const e = s?.event;
  if (!e || e.level !== "high" || !e.at) return null;
  const d = Math.max(0, Math.round((e.at - Date.now()) / 86_400_000));
  return <em className="tw-ev" title={e.text}>earnings {d === 0 ? "today" : `${d}d`}</em>;
}

function Watchlist({ sig, current, compact }: { sig: ReturnType<typeof useScanner>; current: string | null; compact: boolean }) {
  const { navigate } = useApp();
  const [filter, setFilter] = useState<Filter>(() => ls.get("quant.filter", { v: "all" as Filter }).v);
  useEffect(() => ls.set("quant.filter", { v: filter }), [filter]);
  const rows = sig.sorted.filter((x) => filter === "all" || (filter === "held" ? x.held : x.signal?.trigger?.state === "triggered" || (x.signal?.tone !== "down" && (x.signal?.tone === "up" || x.signal?.trigger?.state === "armed"))));
  const triggers = sig.sorted.filter((x) => x.signal?.trigger?.state === "triggered").length;
  return (
    <aside className={`tw ${compact ? "compact" : ""}`} aria-label="Watchlist">
      <div className="tw-filter" role="tablist" aria-label="Filter">
        {([["all", "All"], ["setups", "Buy setups"], ["held", "Held"]] as [Filter, string][]).map(([k, l]) => (
          <button key={k} type="button" role="tab" aria-selected={filter === k} className={filter === k ? "on" : ""} onClick={() => setFilter(k)}>{l}</button>
        ))}
        {triggers > 0 && <span className="tw-trig">⚡ {triggers} trigger{triggers > 1 ? "s" : ""}</span>}
      </div>
      <div className="tw-head">
        <span className="tw-col">SYMBOL</span>{!compact && <span className="tw-col">TREND</span>}<span className="tw-col r">LAST</span><span className="tw-col r">SIGNAL</span>
      </div>
      <ErrorNote error={sig.err} />
      {sig.data && sig.data.items.length === 0 && <Empty>Star assets in Markets (or turn on holdings below) to fill your watchlist.</Empty>}
      {!sig.data && !sig.err && <div className="center pad"><Spinner /></div>}
      <ul>
        {rows.map((x) => {
          const s = x.signal, t = s?.trigger?.state;
          return (
            <li key={x.symbol}>
              <button type="button" className={`tw-row ${current === x.symbol ? "on" : ""} ${t === "triggered" ? "hot" : ""}`} aria-current={current === x.symbol ? "true" : undefined}
                onClick={() => navigate(`quant/analysis/${encodeURIComponent(x.symbol)}`)}>
                <span className="tw-sym"><b>{ticker(x.symbol).split(".")[0]}{x.held && <em>held</em>}{evChip(s)}</b><small>{scanStatus(x)}</small></span>
                {!compact && <Spark c={x.spark} />}
                <span className="tw-px"><b>{short(x.price)}</b><small className={(x.changePct ?? 0) >= 0 ? "u" : "d"}>{chgTxt(x.changePct)}</small></span>
                {s ? <span className={`tw-sig ${TONE_CLS[s.tone] ?? "h"}`}>{s.label}<small>{s.keyN ? `${s.keyOk}/${s.keyN} key` : `${s.score > 0 ? "+" : ""}${s.score}`}</small></span>
                  : x.noData ? <span className="tw-sig h">—</span> : <span className="tw-sig h"><Spinner /></span>}
              </button>
            </li>
          );
        })}
      </ul>
      <div className="tw-foot">
        <label className="check small"><input type="checkbox" checked={!!sig.data?.settings.includeHeld} onChange={(e) => sig.setSetting({ includeHeld: e.target.checked })} /> include holdings</label>
        <label className="check small"><input type="checkbox" checked={sig.data?.settings.notify ?? true} onChange={(e) => sig.setSetting({ notify: e.target.checked })} /> push on signal changes and entry triggers</label>
        <button type="button" className="icon-btn" aria-label="Refresh signals" onClick={sig.refresh}><IRefresh size={15} /></button>
      </div>
    </aside>
  );
}

/** Hyperliquid derivatives data for a crypto asset (null when there is no perp market). */
function usePerp(symbol: string, crypto: boolean) {
  const [d, setD] = useState<PerpData | null | undefined>(undefined);
  const [tick, setTick] = useState(0);
  useEffect(() => {
    if (!crypto) return;
    const id = setInterval(() => { if (!document.hidden) setTick((x) => x + 1); }, 5 * 60_000);
    return () => clearInterval(id);
  }, [crypto]);
  useEffect(() => {
    if (!crypto) { setD(null); return; }
    let live = true;
    api.perp(symbol).then((x) => live && setD(x)).catch(() => live && setD((p) => (p && p.coin ? p : null)));
    return () => { live = false; };
  }, [symbol, crypto, tick]);
  return d;
}

const fundTxt = (f: number) => `${f >= 0 ? "+" : "−"}${Math.abs(f * 100).toFixed(4)}%/h · ${f >= 0 ? "+" : "−"}${Math.abs(f * 24 * 365 * 100).toFixed(1)}%/yr`;

/** Funding, open interest, order-book walls and liquidation clusters, tied to the plan. */
function PerpPanel({ p, r }: { p: PerpData; r: DeepReport }) {
  const P = r.plan, b1 = P.tiers.find((t) => !t.now) ?? P.tiers[0], L = p.liq.longBelow, S = p.liq.shortAbove;
  const crowd = p.funding > 0.00003 ? { t: "longs crowded (paying to stay long)", c: "d" } : p.funding < 0 ? { t: "shorts paying: squeeze fuel", c: "u" } : { t: "balanced", c: "" };
  const notes: string[] = [];
  if (L && b1 && L.price < b1.limit && L.price > b1.limit * 0.92) notes.push(`Estimated long liquidations around ${short(L.price)} sit just under buy 1 (${short(b1.limit)}). Forced selling there often wicks price through the level, so a limit near ${short(L.price)} may fill better.`);
  if (L && P.stop !== null && P.stop >= L.lo && P.stop <= L.hi) notes.push(`The stop (${short(P.stop)}) is inside a liquidation cluster (${short(L.lo)}–${short(L.hi)}); those get swept. Below ${short(L.lo)} is safer.`);
  if (S && P.targets[0] && S.price > r.price && S.price < P.targets[0].price) notes.push(`Short liquidations around ${short(S.price)} could fuel a squeeze toward the first target.`);
  return (
    <div className="tp-perp" aria-label="Derivatives">
      <span className="label">Derivatives · Hyperliquid {p.coin}</span>
      <div><span>Funding</span><b className={crowd.c}>{fundTxt(p.funding)}</b></div>
      <div><span>Crowding</span><b className={crowd.c}>{crowd.t}</b></div>
      {p.funding7d !== null && <div><span>Funding, 7-day avg</span><b>{fundTxt(p.funding7d)}</b></div>}
      <div><span>Open interest</span><b>{compact(p.openInterestUsd, "USD")} <small className="muted">· 24h vol {compact(p.dayVolumeUsd, "USD")}</small></b></div>
      {p.oi && (p.oi.ch24 !== null || p.oi.ch7d !== null) && <div><span>Open interest change</span><b>{p.oi.ch24 !== null ? `24h ${pctS(p.oi.ch24)}` : ""}{p.oi.ch24 !== null && p.oi.ch7d !== null ? " · " : ""}{p.oi.ch7d !== null ? `7d ${pctS(p.oi.ch7d)}` : ""}</b></div>}
      {p.oi && <p className={`tp-oi ${p.oi.tone}`}>{p.oi.reading}</p>}
      <div><span>Long liquidations below</span><b className="o">{L ? `${short(L.price)} · ${pctS(L.dist)}` : "—"}</b></div>
      <div><span>Short liquidations above</span><b className="c">{S ? `${short(S.price)} · ${pctS(S.dist)}` : "—"}</b></div>
      {p.walls.bid && <div><span>Biggest bid wall</span><b className="u">{short(p.walls.bid.price)} · {compact(p.walls.bid.usd, "USD")}</b></div>}
      {p.walls.ask && <div><span>Biggest ask wall</span><b className="d">{short(p.walls.ask.price)} · {compact(p.walls.ask.usd, "USD")}</b></div>}
      {notes.map((n) => <p key={n} className="tp-note">{n}</p>)}
      <p className="hint">Liquidation levels are estimated from traded volume and common leverage; exchanges don't publish them.</p>
    </div>
  );
}

const TRIG_TONE: Record<Trigger["state"], string> = { idle: "", armed: "warn", triggered: "u", failed: "d" };
/** Hourly entry trigger at the buy zone. */
function TriggerBlock({ t, t1 }: { t: Trigger; t1: number | null }) {
  const rr = t.entry !== null && t.stop !== null && t1 !== null && t.entry > t.stop ? (t1 - t.entry) / (t.entry - t.stop) : null;
  return (
    <div className={`tp-trig ${t.state}`} aria-label="Entry trigger">
      <span className="label">Entry trigger · 1H</span>
      <div><b className={`tp-pill ${TRIG_TONE[t.state]}`}>{t.label}</b>{rr !== null && <span className="mono">{rr.toFixed(1)}× to target 1</span>}</div>
      <p>{t.text}</p>
      {t.reasons.length > 0 && <ul>{t.reasons.map((x) => <li key={x}>{x}</li>)}</ul>}
    </div>
  );
}

/** Trend on each timeframe and how well they agree. */
function MtfBlock({ m }: { m: Mtf }) {
  const arrow = (x: string) => (x === "up" ? "↑" : x === "down" ? "↓" : "→");
  return (
    <div className="tp-mtf" aria-label="Timeframes">
      <span className="label">Timeframes</span>
      <div className="tp-mtf-row">
        {m.rows.map((r) => (
          <div key={r.tf} className={r.trend === "up" ? "u" : r.trend === "down" ? "d" : ""}>
            <small>{r.tf}</small><b>{arrow(r.trend)}</b><small className="muted">RSI {r.rsi === null ? "—" : r.rsi.toFixed(0)}</small>
          </div>
        ))}
      </div>
      <p>{m.text}</p>
    </div>
  );
}

/** Expected value per trade from the replayed track record. */
function EdgeBlock({ e, loading }: { e: ReturnType<typeof edge>; loading: boolean }) {
  return (
    <div className="tp-edge" aria-label="Expected value">
      <span className="label">Edge</span>
      {loading ? <p className="muted">Working out the expected value from past signals…</p> : (
        <>
          <div><b className={e.r === null ? "" : e.r >= 0 ? "u" : "d"}>{e.r === null ? "—" : `${e.r >= 0 ? "+" : "−"}${Math.abs(e.r).toFixed(2)}R`}</b><span className="muted">per trade</span></div>
          <p>{e.text}</p>
        </>
      )}
    </div>
  );
}

function ChartView({ symbol, phone }: { symbol: string; phone: boolean }) {
  const { state, err } = useReport(symbol);
  const track = useTrackRecord(state?.r ? state : null);
  const perp = usePerp(symbol, state?.meta.type === "crypto");
  const { navigate } = useApp();
  const [tf, setTf] = useState<Tf>(() => { const v = ls.get("quant.tf", { v: "1D" as Tf }).v; return TFS.includes(v) ? v : "1D"; });
  const intraday = tf === "1H" || tf === "4H";
  // Hourly candles: for the 1H/4H charts, the entry trigger and the 4H trend. Refreshed every 5 minutes.
  const [hourly, setHourly] = useState<{ sym: string; s: Series | null } | null>(null);
  const [hTick, setHTick] = useState(0);
  useEffect(() => {
    const id = setInterval(() => { if (!document.hidden) setHTick((x) => x + 1); }, 5 * 60_000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => {
    let live = true;
    api.assetHistory(symbol, "H1").then((s) => { if (live) setHourly({ sym: symbol, s }); }).catch(() => { if (live) setHourly((h) => (h?.sym === symbol && h.s ? h : { sym: symbol, s: null })); });
    return () => { live = false; };
  }, [symbol, hTick]);
  const hourBars = useMemo(() => {
    if (!state || !hourly || hourly.sym !== symbol || !hourly.s || hourly.s.c.length < 30) return null;
    return toBars(withLivePrice(hourly.s, state.live?.price, state.live?.time, HOUR));
  }, [state, hourly, symbol]);
  const [ind, setInd] = useState<Record<IndKey, boolean>>(() => ({ ...DEFAULT_IND, ...ls.get("quant.ind", DEFAULT_IND) }));
  useEffect(() => ls.set("quant.tf", { v: tf }), [tf]);
  useEffect(() => ls.set("quant.ind", ind), [ind]);
  const toggle = (k: IndKey) => setInd((s) => ({ ...s, [k]: !s[k] }));

  const bars = useMemo(() => {
    if (!state) return null;
    if (intraday) {
      if (!hourBars) return null;
      return tf === "1H" ? hourBars : resampleMs(hourBars, 4 * HOUR);
    }
    const d = toBars(state.daily);
    if (tf === "1D") return d;
    if (tf === "3D") return resample(d, 3);
    return state.weekly && state.weekly.c.length > 30 ? toBars(state.weekly) : resample(d, 7);
  }, [state, tf, intraday, hourBars]);
  // Signal layers that need more than one timeframe.
  const extra = useMemo(() => {
    if (!state?.r) return null;
    const d = toBars(state.daily), w = state.weekly && state.weekly.c.length > 60 ? toBars(state.weekly) : resample(d, 7);
    return {
      trig: trigger(hourBars, state.r),
      mtf: mtf([["1W", w], ["1D", d], ["4H", hourBars ? resampleMs(hourBars, 4 * HOUR) : null], ["1H", hourBars]]),
    };
  }, [state, hourBars]);

  return (
    <section className="tc" aria-label="Chart">
      {phone && <button type="button" className="tc-back" onClick={() => navigate("quant")}>‹ Watchlist</button>}
      <ErrorNote error={err} />
      {intraday && state?.r && hourly?.sym === symbol && (!hourly.s || hourly.s.c.length < 30)
        ? <div className="tc-nodata"><Empty>No hourly prices for {ticker(symbol)} right now.</Empty><button type="button" className="pc-btn" onClick={() => setTf("1D")}>Show daily chart</button></div>
        : !state || !bars ? <div className="center pad"><Spinner /><p className="muted small">Loading prices and mapping supply and demand…</p></div>
        : !state.r ? <Empty>Not enough price history for {ticker(symbol)} yet (needs about 6 months).</Empty>
        : <Loaded ev={state.events} meta={state.meta} r={state.r} bars={bars} tf={tf} setTf={setTf} ind={ind} toggle={toggle} phone={phone} track={track} perp={perp ?? null} extra={extra} />}
    </section>
  );
}

function Loaded({ ev, meta, r, bars, tf, setTf, ind, toggle, phone, track, perp, extra }: {
  meta: Meta; r: DeepReport; bars: ReturnType<typeof toBars>; tf: Tf; setTf: (t: Tf) => void;
  ind: Record<IndKey, boolean>; toggle: (k: IndKey) => void; phone: boolean; track: ReturnType<typeof useTrackRecord>; perp: PerpData | null;
  extra: { trig: Trigger; mtf: Mtf | null } | null; ev: import("../../api").EventsResult | null;
}) {
  const { openTx } = useApp();
  const { alertTiers, size, note, levels, alertFor, toggle: toggleAlert, busy, alerts } = usePlan(meta, r);
  const [full, setFull] = useState(false);
  const P = r.plan;
  const m = (v: number) => money(v, meta.currency);
  const n = bars.c.length, last = bars.c[n - 1], prev = bars.c[n - 2] ?? last, chg = last / prev - 1;

  const zones: ChartZone[] = [
    ...P.tiers.map((t) => ({ lo: t.zone.lo, hi: t.zone.hi, kind: "demand" as const, label: `DEMAND · held ${t.zone.reaction.holds}/${t.zone.reaction.holds + t.zone.reaction.breaks}` })),
    ...P.targets.filter((t) => t.zone).map((t) => ({ lo: t.zone!.lo, hi: t.zone!.hi, kind: "supply" as const, label: `SUPPLY · rejected ${t.zone!.reaction.holds}/${t.zone!.reaction.holds + t.zone!.reaction.breaks}` })),
  ];
  // Plan levels that already carry one of your alerts get a bell; other alerts get their own line.
  const watching = (alerts ?? []).filter((a) => a.status === "watching");
  const bellAt = (p: number) => watching.some((a) => Math.abs(a.threshold / p - 1) < 0.015);
  const planLines: ChartLine[] = [
    ...P.tiers.filter((t) => !t.now).map((t, i) => ({ price: t.limit, label: `B${i + 1} ${short(t.limit)}`, color: "#64D2FF", dash: true })),
    ...(P.stop !== null ? [{ price: P.stop, label: `SL ${short(P.stop)}`, color: "#EF5350", dash: true }] : []),
    ...P.targets.map((t, i) => ({ price: t.price, label: `T${i + 1} ${short(t.price)}`, color: "#26A69A", dash: true })),
  ].map((l) => (bellAt(l.price) ? { ...l, label: `🔔 ${l.label}` } : l));
  const trig = extra?.trig ?? null;
  const smcData = useMemo(() => smc(bars), [bars]);
  const lines: ChartLine[] = [
    ...planLines,
    ...(trig?.state === "triggered" && trig.entry !== null && trig.stop !== null ? [
      { price: trig.entry, label: `ENTRY ${short(trig.entry)}`, color: "#30D158", dash: false },
      { price: trig.stop, label: `1H SL ${short(trig.stop)}`, color: "#FF453A", dash: true },
    ] : []),
    ...watching.filter((a) => !planLines.some((l) => Math.abs(a.threshold / l.price - 1) < 0.015))
      .map((a) => ({ price: a.threshold, label: `🔔 ${short(a.threshold)}`, color: "#F7C548", dash: true })),
  ];


  // Quick read on the selected timeframe.
  const reading = useMemo(() => {
    const e50 = ema(bars.c, 50)[n - 1], s200 = sma(bars.c, 200)[n - 1], rs = rsi(bars.c, 14)[n - 1];
    return { e50, s200, rs };
  }, [bars, n]);
  const t0 = P.tiers[0], tg = P.targets[0];
  const keys = r.checklist.filter((c) => c.weight === 3), keysOk = keys.filter((c) => c.ok).length;

  return (
    <>
      <div className="tc-chart">
        <ProChart
          bars={bars} tfMs={TF_MS[tf]} zones={zones} lines={lines} heat={perp?.liq.bins} smc={smcData} ind={ind} onToggle={toggle} fmt={m}
          mainHeight={phone ? 380 : 520}
          title={(
            <div className="tc-title">
              <div><b>{ticker(meta.symbol)}</b><span>{meta.name}</span></div>
              <div className="tc-price"><b>{short(last)}</b><span className={chg >= 0 ? "u" : "d"}>{chg >= 0 ? "+" : ""}{(chg * 100).toFixed(2)}%</span></div>
              <div className="tc-tf" role="tablist" aria-label="Timeframe">
                {TFS.map((k) => <button key={k} type="button" role="tab" aria-selected={tf === k} className={tf === k ? "on" : ""} onClick={() => setTf(k)}>{k}</button>)}
              </div>
            </div>
          )}
        />
      </div>

      <aside className="tp" aria-label="Trade plan">
        <div className="tp-sig">
          <span className="label">Signal</span>
          <div><b className={`tp-word ${r.verdict.tone}`}>{r.verdict.label}</b><span className="mono muted">{keysOk}/{keys.length} key checks</span></div>
          <p>{r.verdict.text}</p>
          <TrackLine sym={meta.symbol} rec={track.rec} />
        </div>
        {P.status !== "no_support" && (
          <table className="tp-table">
            <tbody>
              <tr><td>Buy zone</td><td>{t0 ? `${short(t0.zone.lo)} – ${short(t0.zone.hi)}` : "—"}</td></tr>
              <tr><td>Limit order</td><td className="bl">{t0 ? (t0.now ? "now" : short(t0.limit)) : "—"}</td></tr>
              <tr><td>Stop</td><td className="d">{P.stop !== null ? short(P.stop) : "—"}</td></tr>
              <tr><td>Target</td><td className="u">{tg ? short(tg.price) : "—"}</td></tr>
              <tr><td>Reward / risk</td><td>{tg ? `${tg.rr.toFixed(1)}×` : "—"}</td></tr>
              {size && <tr><td>Size for 1% risk</td><td>{m(size.value)}</td></tr>}
            </tbody>
          </table>
        )}
        {trig && <TriggerBlock t={trig} t1={tg?.price ?? null} />}
        {extra?.mtf && <MtfBlock m={extra.mtf} />}
        <EventsBlock symbol={meta.symbol} ev={ev} risk={r.events} crypto={meta.type === "crypto"} fundingYr={perp ? perp.funding * 24 * 365 : null} />
        <EdgeBlock e={edge(track.rec?.buy.hitTarget ?? null, track.rec?.buy.n ?? 0, tg?.rr ?? null)} loading={track.rec === undefined} />
        {levels.length > 0 && (
          <div className="tp-alerts" aria-label="Alerts at plan levels">
            <span className="label">Alerts</span>
            <div>
              {levels.map((lv) => {
                const on = !!alertFor(lv);
                return (
                  <button key={lv.key} type="button" className={on ? "tp-chip on" : "tp-chip"} aria-pressed={on} disabled={busy !== null}
                    title={`${on ? "Remove" : "Add"} alert at ${lv.label.toLowerCase()}`} onClick={() => toggleAlert(lv)}>
                    <IBell size={12} /><b>{lv.key}</b> {short(lv.price)}
                  </button>
                );
              })}
            </div>
          </div>
        )}
        {perp && <PerpPanel p={perp} r={r} />}
        <div className="tp-read">
          <span className="label">Reading · {tf}</span>
          <div><span>Price vs EMA 50</span><b className={reading.e50 === null ? "" : last >= reading.e50 ? "u" : "d"}>{reading.e50 === null ? "—" : last >= reading.e50 ? "above" : "below"}</b></div>
          <div><span>Price vs SMA 200</span><b className={reading.s200 === null ? "" : last >= reading.s200 ? "u" : "d"}>{reading.s200 === null ? "—" : last >= reading.s200 ? "above" : "below"}</b></div>
          <div><span>RSI 14</span><b className={reading.rs === null ? "" : reading.rs > 70 ? "d" : reading.rs < 30 ? "u" : ""}>{reading.rs === null ? "—" : `${reading.rs.toFixed(0)}${reading.rs > 70 ? " · overbought" : reading.rs < 30 ? " · oversold" : ""}`}</b></div>
          <div><span>Trend strength (ADX)</span><b>{r.structure.adx === null ? "—" : `${r.structure.adx.toFixed(0)} · ${r.structure.adx >= 25 ? "trending" : "ranging"}`}</b></div>
          <div><span>Volume flow</span><b className={r.volume.obvTrend === "accumulation" ? "u" : r.volume.obvTrend === "distribution" ? "d" : ""}>{r.volume.obvTrend ?? "—"}</b></div>
          <div><span>Similar setups, 20 days</span><b>{r.analog ? `${pc0(r.analog.h20.win)} up · ${pctS(r.analog.h20.med)}` : "—"}</b></div>
        </div>
        {P.status !== "no_support" && (
          <div className="tp-actions">
            <button type="button" className="tp-primary" onClick={alertTiers} disabled={busy !== null || P.tiers.every((t) => t.now)}><IBell size={14} /> Alert at buy zone</button>
            <button type="button" className="tp-secondary" onClick={() => openTx({ symbol: meta.symbol, type: "buy" })}><IDown size={14} /> Buy</button>
          </div>
        )}
        {note && <p className="small muted">{note}</p>}
        <button type="button" className="tp-link" aria-expanded={full} onClick={() => setFull((f) => !f)}>{full ? "Hide full analysis" : "Full analysis"}</button>
      </aside>

      {full && <div className="tc-details"><Details meta={meta} r={r} size={size} track={track} /></div>}
    </>
  );
}

export function Terminal({ symbol }: { symbol?: string }) {
  const desktop = useDesktop();
  const sig = useScanner();
  const fallback = sig.sorted[0]?.symbol ?? null;
  const current = symbol ?? (desktop ? fallback : null);
  if (!desktop) {
    return current ? <div className="term phone"><ChartView symbol={current} phone key={current} /></div> : <div className="term phone"><Watchlist sig={sig} current={null} compact={false} /></div>;
  }
  return (
    <div className="term">
      <Watchlist sig={sig} current={current} compact />
      <div className="term-main">
        {current ? <ChartView symbol={current} phone={false} key={current} /> : sig.data && !sig.data.items.length ? <Empty>Star assets in Markets to start.</Empty> : <div className="center pad"><Spinner /></div>}
      </div>
    </div>
  );
}
