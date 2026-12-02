// Deep quant analysis of one asset: support/resistance map with historical behaviour,
// a tiered buy plan that front-runs crowded levels, and every supporting indicator.
import { useEffect, useMemo, useState } from "react";
import { api } from "../../api";
import { history } from "../../quant/data";
import { deepAnalyze, SOURCE_LABEL, type DeepReport, type Zone } from "../../quant/deep";
import { MultiChart, type Band } from "../../components/MultiChart";
import { AssetIcon, Card, Empty, ErrorNote, Segmented, Spinner } from "../../components/ui";
import { IBell, IDown } from "../../components/Icons";
import { useApp } from "../../context";
import { dateShort, money, ticker } from "../../format";
import { useDesktop } from "../../hooks";
import { usePortfolio } from "../Portfolio";
import { num, pctS, useUniverse } from "./shared";

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pc0 = (v: number | null | undefined) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${Math.round(v * 100)}%`);

interface Meta { symbol: string; name: string; currency: string; type: string }

function useReport(symbol: string | null) {
  const [state, setState] = useState<{ meta: Meta; r: DeepReport | null } | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const { list } = useUniverse();
  useEffect(() => {
    if (!symbol) return;
    let live = true;
    setState(null); setErr(null);
    const known = list?.find((a) => a.symbol === symbol);
    const metaP: Promise<Meta> = known
      ? Promise.resolve({ symbol, name: known.name, currency: known.currency, type: known.type })
      : api.asset(symbol).then((d) => ({ symbol, name: d.quote.name, currency: d.quote.currency, type: d.quote.type }));
    metaP.then(async (meta) => {
      const benchSym = meta.type === "crypto" ? (symbol === "BTC-USD" ? "^GSPC" : "BTC-USD") : "^GSPC";
      const [d, w, b] = await Promise.all([history(symbol, "2Y"), history(symbol, "ALL").catch(() => null), history(benchSym, "2Y").catch(() => null)]);
      const r = deepAnalyze(d, w, b, benchSym === "^GSPC" ? "S&P 500" : "Bitcoin");
      if (live) setState({ meta, r });
    }).catch((e) => live && setErr(e));
    return () => { live = false; };
  }, [symbol, !!list]); // eslint-disable-line react-hooks/exhaustive-deps
  return { state, err };
}

export function Analysis({ symbol }: { symbol?: string }) {
  const { navigate } = useApp();
  const { list } = useUniverse();
  const sym = symbol ?? (list?.find((a) => a.held) ?? list?.[0])?.symbol ?? null;
  const { state, err } = useReport(sym);

  return (
    <div className="qa">
      {list && list.length > 0 && (
        <div className="qa-picker" role="tablist" aria-label="Asset">
          {list.map((a) => (
            <button key={a.symbol} role="tab" aria-selected={a.symbol === sym} className={a.symbol === sym ? "on" : ""} onClick={() => navigate(`quant/analysis/${encodeURIComponent(a.symbol)}`)}>
              <AssetIcon symbol={a.symbol} size={20} />{ticker(a.symbol).split(".")[0]}
            </button>
          ))}
        </div>
      )}
      <ErrorNote error={err} />
      {list && list.length === 0 && !symbol ? <Empty>Star assets in Markets or add holdings, then pick one here for a full analysis.</Empty>
        : !state ? <div className="center pad"><Spinner /><p className="muted small">Mapping support and resistance from 2 years of daily and all-time weekly prices…</p></div>
        : !state.r ? <Empty>Not enough price history for a full analysis (needs about 6 months).</Empty>
        : <Report meta={state.meta} r={state.r} key={state.meta.symbol} />}
    </div>
  );
}

function Report({ meta, r }: { meta: Meta; r: DeepReport }) {
  const desktop = useDesktop();
  const { openTx, bump } = useApp();
  const { data: pf } = usePortfolio();
  const [note, setNote] = useState<string | null>(null);
  const [full, setFull] = useState(false);
  const m = (v: number) => money(v, meta.currency);
  const P = r.plan;

  const alertTiers = async () => {
    try {
      for (const [i, t] of P.tiers.entries()) {
        if (t.now) continue;
        await api.addAlert({ symbol: meta.symbol, condition: "below", threshold: Number(t.limit.toPrecision(6)), note: `Buy ${i + 1} of ${P.tiers.length}: support ${m(t.zone.lo)}–${m(t.zone.hi)}, ${Math.round(t.weight * 100)}% of the position` });
      }
      setNote(`Done: you'll get a push when ${ticker(meta.symbol)} reaches each buy level.`);
      bump();
    } catch (e) { setNote(e instanceof Error ? e.message : "Could not create alerts"); }
  };

  // Position size for 1% portfolio risk.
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

  const pass = r.checklist.filter((c) => c.ok === true), fail = r.checklist.filter((c) => c.ok === false);
  const t0 = P.tiers[0], tg = P.targets[0];
  return (
    <div className="qa-report">
      <Card className={`qx-hero tone-${r.verdict.tone}`}>
        <div className="qx-top">
          <span className="label">{ticker(meta.symbol)} · {meta.name}</span>
          <span className="qx-price">{m(r.price)}</span>
        </div>
        <div className="qx-verdict">{r.verdict.label}</div>
        <p className="qx-text">{r.verdict.text}</p>
        <PriceRail r={r} fmt={m} />
        <div className="goal-kpis qx-kpis">
          <div><span className="label">Buy at</span><b>{t0 ? (t0.now ? "Now" : m(t0.limit)) : "—"}</b><small>{t0 && !t0.now ? `${pctS(t0.limit / r.price - 1)} · ${pc0(t0.fillProb20)} chance this month` : t0 ? "price is in the buy zone" : "no solid support"}</small></div>
          <div><span className="label">Stop-loss</span><b className="down">{P.stop !== null ? m(P.stop) : "—"}</b><small>{P.stop !== null && P.avgEntry ? `${pctS(P.stop / P.avgEntry - 1)} from entry` : ""}</small></div>
          <div><span className="label">Target</span><b className="up">{tg ? m(tg.price) : "—"}</b><small>{tg && P.avgEntry ? `${pctS(tg.price / P.avgEntry - 1)} · ${tg.rr.toFixed(1)}× reward/risk` : ""}</small></div>
          <div><span className="label">Odds, 20 days</span><b>{r.analog ? pc0(r.analog.h20.win) : "—"}</b><small>{r.analog ? `up in similar setups · median ${pctS(r.analog.h20.med)}` : "not enough history"}</small></div>
        </div>
        {P.status !== "no_support" && (
          <div className="q-actions qx-actions">
            <button type="button" className="primary" onClick={alertTiers} disabled={P.tiers.every((t) => t.now)}><IBell size={14} /> Alert me at buy levels</button>
            <button type="button" className="ghost" onClick={() => openTx({ symbol: meta.symbol, type: "buy" })}><IDown size={14} /> Buy</button>
          </div>
        )}
        {note && <p className="small muted">{note}</p>}
      </Card>

      <div className="qx-grid">
        <Card className="chart-card qa-chart" title="PRICE & LEVELS">
          <LevelChart r={r} height={desktop ? 340 : 240} fmt={m} />
        </Card>
        <Card className="qx-why-card" title="WHY">
          <ul className="qx-why">
            {pass.slice(0, 3).map((c, i) => <li key={`p${i}`} className="ok"><span aria-hidden="true">+</span>{c.text}</li>)}
            {fail.slice(0, 3).map((c, i) => <li key={`f${i}`} className="bad"><span aria-hidden="true">−</span>{c.text}</li>)}
          </ul>
          <p className="hint">{pass.length} of {r.checklist.length} checks are positive, {fail.length} negative.</p>
        </Card>
      </div>

      <button type="button" className="ghost qx-more" aria-expanded={full} onClick={() => setFull((f) => !f)}>{full ? "Hide full analysis" : "Show full analysis"}</button>
      {full && (
        <>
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
        </Card>        <Card className="qa-check" title={`CHECKLIST · ${r.checklist.filter((c) => c.ok).length} / ${r.checklist.length}`}>
          <ul className="qa-checklist">
            {r.checklist.map((c, i) => <li key={i} className={c.ok === true ? "ok" : c.ok === false ? "bad" : "na"}><span>{c.ok === true ? "PASS" : c.ok === false ? "FAIL" : "N/A"}</span>{c.text}</li>)}
          </ul>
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
        </>
      )}
      <p className="hint pad-x">How this works: support and resistance come from swing highs and lows (daily and weekly), the 50/100/200-day and 50/200-week averages, the volume profile, Fibonacci retracements, round numbers, VWAPs and 52-week/all-time extremes. Every zone is replayed against 2 years of prices to see how often it held. Mechanical analysis of past prices, not financial advice.</p>
    </div>
  );
}


