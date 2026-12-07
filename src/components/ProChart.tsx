// Dark, TradingView-style chart for the Quant tab: monochrome candles with volume, toggleable
// overlays (moving averages, Bollinger, Ichimoku, VWAP, Supertrend, Fibonacci, supply/demand
// zones, plan lines) and lower panes (RSI, MACD, Stochastic, ADX, ATR, OBV). Drag to pan,
// wheel or buttons to zoom, hover/touch for the crosshair.
import type { Smc } from "../quant/edge";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent as RPointerEvent, type ReactNode } from "react";
import { adx, atr, bollinger, ema, fibLevels, ichimoku, macd, obv, rsi, sma, stochastic, supertrend, volMa, vwap, type Bars, type Num } from "../quant/ta";

export type IndKey =
  | "ema20" | "ema50" | "sma100" | "sma200" | "bb" | "ichimoku" | "vwap" | "supertrend" | "zones" | "fib" | "plan" | "liq" | "smc" | "volume"
  | "rsi" | "macd" | "stoch" | "adx" | "atr" | "obv";

export const INDICATORS: { key: IndKey; label: string; group: "Overlays" | "Levels" | "Panes"; color: string; hint: string }[] = [
  { key: "ema20", label: "EMA 20", group: "Overlays", color: "#F7C548", hint: "Short-term trend" },
  { key: "ema50", label: "EMA 50", group: "Overlays", color: "#2962FF", hint: "Medium-term trend" },
  { key: "sma100", label: "SMA 100", group: "Overlays", color: "#4CAF50", hint: "Slower trend line" },
  { key: "sma200", label: "SMA 200", group: "Overlays", color: "#FF6D00", hint: "Long-term trend, bull/bear line" },
  { key: "bb", label: "Bollinger Bands 20, 2", group: "Overlays", color: "#AB47BC", hint: "Volatility envelope" },
  { key: "ichimoku", label: "Ichimoku Cloud", group: "Overlays", color: "#26A69A", hint: "Trend, momentum and support in one" },
  { key: "vwap", label: "Anchored VWAP", group: "Overlays", color: "#E040FB", hint: "Average price paid since the left edge" },
  { key: "supertrend", label: "Supertrend 10, 3", group: "Overlays", color: "#26A69A", hint: "Trailing trend stop" },
  { key: "volume", label: "Volume", group: "Overlays", color: "#26A69A", hint: "Traded volume with 20-bar average" },
  { key: "zones", label: "Supply / demand zones", group: "Levels", color: "#D1D4DC", hint: "Where buyers or sellers stepped in" },
  { key: "plan", label: "Buy, stop and target", group: "Levels", color: "#64D2FF", hint: "The plan's levels" },
  { key: "smc", label: "Smart money: gaps, order blocks, BOS", group: "Levels", color: "#B388FF", hint: "Unfilled gaps, last candle before a breakout, structure breaks" },
  { key: "liq", label: "Liquidations (estimated)", group: "Levels", color: "#FF9F0A", hint: "Crypto: where leveraged traders get forced out" },
  { key: "fib", label: "Fibonacci retracement", group: "Levels", color: "#B2B5BE", hint: "Of the visible swing" },
  { key: "rsi", label: "RSI 14", group: "Panes", color: "#7E57C2", hint: "Overbought above 70, oversold below 30" },
  { key: "macd", label: "MACD 12, 26, 9", group: "Panes", color: "#2962FF", hint: "Momentum and crossovers" },
  { key: "stoch", label: "Stochastic 14, 3", group: "Panes", color: "#2962FF", hint: "Position in the recent range" },
  { key: "adx", label: "ADX / DMI 14", group: "Panes", color: "#FF6D00", hint: "Trend strength and direction" },
  { key: "atr", label: "ATR 14", group: "Panes", color: "#B2B5BE", hint: "Average daily range" },
  { key: "obv", label: "On-balance volume", group: "Panes", color: "#26A69A", hint: "Volume flowing in or out" },
];
export const DEFAULT_IND: Record<IndKey, boolean> = {
  ema20: false, ema50: true, sma100: true, sma200: false, bb: false, ichimoku: false, vwap: false, supertrend: false,
  volume: true, zones: true, plan: true, liq: true, smc: true, fib: false, rsi: true, macd: false, stoch: false, adx: false, atr: false, obv: false,
};
const PANES: IndKey[] = ["rsi", "macd", "stoch", "adx", "atr", "obv"];

export interface ChartZone { lo: number; hi: number; kind: "supply" | "demand"; label: string }
export interface ChartLine { price: number; label: string; color: string; dash?: boolean }
/** Estimated liquidations per price bin (shares of the total), drawn as a side histogram. */
export interface ChartHeat { lo: number; hi: number; long: number; short: number }

const C = { bg: "#0B0C0E", grid: "#17191E", text: "#868993", strong: "#D1D4DC", up: "#26A69A", down: "#EF5350", candle: "#D1D4DC" };
const AXIS = 66;

function useSize() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(800);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(260, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Date of a candle; intraday candles also show the hour (in your own time zone). */
function when(t: number, intraday: boolean, long: boolean) {
  const d = new Date(t);
  if (intraday) return `${d.toLocaleDateString("en-GB", { day: "numeric", month: "short" })} ${d.toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" })}`;
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "short", year: long ? "numeric" : "2-digit", timeZone: "UTC" });
}

