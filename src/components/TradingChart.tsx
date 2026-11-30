import { useMemo, useState } from "react";
import type { Series } from "../api";
import { compact, money, priceDecimals } from "../format";
import { IBell } from "./Icons";
import { bollinger, macd, rsi, sma } from "../indicators";
import { Legend, MultiChart, type MSeries } from "./MultiChart";

type Toggle = "sma20" | "sma50" | "boll" | "volume" | "rsi" | "macd";
const DEFAULTS: Record<Toggle, boolean> = { sma20: true, sma50: true, boll: false, volume: true, rsi: true, macd: false };
const LABELS: Record<Toggle, string> = { sma20: "SMA 20", sma50: "SMA 50", boll: "Bollinger", volume: "Volume", rsi: "RSI 14", macd: "MACD" };
const COLORS: Record<Toggle, string> = { sma20: "#ff9f0a", sma50: "#0a84ff", boll: "#bf5af2", volume: "#8e8e93", rsi: "#64d2ff", macd: "#ff9f0a" };

function load(): Record<Toggle, boolean> {
  try { return { ...DEFAULTS, ...JSON.parse(localStorage.getItem("indicators") ?? "{}") }; } catch { return DEFAULTS; }
}

export function TradingChart({ s: full, from, xFmt, guides = [], height = 260, onAlert }: {
  s: Series; from?: number; xFmt: (t: number) => string; guides?: { v: number; label: string }[]; height?: number;
  /** Called with a price when the user places an alert on the chart. */
  onAlert?: (price: number) => Promise<void>;
}) {
  const [picking, setPicking] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [hover, setHover] = useState<number | null>(null);
  const [mode, setMode] = useState<"candles" | "line">("candles");
  const [on, setOn] = useState(load);
  const toggle = (k: Toggle) => setOn((o) => {
    const next = { ...o, [k]: !o[k] };
    try { localStorage.setItem("indicators", JSON.stringify(next)); } catch { /* ignore */ }
    return next;
  });


  // Indicators run on the full (warm-up) history, then everything is cut to the visible window.
  const { s, ind } = useMemo(() => {
    const c = full.c;
    const all = { sma20: sma(c, 20), sma50: sma(c, 50), boll: bollinger(c, 20, 2), rsi: rsi(c, 14), macd: macd(c) };
    let k = from ? full.t.findIndex((t) => t >= from) : 0;
    if (k < 0 || full.t.length - k < 2) k = 0;
    const cut = <T,>(xs: T[] | undefined) => xs?.slice(k);
    return {
      s: { ...full, t: full.t.slice(k), c: c.slice(k), o: cut(full.o), h: cut(full.h), l: cut(full.l), v: cut(full.v) } as Series,
      ind: {
        sma20: all.sma20.slice(k), sma50: all.sma50.slice(k), rsi: all.rsi.slice(k),
        boll: { mid: all.boll.mid.slice(k), upper: all.boll.upper.slice(k), lower: all.boll.lower.slice(k) },
        macd: { line: all.macd.line.slice(k), signal: all.macd.signal.slice(k), hist: all.macd.hist.slice(k) },
      },
    };
  }, [full, from]);

  const cur = s.currency;
  const pf = (v: number) => money(v, cur);
  const hasOhlc = !!(s.o && s.h && s.l && s.o.length === s.c.length);
  const hasVol = !!s.v?.some((v) => v > 0);

  const priceSeries: MSeries[] = [];
  if (mode === "line" || !hasOhlc) priceSeries.push({ name: "Close", values: s.c, color: "#f5f5f7", width: 1.8, fmt: pf });
  else priceSeries.push({ name: "Close", values: s.c, color: "transparent", width: 0, fmt: pf, hideInTip: true });
  if (on.sma20) priceSeries.push({ name: "SMA 20", values: ind.sma20, color: COLORS.sma20, width: 1.3, fmt: pf });
  if (on.sma50) priceSeries.push({ name: "SMA 50", values: ind.sma50, color: COLORS.sma50, width: 1.3, fmt: pf });
  if (on.boll) {
    priceSeries.push({ name: "BB upper", values: ind.boll.upper, color: COLORS.boll, width: 1, dash: "3 3", fmt: pf });
    priceSeries.push({ name: "BB lower", values: ind.boll.lower, color: COLORS.boll, width: 1, dash: "3 3", fmt: pf });
  }
  const h = hover ?? s.c.length - 1;
  const last = (xs: (number | null)[]) => xs[h];
  const valStr = (v: number | null | undefined, f = pf) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : f(v));

  return (
    <div className="trading">
      <div className="tc-bar">
        <div className="seg seg-sm" role="group" aria-label="Chart type">
          <button type="button" className={mode === "candles" ? "on" : ""} aria-pressed={mode === "candles"} disabled={!hasOhlc} onClick={() => setMode("candles")}>Candles</button>
          <button type="button" className={mode === "line" ? "on" : ""} aria-pressed={mode === "line"} onClick={() => setMode("line")}>Line</button>
        </div>
        {onAlert && (
          <button type="button" className={`ghost small alert-tool ${picking ? "on" : ""}`} aria-pressed={picking} onClick={() => { setPicking((p) => !p); setNote(null); }}>
            <IBell size={13} /> {picking ? "Tap the chart at your price…" : "Add alert"}
          </button>
        )}
        <Legend
          onToggle={(k) => toggle(k as Toggle)}
          items={(Object.keys(LABELS) as Toggle[]).filter((k) => k !== "volume" || hasVol).map((k) => ({
            key: k, name: LABELS[k], color: COLORS[k], on: on[k],
            value: !on[k] ? undefined
              : k === "sma20" ? valStr(last(ind.sma20))
              : k === "sma50" ? valStr(last(ind.sma50))
              : k === "rsi" ? valStr(last(ind.rsi), (v) => v.toFixed(1))
              : k === "macd" ? valStr(last(ind.macd.hist), (v) => v.toFixed(2))
              : k === "volume" ? valStr(s.v?.[h], (v) => compact(v))
              : undefined,
          }))}
        />
      </div>

      <MultiChart
        t={s.t} series={priceSeries} height={height} hover={hover} onHover={setHover}
        candles={mode === "candles" && hasOhlc ? { o: s.o!, h: s.h!, l: s.l!, c: s.c } : undefined}
        bands={on.boll ? [{ upper: ind.boll.upper, lower: ind.boll.lower, color: "rgba(191,90,242,.08)" }] : []}
        guides={guides.map((g) => ({ ...g, color: "#ff8a80" }))}
        yFmt={(v) => compact(v, cur)} xFmt={xFmt} showX={!(on.volume && hasVol) && !on.rsi && !on.macd}
        pickMode={picking} pickFmt={(v) => money(v, cur, { decimals: priceDecimals(v) })}
        onPick={async (v) => {
          const d = priceDecimals(v);
          const price = Math.round(v * 10 ** d) / 10 ** d;
          setPicking(false);
          try { await onAlert?.(price); setNote(`Alert set at ${money(price, cur, { decimals: d })}`); }
          catch (e) { setNote(e instanceof Error ? e.message : "Could not create alert"); }
        }}
      />
      {note && <p className="small muted">{note}</p>}
      {on.volume && hasVol && (
        <MultiChart
          t={s.t} height={64} hover={hover} onHover={setHover} yFmt={(v) => compact(v)} xFmt={xFmt} showX={!on.rsi && !on.macd}
          series={[{ name: "Volume", values: s.v!, color: "#48484d", kind: "bars", fmt: (v) => compact(v),
            colors: s.c.map((c, i) => (c >= (s.o?.[i] ?? s.c[i - 1] ?? c) ? "rgba(50,215,75,.45)" : "rgba(255,69,58,.45)")) }]}
        />
      )}
      {on.rsi && (
        <MultiChart
          t={s.t} height={84} hover={hover} onHover={setHover} yDomain={[0, 100]} yFmt={(v) => v.toFixed(0)} xFmt={xFmt} showX={!on.macd}
          guides={[{ v: 70, label: "overbought 70", color: "#ff8a80" }, { v: 30, label: "oversold 30", color: "#7ee28f" }]}
          bands={[{ upper: s.c.map(() => 70), lower: s.c.map(() => 30), color: "rgba(100,210,255,.05)" }]}
          series={[{ name: "RSI 14", values: ind.rsi, color: COLORS.rsi, width: 1.4, fmt: (v) => v.toFixed(1) }]}
        />
      )}
      {on.macd && (
        <MultiChart
          t={s.t} height={90} hover={hover} onHover={setHover} zero yFmt={(v) => v.toFixed(Math.abs(v) < 1 ? 2 : Math.abs(v) < 10 ? 1 : 0)} xFmt={xFmt}
          series={[
            { name: "Histogram", values: ind.macd.hist, color: "rgba(50,215,75,.6)", colorNeg: "rgba(255,69,58,.6)", kind: "bars", fmt: (v) => v.toFixed(3) },
            { name: "MACD", values: ind.macd.line, color: "#ff9f0a", width: 1.3, fmt: (v) => v.toFixed(3) },
            { name: "Signal", values: ind.macd.signal, color: "#0a84ff", width: 1.3, fmt: (v) => v.toFixed(3) },
          ]}
        />
      )}
      <p className="hint tc-hint">
        SMA = average price over 20/50 periods · Bollinger = 2σ band · RSI above 70 is stretched, below 30 is washed out · MACD crossing its signal hints at a momentum change.
      </p>
    </div>
  );
}