/** One bar from the stop to the furthest target: where the price sits between the plan's levels. */
function PriceRail({ r, fmt }: { r: DeepReport; fmt: (v: number) => string }) {
  const P = r.plan;
  if (P.stop === null || !P.tiers.length) return null;
  const tgs = P.targets.map((t) => t.price);
  const lo = Math.min(P.stop, r.price) * 0.995, hi = Math.max(...tgs, r.price) * 1.005;
  const pos = (v: number) => Math.max(0, Math.min(100, ((v - lo) / (hi - lo)) * 100));
  const segs = 48;
  const buyLo = Math.min(...P.tiers.map((t) => t.limit)), buyHi = Math.max(...P.tiers.map((t) => t.limit));
  const nowSeg = Math.min(segs - 1, Math.floor((pos(r.price) / 100) * segs));
  const kind = (i: number) => {
    const v = lo + ((i + 0.5) / segs) * (hi - lo);
    if (i === nowSeg) return "now";
    if (v <= P.stop!) return "stop";
    if (v >= buyLo - (hi - lo) / segs && v <= buyHi + (hi - lo) / segs) return "buy";
    if (tgs.length && v >= Math.min(...tgs)) return "tgt";
    return "";
  };
  return (
    <div className="qx-rail" role="img" aria-label={`Price ${fmt(r.price)} between stop ${fmt(P.stop)} and target ${tgs.length ? fmt(Math.max(...tgs)) : ""}`}>
      <div className="qx-rail-bar">{Array.from({ length: segs }, (_, i) => <i key={i} className={kind(i)} />)}</div>
      <div className="qx-rail-legend">
        <span><i className="stop" />Stop {fmt(P.stop)}</span>
        <span><i className="buy" />Buy {P.tiers.length > 1 ? `${fmt(buyLo)}–${fmt(buyHi)}` : fmt(buyLo)}</span>
        <span><i className="now" />Now</span>
        {tgs.length > 0 && <span><i className="tgt" />Target {fmt(Math.min(...tgs))}</span>}
      </div>
    </div>
  );
}

