// The Quant tab: a watchlist with signals, a TradingView-style chart with every common
// indicator, and the trade plan for the selected asset. Phones show the list first and open
// the chart on tap. Mechanical analysis of past prices, not financial advice.
import { useEffect, useMemo, useState } from "react";
import { api, type PerpData, type QuantItem, type QuantSignal, type Series } from "../../api";
import { toBars } from "../../quant/deep";
import { ema, resample, resampleMs, rsi, sma } from "../../quant/ta";
import { DEFAULT_IND, ProChart, type ChartLine, type ChartZone, type IndKey } from "../../components/ProChart";
import { Empty, ErrorNote, Spinner } from "../../components/ui";
import { IBell, IDown, IRefresh } from "../../components/Icons";
import { useApp } from "../../context";
import { compact, money, ticker } from "../../format";
import { useDesktop } from "../../hooks";
import { Details, TrackLine, pc0, useReport, usePlan, useTrackRecord, withLivePrice, type Meta } from "./Analysis";
import { pctS } from "./shared";
import { useSignals } from "./signals";
import type { DeepReport } from "../../quant/deep";

type Tf = "1H" | "4H" | "1D" | "3D" | "1W";
const HOUR = 3_600_000;
const TF_MS: Record<Tf, number> = { "1H": HOUR, "4H": 4 * HOUR, "1D": 24 * HOUR, "3D": 72 * HOUR, "1W": 168 * HOUR };
const TFS: Tf[] = ["1H", "4H", "1D", "3D", "1W"];
const SIG_TONE: Record<QuantSignal, string> = { strong_buy: "sb", buy: "b", hold: "h", weak: "w", avoid: "a" };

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

