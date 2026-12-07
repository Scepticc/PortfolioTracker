// Events calendar (Quant → Calendar) and the "Events" block in the trade plan: earnings and
// ex-dividend dates for your assets plus the big US macro releases, with warnings when an
// event is close enough to make the plan's stop unreliable.
import { useEffect, useMemo, useState } from "react";
import { api, type EventInfo, type EventsResult, type MarketEvent } from "../../api";
import type { EventRisk } from "../../quant/events";
import { Empty, ErrorNote, Spinner } from "../../components/ui";
import { useApp } from "../../context";
import { ticker } from "../../format";

const DAY = 86_400_000;
const KIND: Record<MarketEvent["kind"], string> = { earnings: "Earnings", exdiv: "Ex-div", fomc: "Fed", cpi: "CPI", jobs: "Jobs", macro: "Macro" };
const SESS: Record<string, string> = { pre: "before open", post: "after close", day: "in session" };

export const timeTxt = (e: MarketEvent) =>
  e.kind === "earnings" ? (e.session ? SESS[e.session] : "time tbc")
  : e.kind === "exdiv" ? "all day"
  : new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit" });
export const dayTxt = (ms: number) => new Date(ms).toLocaleDateString([], { weekday: "short", day: "numeric", month: "short" });
const relDay = (ms: number, now: number) => {
  const a = new Date(now); a.setHours(0, 0, 0, 0);
  const d = Math.round((new Date(ms).setHours(0, 0, 0, 0) - a.getTime()) / DAY);
  return d === 0 ? "Today" : d === 1 ? "Tomorrow" : d === -1 ? "Yesterday" : dayTxt(ms);
};
const pct = (v: number) => `${v >= 0 ? "+" : ""}${(v * 100).toFixed(1)}%`;

/** Calendar data for the whole list; asks again while stocks are still being looked up. */
function useCalendar() {
  const [data, setData] = useState<EventsResult | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [n, setN] = useState(0);
  useEffect(() => {
    let live = true;
    api.events(undefined, 45).then((d) => {
      if (!live) return;
      setData(d); setErr(null);
      if (d.missing > 0 && n < 15) setTimeout(() => live && setN((x) => x + 1), 1500);
    }).catch((e) => live && setErr(e));
    return () => { live = false; };
  }, [n]);
  return { data, err };
}

type Filter = "all" | "mine" | "macro";

export function Calendar() {
  const { data, err } = useCalendar();
  const { navigate } = useApp();
  const [filter, setFilter] = useState<Filter>("all");
  const now = Date.now();
  const groups = useMemo(() => {
    if (!data) return [];
    const evs = data.events.filter((e) => (filter === "all" ? true : filter === "mine" ? e.symbol !== null : e.symbol === null))
      .filter((e) => e.at > now - 12 * 3_600_000);
    const m = new Map<string, MarketEvent[]>();
    for (const e of evs) { const k = new Date(e.at).toDateString(); m.set(k, [...(m.get(k) ?? []), e]); }
    return [...m.values()];
  }, [data, filter, now]);
  const soon = data ? data.events.filter((e) => e.kind === "earnings" && e.symbol && data.names[e.symbol]?.held && e.at > now && e.at < now + 7 * DAY) : [];

  return (
    <div className="cal">
      <ErrorNote error={err} />
      <div className="tw-filter" role="tablist" aria-label="Filter events">
        {(["all", "mine", "macro"] as Filter[]).map((f) => (
          <button key={f} type="button" role="tab" aria-selected={filter === f} className={filter === f ? "on" : ""} onClick={() => setFilter(f)}>
            {f === "all" ? "All" : f === "mine" ? "My assets" : "Macro"}
          </button>
        ))}
      </div>
      {soon.length > 0 && (
        <div className="cal-warn" role="note">
          <b>{soon.length === 1 ? "A holding reports this week" : `${soon.length} holdings report this week`}</b>
          <span>{soon.map((e) => `${ticker(e.symbol!)} ${relDay(e.at, now).toLowerCase()}`).join(" · ")}. Prices can gap past a stop on the report.</span>
        </div>
      )}
      {!data ? <div className="center pad"><Spinner /><p className="muted small">Looking up earnings dates…</p></div>
        : !groups.length ? <Empty>No events in the next weeks{filter === "mine" ? " for your assets" : ""}.</Empty>
        : groups.map((g) => (
          <section key={g[0].at} className="cal-day">
            <h3>{relDay(g[0].at, now)}{relDay(g[0].at, now) !== dayTxt(g[0].at) && <span>{dayTxt(g[0].at)}</span>}</h3>
            {g.map((e) => {
              const inf = e.symbol ? data.info[e.symbol] : undefined;
              const held = e.symbol ? data.names[e.symbol]?.held : false;
              return (
                <button key={e.id} type="button" className={`cal-row k-${e.kind} i${e.impact}`} disabled={!e.symbol}
                  onClick={() => e.symbol && navigate(`quant/watchlist/${encodeURIComponent(e.symbol)}`)}>
                  <span className="cal-kind">{KIND[e.kind]}</span>
                  <span className="cal-main">
                    <b>{e.symbol ? ticker(e.symbol) : e.title}{held && <em className="tw-held">HELD</em>}</b>
                    <small>
                      {e.symbol ? (e.kind === "earnings" ? data.names[e.symbol]?.name ?? e.title : e.detail) : e.detail}
                      {e.kind === "earnings" && inf?.avgMove != null ? ` · usually moves ±${(inf.avgMove * 100).toFixed(1)}%` : ""}
                    </small>
                  </span>
                  <span className="cal-time">{timeTxt(e)}{e.estimate && <small>estimated</small>}</span>
                  <span className="cal-imp" aria-label={`Impact ${e.impact} of 3`}>{"●".repeat(e.impact)}<i>{"●".repeat(3 - e.impact)}</i></span>
                </button>
              );
            })}
          </section>
        ))}
      {data && data.missing > 0 && <p className="small muted pad-x">Looking up {data.missing} more…</p>}
      <p className="small muted pad-x">Earnings dates from Yahoo Finance (Nasdaq as backup); macro releases from a public economic calendar; times in your time zone. You get a push the day before an earnings report of an asset on your list and before the big US releases (Fed, inflation, jobs).</p>
    </div>
  );
}