function niceTicks(lo: number, hi: number, count: number) {
  const span = hi - lo || 1, raw = span / count, mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count + 1) ?? raw;
  const out: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) out.push(v);
  return out;
}

const compactNum = (v: number) => {
  const a = Math.abs(v);
  return a >= 1e9 ? `${(v / 1e9).toFixed(2)}B` : a >= 1e6 ? `${(v / 1e6).toFixed(2)}M` : a >= 1e3 ? `${(v / 1e3).toFixed(1)}K` : v.toFixed(a < 10 ? 2 : 0);
};

/** Path through non-null values, x() and y() mapping index and value to pixels. */
function linePath(vals: Num[], from: number, to: number, x: (i: number) => number, y: (v: number) => number) {
  let d = "", pen = false;
  for (let i = from; i <= to; i++) {
    const v = vals[i];
    if (v === null || v === undefined || !Number.isFinite(v)) { pen = false; continue; }
    d += `${pen ? "L" : "M"}${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
    pen = true;
  }
  return d;
}

export function ProChart({ bars, tfMs, title, zones, lines, heat, smc, ind, onToggle, mainHeight, fmt }: {
  bars: Bars; tfMs: number; title: ReactNode; zones: ChartZone[]; lines: ChartLine[]; heat?: ChartHeat[] | null; smc?: Smc | null;
  ind: Record<IndKey, boolean>; onToggle: (k: IndKey) => void; mainHeight: number; fmt: (v: number) => string;
}) {
  const [ref, W] = useSize();
  const n = bars.c.length;
  const defCount = Math.min(n, W < 600 ? 90 : 160);
  const [view, setView] = useState({ count: defCount, end: n - 1 + Math.round(defCount * 0.12) });
  const [hover, setHover] = useState<{ i: number; y: number } | null>(null);
  const [menu, setMenu] = useState(false);
  const drag = useRef<{ x: number; end: number; y: number; lo: number; hi: number; manual: boolean } | null>(null);
  // Manual price scale (null = auto-fit to the visible candles), set by dragging the price axis.
  const [yr, setYr] = useState<{ lo: number; hi: number } | null>(null);
  const axisDrag = useRef<{ y: number; lo: number; hi: number } | null>(null);
  const lastTap = useRef(0);
  // Two-finger pinch: active touch points and the pinch start (finger distance, candle count).
  const touches = useRef(new Map<number, number>());
  const pinch = useRef<{ dist: number; count: number } | null>(null);
  const timeDrag = useRef<{ x: number; count: number } | null>(null);
  const lastTimeTap = useRef(0);
  const wheelRef = useRef<(e: WheelEvent) => void>(() => {});
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const h = (e: WheelEvent) => wheelRef.current(e);
    el.addEventListener("wheel", h, { passive: false });
    return () => el.removeEventListener("wheel", h);
  }, [ref]);
  // A new timeframe or asset resets the view; a live-price refresh that adds one bar only
  // slides it along, so the user's zoom and scroll stay where they were.
  const seen = useRef({ n, tfMs, t0: bars.t[0] });
  useEffect(() => {
    const p = seen.current;
    seen.current = { n, tfMs, t0: bars.t[0] };
    if (p.tfMs === tfMs && p.t0 === bars.t[0] && n - p.n >= 0 && n - p.n <= 2) {
      if (n !== p.n) setView((v) => ({ ...v, end: v.end + (n - p.n) }));
      return;
    }
    setView({ count: defCount, end: n - 1 + Math.round(defCount * 0.12) });
    setYr(null);
  }, [n, tfMs, bars.t]); // eslint-disable-line react-hooks/exhaustive-deps

  // Indicators over the full series (cheap: a few thousand points at most).
  const calc = useMemo(() => {
    const c = bars.c;
    return {
      ema20: ema(c, 20), ema50: ema(c, 50), sma100: sma(c, 100), sma200: sma(c, 200),
      bb: bollinger(c, 20, 2), ichi: ichimoku(bars), st: supertrend(bars), volMa: volMa(bars.v, 20),
      rsi: rsi(c, 14), macd: macd(c), stoch: stochastic(bars), adx: adx(bars), atr: atr(bars.h, bars.l, c, 14), obv: obv(bars),
    };
  }, [bars]);

  const count = Math.max(20, Math.min(view.count, n + 40));
  const end = Math.max(Math.min(view.end, n - 1 + Math.round(count * 0.5)), Math.min(n - 1, count - 1));
  const first = end - count + 1;
  const vFrom = Math.max(0, first), vTo = Math.min(n - 1, end);
  const PW = Math.max(50, W - AXIS);
  const step = PW / count;
  const x = (i: number) => (i - first) * step + step / 2;
  const bw = Math.max(1, Math.min(14, step * 0.62));

  // Price range of what's visible (plus visible overlay values).
  let lo = Infinity, hi = -Infinity;
  for (let i = vFrom; i <= vTo; i++) { lo = Math.min(lo, bars.l[i]); hi = Math.max(hi, bars.h[i]); }
  const span0 = hi - lo || hi * 0.05 || 1;
  const consider = (v: Num | undefined) => { if (v !== null && v !== undefined && Number.isFinite(v) && v > lo - span0 * 0.6 && v < hi + span0 * 0.6) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
  if (ind.plan) lines.forEach((l) => consider(l.price));
  if (ind.zones) zones.forEach((z) => { consider(z.lo); consider(z.hi); });
  for (const [on, arr] of [[ind.ema50, calc.ema50], [ind.sma100, calc.sma100], [ind.sma200, calc.sma200]] as const) if (on) for (let i = vFrom; i <= vTo; i += 3) consider(arr[i]);
  const pad = (hi - lo) * 0.06; lo -= pad; hi += pad;
  if (yr) { lo = yr.lo; hi = yr.hi; }
  const mainTop = 8, volH = ind.volume ? mainHeight * 0.2 : 0;
  const mainBot = mainHeight - 6;
  const y = (v: number) => mainTop + (1 - (v - lo) / (hi - lo)) * (mainBot - mainTop);
  const yInv = (py: number) => lo + (1 - (py - mainTop) / (mainBot - mainTop)) * (hi - lo);

  // Candles and volume.
  let up = "", down = "", wicks = "", volUp = "", volDn = "";
  let vmax = 0;
  for (let i = vFrom; i <= vTo; i++) vmax = Math.max(vmax, bars.v[i]);
  for (let i = vFrom; i <= vTo; i++) {
    const cx = x(i), o = bars.o[i], c = bars.c[i];
    wicks += `M${cx.toFixed(1)} ${y(bars.h[i]).toFixed(1)}V${y(bars.l[i]).toFixed(1)}`;
    const yt = y(Math.max(o, c)), yb = Math.max(y(Math.min(o, c)), yt + 0.8);
    const r = `M${(cx - bw / 2).toFixed(1)} ${yt.toFixed(1)}h${bw.toFixed(1)}V${yb.toFixed(1)}h-${bw.toFixed(1)}Z`;
    if (c >= o) up += r; else down += r;
    if (ind.volume && vmax > 0) {
      const vh = (bars.v[i] / vmax) * volH;
      const vr = `M${(cx - bw / 2).toFixed(1)} ${mainBot}h${bw.toFixed(1)}v-${vh.toFixed(1)}h-${bw.toFixed(1)}Z`;
      if (c >= o) volUp += vr; else volDn += vr;
    }
  }
  const pTicks = niceTicks(lo, hi, Math.max(3, Math.round(mainHeight / 70)));
  const decimals = hi < 10 ? 3 : hi < 1000 ? 2 : 0;
  const axisFmt = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });

  // Time labels: month starts, year starts in bold. Intraday: day starts (local time).
  const intraday = tfMs < 86_400_000;
  const tLabels: { x: number; label: string; year: boolean }[] = [];
  let lastKey = "";
  const minGap = 64;
  for (let i = Math.max(1, vFrom); i <= vTo; i++) {
    const d = new Date(bars.t[i]), pd = new Date(bars.t[i - 1]);
    let label: string, yearStart: boolean;
    if (intraday) {
      if (d.toDateString() === pd.toDateString()) continue;
      yearStart = d.getMonth() !== pd.getMonth();
      label = yearStart ? d.toLocaleDateString("en-GB", { month: "short" }) : String(d.getDate());
    } else {
      yearStart = d.getUTCFullYear() !== pd.getUTCFullYear();
      const monthStart = d.getUTCMonth() !== pd.getUTCMonth();
      if (!monthStart && !yearStart) continue;
      label = yearStart ? String(d.getUTCFullYear()) : d.toLocaleDateString("en-GB", { month: "short", timeZone: "UTC" });
    }
    const px = x(i);
    const prev = tLabels[tLabels.length - 1];
    if (prev && px - prev.x < minGap) { if (yearStart && !prev.year) tLabels[tLabels.length - 1] = { x: px, label, year: true }; continue; }
    if (label !== lastKey) tLabels.push({ x: px, label, year: yearStart });
    lastKey = label;
  }

  // Zones: boxes from where price last traded through them, into the future.
  const zoneBoxes = ind.zones ? zones.map((z) => {
    let s = n - 1;
    for (let i = n - 1; i >= 0; i--) if (bars.l[i] <= z.hi && bars.h[i] >= z.lo) { s = i; break; }
    while (s > 0 && bars.l[s - 1] <= z.hi && bars.h[s - 1] >= z.lo) s--;
    const x0 = Math.max(0, x(s) - step / 2), x1 = Math.min(PW, x(n - 1 + Math.round(count * 0.1)));
    return { ...z, x0, x1, y0: y(z.hi), y1: y(z.lo) };
  }).filter((z) => z.x1 > z.x0 && z.y1 > 0 && z.y0 < mainHeight) : [];

  const fib = ind.fib ? fibLevels(bars, vFrom, vTo) : [];
  const ichi = calc.ichi;
  const cloud = (() => {
    if (!ind.ichimoku) return { g: "", r: "" };
    let g = "", r = "";
    for (let i = Math.max(first, 1); i <= Math.min(end, n - 1 + ichi.shift); i++) {
      const a0 = ichi.spanA[i - 1], a1 = ichi.spanA[i], b0 = ichi.spanB[i - 1], b1 = ichi.spanB[i];
      if ([a0, a1, b0, b1].some((v) => v === null)) continue;
      const seg = `M${x(i - 1).toFixed(1)} ${y(a0!).toFixed(1)}L${x(i).toFixed(1)} ${y(a1!).toFixed(1)}L${x(i).toFixed(1)} ${y(b1!).toFixed(1)}L${x(i - 1).toFixed(1)} ${y(b0!).toFixed(1)}Z`;
      if (a1! >= b1!) g += seg; else r += seg;
    }
    return { g, r };
  })();
  const vw = ind.vwap ? vwap(bars, vFrom) : [];

  // Last price label and time to candle close.
  const last = bars.c[n - 1], prevClose = bars.c[n - 2] ?? last;
  const lastUp = last >= prevClose;
  const closeAt = bars.t[n - 1] + tfMs;
  const left = closeAt - Date.now();
  const countdown = left > 0 ? (left > 86_400_000 ? `${Math.floor(left / 86_400_000)}d ${Math.floor((left % 86_400_000) / 3_600_000)}h` : `${Math.floor(left / 3_600_000)}h ${Math.floor((left % 3_600_000) / 60_000)}m`) : null;

  const hi_ = hover && hover.i >= 0 && hover.i < n ? hover.i : null;
  const at = hi_ ?? n - 1;
  const panes = PANES.filter((k) => ind[k]);
  const paneH = 96;

  const onWheel = (e: WheelEvent) => {
    e.preventDefault();
    if (!e.ctrlKey && Math.abs(e.deltaX) > Math.abs(e.deltaY)) { setView((v) => ({ ...v, end: v.end + Math.round(e.deltaX / step) })); return; }
    const f = e.deltaY > 0 ? 1.12 : 1 / 1.12;
    setView((v) => {
      const nc = Math.round(Math.max(20, Math.min(n + 40, v.count * f)));
      return { count: nc, end: v.end };
    });
  };
  wheelRef.current = onWheel;
  const zoom = (f: number) => setView((v) => ({ count: Math.round(Math.max(20, Math.min(n + 40, v.count * f))), end: v.end }));
  const reset = () => { setView({ count: defCount, end: n - 1 + Math.round(defCount * 0.12) }); setYr(null); };
  const plotH = mainBot - mainTop;
  // Time axis: drag right to widen the candles (fewer, bigger), left to fit more in; the
  // newest candle stays put. Double-tap returns to the default width.
  const timePointer = (e: RPointerEvent, kind: "down" | "move" | "up") => {
    e.stopPropagation();
    if (kind === "down") {
      const now = Date.now();
      if (now - lastTimeTap.current < 300) { setView((v) => ({ ...v, count: defCount })); timeDrag.current = null; lastTimeTap.current = 0; return; }
      lastTimeTap.current = now;
      timeDrag.current = { x: e.clientX, count };
      try { (e.target as Element).setPointerCapture?.(e.pointerId); } catch { /* touch already ended */ }
      return;
    }
    if (kind === "up") { timeDrag.current = null; return; }
    const t = timeDrag.current;
    if (!t || !e.buttons) return;
    const nc = Math.round(Math.max(20, Math.min(n + 40, t.count * Math.exp(-((e.clientX - t.x) / PW) * 2.2))));
    setView((v) => (v.count === nc ? v : { ...v, count: nc }));
  };
  // Price axis: drag up to stretch prices (see finer steps, e.g. 60.00–61.00), drag down to
  // squeeze them; double-tap returns to auto-fit. Same as TradingView's price scale.
  const axisPointer = (e: RPointerEvent, kind: "down" | "move" | "up") => {
    e.stopPropagation();
    if (kind === "down") {
      const now = Date.now();
      if (now - lastTap.current < 300) { setYr(null); axisDrag.current = null; lastTap.current = 0; return; }
      lastTap.current = now;
      axisDrag.current = { y: e.clientY, lo, hi };
      try { (e.target as Element).setPointerCapture?.(e.pointerId); } catch { /* touch already ended */ }
      return;
    }
    if (kind === "up") { axisDrag.current = null; return; }
    const a = axisDrag.current;
    if (!a || !e.buttons) return;
    const f = Math.exp(((e.clientY - a.y) / plotH) * 2.2);
    const mid = (a.lo + a.hi) / 2, half = Math.max((a.hi - a.lo) / 2 * f, Math.abs(mid) * 1e-5 || 1e-9);
    setYr({ lo: mid - half, hi: mid + half });
  };
  const pointer = (e: RPointerEvent, kind: "down" | "move" | "up") => {
    const rect = ref.current!.getBoundingClientRect();
    const px = e.clientX - rect.left, py = e.clientY - rect.top;
    if (e.pointerType === "touch") {
      if (kind === "up") touches.current.delete(e.pointerId); else touches.current.set(e.pointerId, e.clientX);
      const xs = [...touches.current.values()];
      if (kind === "down" && xs.length === 2) {
        pinch.current = { dist: Math.max(20, Math.abs(xs[0] - xs[1])), count };
        drag.current = null; setHover(null);
        return;
      }
      if (pinch.current) {
        if (kind === "move" && xs.length === 2) {
          const p = pinch.current, nc = Math.round(Math.max(20, Math.min(n + 40, (p.count * p.dist) / Math.max(20, Math.abs(xs[0] - xs[1])))));
          setView((v) => (v.count === nc ? v : { ...v, count: nc }));
        }
        if (xs.length < 2) { pinch.current = null; drag.current = null; }
        return;
      }
    }
    if (kind === "down") { drag.current = { x: e.clientX, end, y: e.clientY, lo, hi, manual: !!yr }; try { (e.target as Element).setPointerCapture?.(e.pointerId); } catch { /* pointer already gone (touch ended) */ } }
    if (kind === "up") drag.current = null;
    if (kind === "move" && drag.current && e.buttons) {
      // Read the drag start now: the state update runs later, after a touch may have ended.
      const d = drag.current, startEnd = d.end, dx = e.clientX - d.x;
      setView((v) => ({ ...v, end: startEnd - Math.round(dx / step) }));
      // With a manual price scale the chart also moves up and down with your finger.
      if (d.manual) { const shift = ((e.clientY - d.y) / plotH) * (d.hi - d.lo); setYr({ lo: d.lo + shift, hi: d.hi + shift }); }
    }
    const i = Math.floor(px / step) + first;
    setHover(px < PW ? { i, y: py } : null);
  };

  const legendVal = (arr: Num[], i: number) => { const v = arr[i]; return v === null || v === undefined ? "—" : axisFmt(v); };
  const ovl: { key: IndKey; text: ReactNode }[] = [];
  if (ind.ema20) ovl.push({ key: "ema20", text: <>EMA 20 <b>{legendVal(calc.ema20, at)}</b></> });
  if (ind.ema50) ovl.push({ key: "ema50", text: <>EMA 50 <b>{legendVal(calc.ema50, at)}</b></> });
  if (ind.sma100) ovl.push({ key: "sma100", text: <>SMA 100 <b>{legendVal(calc.sma100, at)}</b></> });
  if (ind.sma200) ovl.push({ key: "sma200", text: <>SMA 200 <b>{legendVal(calc.sma200, at)}</b></> });
  if (ind.bb) ovl.push({ key: "bb", text: <>BB 20 2 <b>{legendVal(calc.bb.upper, at)}</b> <b>{legendVal(calc.bb.lower, at)}</b></> });
  if (ind.ichimoku) ovl.push({ key: "ichimoku", text: <>Ichimoku <b>{legendVal(ichi.tenkan, at)}</b> <b>{legendVal(ichi.kijun, at)}</b></> });
  if (ind.vwap) ovl.push({ key: "vwap", text: <>VWAP <b>{legendVal(vw, at)}</b></> });
  if (ind.supertrend) ovl.push({ key: "supertrend", text: <>Supertrend <b>{legendVal(calc.st.line, at)}</b></> });
  if (ind.volume) ovl.push({ key: "volume", text: <>Vol <b>{compactNum(bars.v[at])}</b></> });
  const colorOf = (k: IndKey) => INDICATORS.find((x) => x.key === k)!.color;

  return (
    <div className="pc">
      <div className="pc-toolbar">
        <div className="pc-title">{title}</div>
        <div className="pc-tools">
          <button type="button" className={`pc-btn ${menu ? "on" : ""}`} aria-expanded={menu} onClick={() => setMenu((m) => !m)}>
            <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true"><path d="M3 17l5-6 4 4 8-10" /><path d="M14 5h6v6" /></svg>
            Indicators
          </button>
          <button type="button" className="pc-btn icon" aria-label="Zoom out" onClick={() => zoom(1.4)}>−</button>
          <button type="button" className="pc-btn icon" aria-label="Zoom in" onClick={() => zoom(1 / 1.4)}>+</button>
          <button type="button" className="pc-btn icon" aria-label="Reset view" onClick={reset}>⟲</button>
        </div>
        {menu && (
          <div className="pc-menu" role="dialog" aria-label="Indicators">
            {(["Overlays", "Levels", "Panes"] as const).map((g) => (
              <fieldset key={g}>
                <legend>{g === "Panes" ? "Oscillators (own pane)" : g}</legend>
                {INDICATORS.filter((x) => x.group === g).map((x) => (
                  <label key={x.key} className="pc-check">
                    <input type="checkbox" checked={ind[x.key]} onChange={() => onToggle(x.key)} />
                    <i style={{ background: x.color }} />
                    <span><b>{x.label}</b><small>{x.hint}</small></span>
                  </label>
                ))}
              </fieldset>
            ))}
            <button type="button" className="pc-btn" onClick={() => setMenu(false)}>Done</button>
          </div>
        )}
      </div>

      <div ref={ref} className={yr ? "pc-area manual" : "pc-area"}
        onPointerDown={(e) => pointer(e, "down")} onPointerMove={(e) => pointer(e, "move")} onPointerUp={(e) => pointer(e, "up")}
        onPointerLeave={(e) => { setHover(null); drag.current = null; touches.current.delete(e.pointerId); if (touches.current.size < 2) pinch.current = null; }}
        onPointerCancel={(e) => { setHover(null); drag.current = null; touches.current.delete(e.pointerId); pinch.current = null; }}>
        <div className="pc-legend">
          <span className="pc-ohlc">
            O <b className={bars.c[at] >= bars.o[at] ? "u" : "d"}>{axisFmt(bars.o[at])}</b> H <b className={bars.c[at] >= bars.o[at] ? "u" : "d"}>{axisFmt(bars.h[at])}</b> L <b className={bars.c[at] >= bars.o[at] ? "u" : "d"}>{axisFmt(bars.l[at])}</b> C <b className={bars.c[at] >= bars.o[at] ? "u" : "d"}>{axisFmt(bars.c[at])}</b>
            <em>{when(bars.t[at], intraday, true)}</em>
          </span>
          {ovl.map((o) => (
            <span key={o.key} className="pc-ov" style={{ color: colorOf(o.key) }}>
              {o.text}
              <button type="button" aria-label={`Hide ${o.key}`} onClick={(e) => { e.stopPropagation(); onToggle(o.key); }} onPointerDown={(e) => e.stopPropagation()}>×</button>
            </span>
          ))}
        </div>
        <svg width={W} height={mainHeight} className="pc-svg" role="img" aria-label="Price chart">
          {pTicks.map((v) => <line key={v} x1={0} x2={PW} y1={y(v)} y2={y(v)} stroke={C.grid} />)}
          {tLabels.map((t) => <line key={t.x} x1={t.x} x2={t.x} y1={0} y2={mainHeight} stroke={C.grid} />)}
          {ind.liq && heat && heat.length > 0 && (() => {
            const top = Math.max(...heat.map((b) => Math.max(b.long, b.short))) || 1;
            return (
              <g aria-hidden="true">
                {heat.map((b, i) => {
                  const v = Math.max(b.long, b.short), y0 = y(b.hi), y1 = y(b.lo);
                  if (y1 < mainTop || y0 > mainBot) return null;
                  const w = (v / top) * PW * 0.3;
                  return <rect key={i} x={PW - w} y={y0} width={w} height={Math.max(1.5, y1 - y0 - 0.5)} fill={b.long >= b.short ? "#FF9F0A" : "#40C8E0"} fillOpacity={0.12 + 0.4 * (v / top)} />;
                })}
              </g>
            );
          })()}
          {ind.smc && smc && (
            <g aria-hidden="true">
              {smc.gaps.map((g) => {
                const x0 = x(g.i - 2); if (x0 > PW) return null;
                const y0 = y(g.hi), y1 = y(g.lo);
                return <g key={`g${g.i}${g.dir}`}><rect x={Math.max(0, x0)} y={y0} width={PW - Math.max(0, x0)} height={Math.max(1.5, y1 - y0)} fill={g.dir === "bull" ? "#B388FF" : "#FF8A80"} fillOpacity={0.1} />
                  {x0 >= 0 && <text x={x0 + 3} y={y0 + 10} className="pc-smc">FVG</text>}</g>;
              })}
              {smc.blocks.map((o) => {
                const x0 = x(o.i) - bw / 2; if (x0 > PW) return null;
                const y0 = y(o.hi), y1 = y(o.lo);
                return <g key={`o${o.i}`}><rect x={Math.max(0, x0)} y={y0} width={PW - Math.max(0, x0)} height={Math.max(1.5, y1 - y0)} fill={o.dir === "bull" ? "#2962FF" : "#FF6D00"} fillOpacity={0.12} stroke={o.dir === "bull" ? "#2962FF" : "#FF6D00"} strokeOpacity={0.35} strokeDasharray="2 3" />
                  {x0 >= 0 && <text x={x0 + 3} y={y1 - 3} className="pc-smc">OB</text>}</g>;
              })}
              {smc.breaks.map((k) => {
                const x1 = x(k.i), x0 = Math.max(0, x(k.i - 10));
                if (x1 < 0 || x0 > PW) return null;
                const yy = y(k.price), col = k.dir === "up" ? "#26A69A" : "#EF5350";
                return <g key={`b${k.i}`}><line x1={x0} x2={x1} y1={yy} y2={yy} stroke={col} strokeWidth={1} strokeDasharray="4 2" />
                  <text x={(x0 + x1) / 2} y={k.dir === "up" ? yy - 3 : yy + 10} textAnchor="middle" className="pc-smc" style={{ fill: col }}>{k.kind}</text></g>;
              })}
            </g>
          )}
          {zoneBoxes.map((z, i) => (
            <g key={i}>
              <rect x={z.x0} y={z.y0} width={z.x1 - z.x0} height={Math.max(2, z.y1 - z.y0)} fill={z.kind === "supply" ? "#EF5350" : "#26A69A"} fillOpacity={0.12} stroke={C.strong} strokeOpacity={0.45} />
              <text x={Math.max(4, Math.min(z.x0 + 4, PW - 130))} y={z.kind === "supply" ? z.y0 - 4 : z.y1 + 11} className="pc-zlabel">{z.label}</text>
            </g>
          ))}
          {ind.ichimoku && <><path d={cloud.g} fill="#26A69A" fillOpacity={0.12} /><path d={cloud.r} fill="#EF5350" fillOpacity={0.12} />
            <path d={linePath(ichi.tenkan, vFrom, vTo, x, y)} stroke="#2962FF" strokeWidth={1} fill="none" />
            <path d={linePath(ichi.kijun, vFrom, vTo, x, y)} stroke="#B71C1C" strokeWidth={1} fill="none" /></>}
          {ind.bb && <><path d={linePath(calc.bb.upper, vFrom, vTo, x, y)} stroke="#AB47BC" strokeWidth={1} fill="none" />
            <path d={linePath(calc.bb.lower, vFrom, vTo, x, y)} stroke="#AB47BC" strokeWidth={1} fill="none" />
            <path d={linePath(calc.bb.mid, vFrom, vTo, x, y)} stroke="#AB47BC" strokeOpacity={0.5} strokeWidth={1} fill="none" /></>}
          {ind.volume && <><path d={volUp} fill={C.up} fillOpacity={0.4} /><path d={volDn} fill={C.down} fillOpacity={0.4} /></>}
          {fib.map((f) => (
            <g key={f.ratio}>
              <line x1={0} x2={PW} y1={y(f.price)} y2={y(f.price)} stroke="#B2B5BE" strokeOpacity={0.4} strokeDasharray="1 3" />
              <text x={PW * 0.62} y={y(f.price) - 3} textAnchor="end" className="pc-zlabel" opacity={0.7}>Fib {f.ratio.toFixed(3)} · {axisFmt(f.price)}</text>
            </g>
          ))}
          {ind.sma200 && <path d={linePath(calc.sma200, vFrom, vTo, x, y)} stroke="#FF6D00" strokeWidth={1.5} fill="none" />}
          {ind.sma100 && <path d={linePath(calc.sma100, vFrom, vTo, x, y)} stroke="#4CAF50" strokeWidth={1.5} fill="none" />}
          {ind.ema50 && <path d={linePath(calc.ema50, vFrom, vTo, x, y)} stroke="#2962FF" strokeWidth={1.5} fill="none" />}
          {ind.ema20 && <path d={linePath(calc.ema20, vFrom, vTo, x, y)} stroke="#F7C548" strokeWidth={1.2} fill="none" />}
          {ind.vwap && <path d={linePath(vw, vFrom, vTo, x, y)} stroke="#E040FB" strokeWidth={1.3} fill="none" />}
          {ind.supertrend && <>
            <path d={linePath(calc.st.line.map((v, i) => (calc.st.up[i] ? v : null)), vFrom, vTo, x, y)} stroke="#26A69A" strokeWidth={1.5} fill="none" />
            <path d={linePath(calc.st.line.map((v, i) => (calc.st.up[i] ? null : v)), vFrom, vTo, x, y)} stroke="#EF5350" strokeWidth={1.5} fill="none" /></>}
          <path d={wicks} stroke="#9598A1" strokeWidth={1} fill="none" />
          <path d={up} style={{ fill: "var(--tv-bg, #0B0C0E)" }} stroke={C.candle} strokeWidth={1} />
          <path d={down} fill={C.candle} />
          {ind.plan && lines.map((l) => (
            <g key={l.label}>
              <line x1={0} x2={PW} y1={y(l.price)} y2={y(l.price)} stroke={l.color} strokeDasharray={l.dash ? "5 4" : undefined} strokeOpacity={0.9} />
              <text x={PW - 6} y={y(l.price) - 4} textAnchor="end" className="pc-plabel" fill={l.color}>{l.label}</text>
            </g>
          ))}
          <line x1={0} x2={PW} y1={y(last)} y2={y(last)} stroke={lastUp ? C.up : C.down} strokeDasharray="1 3" />
          {hi_ !== null && <>
            <line x1={x(hi_)} x2={x(hi_)} y1={0} y2={mainHeight} stroke="#9598A1" strokeDasharray="3 3" strokeOpacity={0.6} />
            {hover && hover.y < mainHeight && <line x1={0} x2={PW} y1={hover.y} y2={hover.y} stroke="#9598A1" strokeDasharray="3 3" strokeOpacity={0.6} />}
          </>}
          <line x1={PW} x2={PW} y1={0} y2={mainHeight} stroke={C.grid} />
          {pTicks.map((v) => <text key={`t${v}`} x={PW + 8} y={y(v) + 4} className="pc-axis">{axisFmt(v)}</text>)}
        </svg>
        <div className="pc-yaxis" style={{ left: PW, width: W - PW, height: mainHeight }} aria-label="Price scale: drag up or down to scale, double-tap for auto"
          onPointerDown={(e) => axisPointer(e, "down")} onPointerMove={(e) => axisPointer(e, "move")} onPointerUp={(e) => axisPointer(e, "up")}
          onPointerCancel={() => { axisDrag.current = null; }} />
        {yr && <button type="button" className="pc-auto" style={{ top: mainHeight - 26 }} onClick={() => setYr(null)} onPointerDown={(e) => e.stopPropagation()}>Auto</button>}
        <div className="pc-last" style={{ top: y(last) - 10, background: lastUp ? C.up : C.down }}>
          <b>{axisFmt(last)}</b>{countdown && <small>{countdown}</small>}
        </div>
        {hover && hover.y < mainHeight && hover.y > 0 && <div className="pc-cross" style={{ top: hover.y - 9 }}>{axisFmt(yInv(hover.y))}</div>}

        {panes.map((k) => <Pane key={k} k={k} calc={calc} from={vFrom} to={vTo} x={x} PW={PW} W={W} H={paneH} at={at} hoverX={hi_ !== null ? x(hi_) : null} bw={bw} onClose={() => onToggle(k)} />)}

        <div className="pc-xaxis" aria-label="Time scale: drag left or right to change candle width, double-tap to reset"
          onPointerDown={(e) => timePointer(e, "down")} onPointerMove={(e) => timePointer(e, "move")} onPointerUp={(e) => timePointer(e, "up")}
          onPointerCancel={() => { timeDrag.current = null; }}>
        <svg width={W} height={22} className="pc-svg pc-time" aria-hidden="true">
          {tLabels.map((t) => <text key={t.x} x={t.x} y={15} textAnchor="middle" className={t.year ? "pc-axis yr" : "pc-axis"}>{t.label}</text>)}
          {hi_ !== null && <g><rect x={x(hi_) - 44} y={1} width={88} height={18} rx={3} fill="#2A2E39" /><text x={x(hi_)} y={14} textAnchor="middle" className="pc-axis hl">{when(bars.t[hi_] ?? bars.t[n - 1], intraday, false)}</text></g>}
        </svg>
        </div>
      </div>
    </div>
  );
}

type Calc = {
  rsi: Num[]; macd: { line: Num[]; signal: Num[]; hist: Num[] }; stoch: { k: Num[]; d: Num[] };
  adx: { adx: Num[]; pdi: Num[]; mdi: Num[] }; atr: Num[]; obv: number[];
};

function Pane({ k, calc, from, to, x, PW, W, H, at, hoverX, bw, onClose }: {
  k: IndKey; calc: Calc; from: number; to: number; x: (i: number) => number; PW: number; W: number; H: number;
  at: number; hoverX: number | null; bw: number; onClose: () => void;
}) {
  const series: { vals: Num[]; color: string; name: string }[] = [];
  let bands: number[] = [], fixed: [number, number] | null = null, hist: Num[] | null = null;
  if (k === "rsi") { series.push({ vals: calc.rsi, color: "#7E57C2", name: "RSI" }); bands = [30, 70]; fixed = [0, 100]; }
  if (k === "macd") { series.push({ vals: calc.macd.line, color: "#2962FF", name: "MACD" }, { vals: calc.macd.signal, color: "#FF6D00", name: "Signal" }); hist = calc.macd.hist; }
  if (k === "stoch") { series.push({ vals: calc.stoch.k, color: "#2962FF", name: "%K" }, { vals: calc.stoch.d, color: "#FF6D00", name: "%D" }); bands = [20, 80]; fixed = [0, 100]; }
  if (k === "adx") { series.push({ vals: calc.adx.adx, color: "#FF6D00", name: "ADX" }, { vals: calc.adx.pdi, color: "#26A69A", name: "+DI" }, { vals: calc.adx.mdi, color: "#EF5350", name: "−DI" }); bands = [25]; }
  if (k === "atr") series.push({ vals: calc.atr, color: "#B2B5BE", name: "ATR" });
  if (k === "obv") series.push({ vals: calc.obv, color: "#26A69A", name: "OBV" });
  let lo = Infinity, hi = -Infinity;
  if (fixed) [lo, hi] = fixed;
  else {
    for (const s of series) for (let i = from; i <= to; i++) { const v = s.vals[i]; if (v !== null && v !== undefined) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
    if (hist) for (let i = from; i <= to; i++) { const v = hist[i]; if (v !== null) { lo = Math.min(lo, v); hi = Math.max(hi, v); } }
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    const p = (hi - lo) * 0.08 || 1; lo -= p; hi += p;
  }
  const y = (v: number) => 6 + (1 - (v - lo) / (hi - lo)) * (H - 12);
  const meta = INDICATORS.find((i) => i.key === k)!;
  const fmtV = (v: Num | undefined) => (v === null || v === undefined ? "—" : Math.abs(v) >= 1000 ? compactNum(v) : v.toFixed(2));
  let hp = "", hn = "";
  if (hist) for (let i = from; i <= to; i++) {
    const v = hist[i]; if (v === null) continue;
    const y0 = y(0), y1 = y(v);
    const r = `M${(x(i) - bw / 2).toFixed(1)} ${Math.min(y0, y1).toFixed(1)}h${bw.toFixed(1)}V${Math.max(y0, y1).toFixed(1)}h-${bw.toFixed(1)}Z`;
    if (v >= 0) hp += r; else hn += r;
  }
  return (
    <div className="pc-pane" style={{ height: H }}>
      <div className="pc-legend pane">
        <span className="pc-ov" style={{ color: meta.color }}>
          {meta.label} {series.map((s) => <b key={s.name} style={{ color: s.color }}>{fmtV(s.vals[at])}</b>)}
          <button type="button" aria-label={`Hide ${meta.label}`} onClick={onClose} onPointerDown={(e) => e.stopPropagation()}>×</button>
        </span>
      </div>
      <svg width={W} height={H} className="pc-svg" aria-hidden="true">
        <line x1={0} x2={W} y1={0.5} y2={0.5} stroke="#2A2E39" />
        {bands.length === 2 && <rect x={0} width={PW} y={y(bands[1])} height={y(bands[0]) - y(bands[1])} fill={meta.color} fillOpacity={0.07} />}
        {bands.map((b) => <line key={b} x1={0} x2={PW} y1={y(b)} y2={y(b)} stroke="#9598A1" strokeOpacity={0.35} strokeDasharray="4 4" />)}
        {hist && <><line x1={0} x2={PW} y1={y(0)} y2={y(0)} stroke="#2A2E39" /><path d={hp} fill="#26A69A" fillOpacity={0.55} /><path d={hn} fill="#EF5350" fillOpacity={0.55} /></>}
        {series.map((s) => <path key={s.name} d={linePath(s.vals, from, to, x, y)} stroke={s.color} strokeWidth={1.3} fill="none" />)}
        {hoverX !== null && <line x1={hoverX} x2={hoverX} y1={0} y2={H} stroke="#9598A1" strokeDasharray="3 3" strokeOpacity={0.6} />}
        <line x1={PW} x2={PW} y1={0} y2={H} stroke="#17191E" />
        {(fixed ? bands : niceTicks(lo, hi, 2)).map((v) => <text key={v} x={PW + 8} y={y(v) + 4} className="pc-axis">{fmtV(v)}</text>)}
      </svg>
    </div>
  );
}