function Watchlist({ sig, current, compact }: { sig: ReturnType<typeof useSignals>; current: string | null; compact: boolean }) {
  const { navigate } = useApp();
  const status = (q: QuantItem) => ((q.reasons ?? []).find((r) => r.tone === (q.score >= 0 ? "up" : "down")) ?? q.reasons?.[0])?.text ?? "";
  return (
    <aside className={`tw ${compact ? "compact" : ""}`} aria-label="Watchlist">
      <div className="tw-head">
        <span className="tw-col">SYMBOL</span>{!compact && <span className="tw-col">TREND</span>}<span className="tw-col r">LAST</span><span className="tw-col r">SIGNAL</span>
      </div>
      <ErrorNote error={sig.err} />
      {sig.list && sig.list.items.length === 0 && <Empty>Star assets in Markets (or turn on holdings below) to fill your watchlist.</Empty>}
      <ul>
        {sig.sorted.map((q) => (
          <li key={q.symbol}>
            <button type="button" className={`tw-row ${current === q.symbol ? "on" : ""}`} aria-current={current === q.symbol ? "true" : undefined}
              onClick={() => navigate(`quant/analysis/${encodeURIComponent(q.symbol)}`)}>
              <span className="tw-sym"><b>{ticker(q.symbol).split(".")[0]}{q.held && <em>held</em>}</b><small>{status(q)}</small></span>
              {!compact && <Spark c={q.chart?.c ?? []} />}
              <span className="tw-px"><b>{short(fin(q.livePrice) ? q.livePrice : q.price)}</b><small className={(q.liveChangePct ?? 0) >= 0 ? "u" : "d"}>{chgTxt(fin(q.liveChangePct) ? q.liveChangePct : q.changePct)}</small></span>
              <span className={`tw-sig ${SIG_TONE[q.signal] ?? "h"}`}>{q.label}<small>{q.score > 0 ? "+" : ""}{q.score}</small></span>
            </button>
          </li>
        ))}
        {sig.pending.map((s) => <li key={s} className="tw-row loading"><b>{ticker(s)}</b><Spinner /></li>)}
      </ul>
      {sig.failed.length > 0 && <p className="hint pad-x">Not enough history yet for {sig.failed.map((s) => ticker(s)).join(", ")}.</p>}
      <div className="tw-foot">
        <label className="check small"><input type="checkbox" checked={!!sig.list?.settings.includeHeld} onChange={(e) => sig.setSetting({ includeHeld: e.target.checked })} /> include holdings</label>
        <label className="check small"><input type="checkbox" checked={sig.list?.settings.notify ?? true} onChange={(e) => sig.setSetting({ notify: e.target.checked })} /> push when a signal changes</label>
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
      <div><span>Long liquidations below</span><b className="o">{L ? `${short(L.price)} · ${pctS(L.dist)}` : "—"}</b></div>
      <div><span>Short liquidations above</span><b className="c">{S ? `${short(S.price)} · ${pctS(S.dist)}` : "—"}</b></div>
      {p.walls.bid && <div><span>Biggest bid wall</span><b className="u">{short(p.walls.bid.price)} · {compact(p.walls.bid.usd, "USD")}</b></div>}
      {p.walls.ask && <div><span>Biggest ask wall</span><b className="d">{short(p.walls.ask.price)} · {compact(p.walls.ask.usd, "USD")}</b></div>}
      {notes.map((n) => <p key={n} className="tp-note">{n}</p>)}
      <p className="hint">Liquidation levels are estimated from traded volume and common leverage; exchanges don't publish them.</p>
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
  // Hourly candles (for 1H and 4H): loaded only when needed, refreshed every 5 minutes.
  const [hourly, setHourly] = useState<{ sym: string; s: Series | null } | null>(null);
  const [hTick, setHTick] = useState(0);
  useEffect(() => {
    if (!intraday) return;
    const id = setInterval(() => { if (!document.hidden) setHTick((x) => x + 1); }, 5 * 60_000);
    return () => clearInterval(id);
  }, [intraday]);
  useEffect(() => {
    if (!intraday) return;
    let live = true;
    api.assetHistory(symbol, "H1").then((s) => { if (live) setHourly({ sym: symbol, s }); }).catch(() => { if (live) setHourly((h) => (h?.sym === symbol && h.s ? h : { sym: symbol, s: null })); });
    return () => { live = false; };
  }, [symbol, intraday, hTick]);
  const [ind, setInd] = useState<Record<IndKey, boolean>>(() => ({ ...DEFAULT_IND, ...ls.get("quant.ind", DEFAULT_IND) }));
  useEffect(() => ls.set("quant.tf", { v: tf }), [tf]);
  useEffect(() => ls.set("quant.ind", ind), [ind]);
  const toggle = (k: IndKey) => setInd((s) => ({ ...s, [k]: !s[k] }));

  const bars = useMemo(() => {
    if (!state) return null;
    if (intraday) {
      if (!hourly || hourly.sym !== symbol || !hourly.s || hourly.s.c.length < 30) return null;
      const h = toBars(withLivePrice(hourly.s, state.live?.price, state.live?.time, HOUR));
      return tf === "1H" ? h : resampleMs(h, 4 * HOUR);
    }
    const d = toBars(state.daily);
    if (tf === "1D") return d;
    if (tf === "3D") return resample(d, 3);
    return state.weekly && state.weekly.c.length > 30 ? toBars(state.weekly) : resample(d, 7);
  }, [state, tf, intraday, hourly, symbol]);

  return (
    <section className="tc" aria-label="Chart">
      {phone && <button type="button" className="tc-back" onClick={() => navigate("quant")}>‹ Watchlist</button>}
      <ErrorNote error={err} />
      {intraday && state?.r && hourly?.sym === symbol && (!hourly.s || hourly.s.c.length < 30)
        ? <div className="tc-nodata"><Empty>No hourly prices for {ticker(symbol)} right now.</Empty><button type="button" className="pc-btn" onClick={() => setTf("1D")}>Show daily chart</button></div>
        : !state || !bars ? <div className="center pad"><Spinner /><p className="muted small">Loading prices and mapping supply and demand…</p></div>
        : !state.r ? <Empty>Not enough price history for {ticker(symbol)} yet (needs about 6 months).</Empty>
        : <Loaded meta={state.meta} r={state.r} bars={bars} tf={tf} setTf={setTf} ind={ind} toggle={toggle} phone={phone} track={track} perp={perp ?? null} />}
    </section>
  );
}

function Loaded({ meta, r, bars, tf, setTf, ind, toggle, phone, track, perp }: {
  meta: Meta; r: DeepReport; bars: ReturnType<typeof toBars>; tf: Tf; setTf: (t: Tf) => void;
  ind: Record<IndKey, boolean>; toggle: (k: IndKey) => void; phone: boolean; track: ReturnType<typeof useTrackRecord>; perp: PerpData | null;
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
  const lines: ChartLine[] = [
    ...planLines,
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
          bars={bars} tfMs={TF_MS[tf]} zones={zones} lines={lines} heat={perp?.liq.bins} ind={ind} onToggle={toggle} fmt={m}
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
  const sig = useSignals();
  const fallback = sig.sorted.find((q) => q.held)?.symbol ?? sig.sorted[0]?.symbol ?? null;
  const current = symbol ?? (desktop ? fallback : null);
  if (!desktop) {
    return current ? <div className="term phone"><ChartView symbol={current} phone key={current} /></div> : <div className="term phone"><Watchlist sig={sig} current={null} compact={false} /></div>;
  }
  return (
    <div className="term">
      <Watchlist sig={sig} current={current} compact />
      <div className="term-main">
        {current ? <ChartView symbol={current} phone={false} key={current} /> : sig.list && !sig.list.items.length ? <Empty>Star assets in Markets to start.</Empty> : <div className="center pad"><Spinner /></div>}
      </div>
    </div>
  );
}