/** The trade plan's events section for one asset. */
export function EventsBlock({ symbol, ev, risk, crypto, fundingYr }: { symbol: string; ev: EventsResult | null; risk: EventRisk | null; crypto: boolean; fundingYr: number | null }) {
  const now = Date.now();
  const mine = (ev?.events ?? []).filter((e) => e.symbol === symbol && e.at > now - 12 * 3_600_000).slice(0, 3);
  const macro = (ev?.events ?? []).filter((e) => e.symbol === null && e.impact >= 2 && e.at > now && e.at < now + 7 * DAY).slice(0, 4);
  const inf: EventInfo | undefined = ev?.info[symbol];
  const hotFunding = crypto && fundingYr !== null && Math.abs(fundingYr) >= 0.3;
  if (!ev && !hotFunding) return null;
  return (
    <div className="tp-ev" aria-label="Upcoming events">
      <span className="label">Events</span>
      {risk?.level === "high" && <div className="tp-note">{risk.text} Consider waiting for the report, or use half size and accept the gap risk.</div>}
      {hotFunding && (
        <div className="tp-note">Funding is {fundingYr! > 0 ? "very high" : "deeply negative"} ({(fundingYr! * 100).toFixed(0)}%/yr): {fundingYr! > 0 ? "longs are crowded and pay heavily. A long squeeze (sharp drop) gets more likely" : "shorts are crowded. A short squeeze (sharp rally) gets more likely"}.</div>
      )}
      {mine.map((e) => (
        <div key={e.id} className="tp-ev-row"><span className={`cal-kind k-${e.kind}`}>{KIND[e.kind]}</span><span>{relDay(e.at, now)} · {timeTxt(e)}{e.estimate ? " (est.)" : ""}</span></div>
      ))}
      {inf && inf.reactions.length > 0 && (
        <div className="tp-ev-rx">
          <span className="muted small">Past reports (estimated reaction)</span>
          <div>{inf.reactions.slice(0, 4).map((r) => (
            <span key={r.at} className={r.move >= 0 ? "u" : "d"} title={r.surprise !== null ? `EPS surprise ${pct(r.surprise)}` : undefined}>
              {new Date(r.at).toLocaleDateString([], { day: "numeric", month: "short", year: "2-digit" })} {pct(r.move)}
            </span>
          ))}</div>
        </div>
      )}
      {macro.map((e) => (
        <div key={e.id} className="tp-ev-row"><span className={`cal-kind k-${e.kind}`}>{KIND[e.kind]}</span><span>{e.title} · {relDay(e.at, now)} {timeTxt(e)}</span></div>
      ))}
      {!mine.length && !macro.length && !hotFunding && <p className="small muted">Nothing scheduled this week.</p>}
    </div>
  );
}