function LevelChart({ r, height, fmt }: { r: DeepReport; height: number; fmt: (v: number) => string }) {
  const [span, setSpan] = useState<"6M" | "1Y">("6M");
  const [hover, setHover] = useState<number | null>(null);
  const n = span === "6M" ? Math.min(126, r.chart.t.length) : r.chart.t.length;
  const sl = <T,>(xs: T[]) => xs.slice(-n);
  const lo = Math.min(...sl(r.chart.l)), hi = Math.max(...sl(r.chart.h));
  const inView = (v: number) => v >= lo - (hi - lo) * 0.25 && v <= hi + (hi - lo) * 0.25;
  // Only the zones that matter: the plan's zones plus the strongest few in view.
  const planZones = new Set([...r.plan.tiers.map((t) => t.zone), ...r.plan.targets.map((t) => t.zone)].filter(Boolean));
  const shown = r.zones.filter((z) => inView(z.mid) && planZones.has(z));
  const bands: Band[] = shown.map((z) => {
    const a = 0.05 + 0.2 * (z.strength / 100);
    const col = z.kind === "resistance" ? `rgba(255,69,58,${a})` : `rgba(48,209,88,${a})`;
    return { upper: sl(r.chart.t).map(() => z.hi), lower: sl(r.chart.t).map(() => z.lo), color: col };
  });
  const P = r.plan;
  const guides = [
    ...P.tiers.filter((t) => !t.now && inView(t.limit)).map((t, i) => ({ v: t.limit, label: `B${i + 1}`, color: "#64d2ff" })),
    ...(P.stop !== null && inView(P.stop) ? [{ v: P.stop, label: "SL", color: "#ff453a" }] : []),
    ...P.targets.filter((t) => inView(t.price)).map((t, i) => ({ v: t.price, label: `T${i + 1}`, color: "#30d158" })),
  ];
  return (
    <>
      <div className="qa-chart-ctl"><Segmented size="sm" value={span} onChange={setSpan} options={[{ value: "6M", label: "6M" }, { value: "1Y", label: "1Y" }]} /></div>
      <MultiChart
        t={sl(r.chart.t)} height={height} hover={hover} onHover={setHover} xFmt={dateShort}
        yFmt={(v) => (v >= 1000 ? `${(v / 1000).toFixed(v >= 10000 ? 0 : 1)}k` : v.toFixed(v < 10 ? 2 : 0))}
        candles={{ o: sl(r.chart.o), h: sl(r.chart.h), l: sl(r.chart.l), c: sl(r.chart.c) }}
        bands={bands} guides={guides}
        series={[
          { name: "50-day", values: sl(r.chart.s50), color: "#ff9f0a", width: 1.2, fmt },
          { name: "200-day", values: sl(r.chart.s200), color: "#8e8e93", width: 1.2, fmt },
        ]}
      />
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
