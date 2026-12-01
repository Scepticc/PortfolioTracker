// A small multi-series SVG chart engine: lines, steps, areas, bars, fill-between bands and
// candlesticks, with a y-axis, x labels and a crosshair that can be synced across panels.
import { useLayoutEffect, useMemo, useRef, useState, type ReactNode } from "react";

export type V = number | null;
export interface MSeries {
  name: string;
  values: V[];
  color: string;
  kind?: "line" | "step" | "area" | "bars";
  width?: number;
  dash?: string;
  /** Bars/areas: colour for negative values. */
  colorNeg?: string;
  /** Bars: per-point colours (e.g. volume coloured by candle direction). */
  colors?: string[];
  fmt?: (v: number) => string;
  hideInTip?: boolean;
}
export interface Band { upper: V[]; lower: V[]; color: string; colorNeg?: string }
export interface Candles { o: number[]; h: number[]; l: number[]; c: number[] }

const UP = "#32d74b", DOWN = "#ff453a";

function niceTicks(lo: number, hi: number, count = 4) {
  const span = hi - lo || Math.abs(hi) || 1;
  const raw = span / count;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => span / s <= count + 1) ?? raw;
  const ticks: number[] = [];
  for (let v = Math.ceil(lo / step) * step; v <= hi + 1e-9; v += step) ticks.push(Math.abs(v) < step * 1e-9 ? 0 : v);
  return ticks;
}

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(600);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(160, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function MultiChart({
  t, series = [], bands = [], candles, height = 220, yFmt, xFmt, hover, onHover, zero, guides = [],
  yDomain, showX = true, title, logScale, pickMode, onPick, pickFmt, upColor = UP, downColor = DOWN,
}: {
  t: number[]; series?: MSeries[]; bands?: Band[]; candles?: Candles; height?: number;
  yFmt: (v: number) => string; xFmt: (t: number) => string;
  hover: number | null; onHover: (i: number | null) => void;
  zero?: boolean; guides?: { v: number; label?: string; color?: string }[];
  yDomain?: [number, number]; showX?: boolean; title?: ReactNode; logScale?: boolean;
  /** Click-to-pick a value on the y axis (e.g. to place a price alert). */
  pickMode?: boolean; onPick?: (v: number) => void; pickFmt?: (v: number) => string;
  /** Candle colours (default: the app's green/red). */
  upColor?: string; downColor?: string;
}) {
  const [ref, W] = useWidth();
  const [inside, setInside] = useState(false);
  const [pickY, setPickY] = useState<number | null>(null);
  const n = t.length;
  const padR = 58, padT = 8, padB = showX ? 20 : 6;
  const plotW = Math.max(10, W - padR), plotH = height - padT - padB;

  const geo = useMemo(() => {
    let lo = Infinity, hi = -Infinity;
    const take = (v: V) => { if (v !== null && Number.isFinite(v)) { lo = Math.min(lo, v); hi = Math.max(hi, v); } };
    series.forEach((s) => s.values.forEach(take));
    bands.forEach((b) => { b.upper.forEach(take); b.lower.forEach(take); });
    if (candles) { candles.h.forEach(take); candles.l.forEach(take); }
    guides.forEach((g) => take(g.v));
    if (zero || series.some((s) => s.kind === "bars")) take(0);
    if (yDomain) [lo, hi] = yDomain;
    if (!Number.isFinite(lo)) { lo = 0; hi = 1; }
    if (hi - lo < 1e-12) { hi += 1; lo -= 1; }
    if (!yDomain) { const pad = (hi - lo) * 0.06; lo -= pad; hi += pad; }
    const useLog = logScale && lo > 0;
    const f = (v: number) => (useLog ? Math.log(v) : v);
    const y = (v: number) => padT + (1 - (f(v) - f(lo)) / (f(hi) - f(lo))) * plotH;
    const x = (i: number) => (n <= 1 ? plotW / 2 : (i / (n - 1)) * plotW);
    const inv = (py: number) => {
      const f01 = 1 - (py - padT) / plotH;
      return useLog ? Math.exp(Math.log(lo) + f01 * (Math.log(hi) - Math.log(lo))) : lo + f01 * (hi - lo);
    };
    return { lo, hi, x, y, inv, ticks: niceTicks(lo, hi, Math.max(2, Math.round(plotH / 45))) };
  }, [series, bands, candles, guides, zero, yDomain, plotW, plotH, n, logScale]);

  if (n < 2) return <div ref={ref} className="mc-empty" style={{ height }}>Not enough data</div>;
  const { x, y } = geo;
  const step = plotW / Math.max(1, n - 1);
  const base = y(Math.max(geo.lo, Math.min(geo.hi, 0)));

  const linePath = (vals: V[], stepped = false) => {
    let d = "", pen = false;
    vals.forEach((v, i) => {
      if (v === null || !Number.isFinite(v)) { pen = false; return; }
      const px = x(i).toFixed(1), py = y(v).toFixed(1);
      if (!pen) d += `M${px},${py}`;
      else d += stepped ? `H${px}V${py}` : `L${px},${py}`;
      pen = true;
    });
    return d;
  };
  const bandPaths = (b: Band) => {
    let pos = "", neg = "";
    for (let i = 0; i < n - 1; i++) {
      const u0 = b.upper[i], u1 = b.upper[i + 1], l0 = b.lower[i], l1 = b.lower[i + 1];
      if ([u0, u1, l0, l1].some((v) => v === null || !Number.isFinite(v as number))) continue;
      const seg = `M${x(i)},${y(u0!)}L${x(i + 1)},${y(u1!)}L${x(i + 1)},${y(l1!)}L${x(i)},${y(l0!)}Z`;
      if (b.colorNeg && u0! + u1! < l0! + l1!) neg += seg; else pos += seg;
    }
    return { pos, neg };
  };

  const hi = hover !== null && hover < n ? hover : null;
  const move = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const i = Math.round(((clientX - r.left) / plotW) * (n - 1));
    onHover(Math.max(0, Math.min(n - 1, i)));
  };
  const xTicks = [0, Math.round((n - 1) / 3), Math.round((2 * (n - 1)) / 3), n - 1];
  const tipLeft = hi !== null && x(hi) > plotW / 2;

  return (
    <div className="mc">
      {title && <div className="mc-title">{title}</div>}
      <div
        ref={ref}
        className={`mc-plot ${pickMode ? "picking" : ""}`}
        style={{ height }}
        onMouseMove={(e) => {
          setInside(true); move(e.clientX);
          if (pickMode) setPickY(e.clientY - ref.current!.getBoundingClientRect().top);
        }}
        onMouseLeave={() => { setInside(false); onHover(null); setPickY(null); }}
        onClick={(e) => {
          if (!pickMode || !onPick) return;
          const py = e.clientY - ref.current!.getBoundingClientRect().top;
          if (py >= padT && py <= padT + plotH) onPick(geo.inv(py));
        }}
        onTouchStart={(e) => {
          setInside(true); move(e.touches[0].clientX);
          if (pickMode) setPickY(e.touches[0].clientY - ref.current!.getBoundingClientRect().top);
        }}
        onTouchMove={(e) => move(e.touches[0].clientX)}
        onTouchEnd={() => { setInside(false); onHover(null); }}
      >
        <svg width={W} height={height} aria-hidden="true">
          {geo.ticks.map((v) => (
            <g key={v}>
              <line x1="0" x2={plotW} y1={y(v)} y2={y(v)} className={v === 0 && (zero || geo.lo < 0) ? "mc-zero" : "mc-grid"} />
              <text x={plotW + 6} y={y(v) + 3.5} className="mc-axis">{yFmt(v)}</text>
            </g>
          ))}
          {guides.map((g, i) => (
            <g key={i}>
              <line x1="0" x2={plotW} y1={y(g.v)} y2={y(g.v)} stroke={g.color ?? "#8e8e93"} strokeDasharray="3 4" />
              {g.label && <text x="4" y={y(g.v) - 4} className="mc-guide" fill={g.color ?? "#a1a1a6"}>{g.label}</text>}
            </g>
          ))}
          {bands.map((b, i) => {
            const p = bandPaths(b);
            return (
              <g key={i}>
                <path d={p.pos} fill={b.color} />
                {b.colorNeg && <path d={p.neg} fill={b.colorNeg} />}
              </g>
            );
          })}
          {series.map((s) => {
            if (s.kind === "bars") {
              const bw = Math.max(1, step * 0.72);
              return (
                <g key={s.name}>
                  {s.values.map((v, i) => {
                    if (v === null || !Number.isFinite(v)) return null;
                    const yv = y(v);
                    const col = s.colors?.[i] ?? (v < 0 && s.colorNeg ? s.colorNeg : s.color);
                    return <rect key={i} x={x(i) - bw / 2} y={Math.min(yv, base)} width={bw} height={Math.max(0.5, Math.abs(base - yv))} fill={col} />;
                  })}
                </g>
              );
            }
            const d = linePath(s.values, s.kind === "step");
            if (s.kind === "area") {
              const first = s.values.findIndex((v) => v !== null);
              let last = s.values.length - 1;
              while (last > 0 && s.values[last] === null) last--;
              const floor = geo.lo >= 0 ? y(geo.lo) : base;
              return (
                <g key={s.name}>
                  <path d={`${d}L${x(last)},${floor}L${x(first)},${floor}Z`} fill={s.color} opacity="0.16" />
                  <path d={d} fill="none" stroke={s.color} strokeWidth={s.width ?? 1.6} strokeLinejoin="round" />
                </g>
              );
            }
            return <path key={s.name} d={d} fill="none" stroke={s.color} strokeWidth={s.width ?? 1.6} strokeDasharray={s.dash} strokeLinejoin="round" />;
          })}
          {candles && candles.c.map((c, i) => {
            const o = candles.o[i], up = c >= o, col = up ? upColor : downColor;
            const bw = Math.max(1, step * 0.66);
            const top = y(Math.max(o, c)), bot = y(Math.min(o, c));
            return (
              <g key={i}>
                <line x1={x(i)} x2={x(i)} y1={y(candles.h[i])} y2={y(candles.l[i])} stroke={col} strokeWidth="1" />
                <rect x={x(i) - bw / 2} y={top} width={bw} height={Math.max(1, bot - top)} fill={col} fillOpacity="0.9" />
              </g>
            );
          })}
          {hi !== null && (
            <g>
              <line x1={x(hi)} x2={x(hi)} y1={padT} y2={padT + plotH} className="mc-cross" />
              {series.filter((s) => s.kind !== "bars").map((s) => {
                const v = s.values[hi];
                return v === null || !Number.isFinite(v) ? null : <circle key={s.name} cx={x(hi)} cy={y(v)} r="3" fill={s.color} stroke="#000" strokeWidth="1.5" />;
              })}
            </g>
          )}
          {pickMode && pickY !== null && pickY >= padT && pickY <= padT + plotH && (
            <g className="mc-pick">
              <line x1="0" x2={plotW} y1={pickY} y2={pickY} />
              <rect x={plotW + 2} y={pickY - 9} width={padR - 4} height="18" rx="4" />
              <text x={plotW + 6} y={pickY + 4}>{(pickFmt ?? yFmt)(geo.inv(pickY))}</text>
            </g>
          )}
          {showX && xTicks.map((i, k) => (
            <text key={k} x={x(i)} y={height - 5} className="mc-axis" textAnchor={k === 0 ? "start" : k === 3 ? "end" : "middle"}>{xFmt(t[i])}</text>
          ))}
        </svg>
        {hi !== null && inside && (
          <div className="mc-tip" style={tipLeft ? { right: W - x(hi) + 10 } : { left: x(hi) + 10 }}>
            <div className="mc-tip-date">{xFmt(t[hi])}</div>
            {candles && (
              <div className="mc-tip-ohlc">
                <span>O {yFmt(candles.o[hi])}</span><span>H {yFmt(candles.h[hi])}</span>
                <span>L {yFmt(candles.l[hi])}</span><span>C {yFmt(candles.c[hi])}</span>
              </div>
            )}
            {series.filter((s) => !s.hideInTip).map((s) => {
              const v = s.values[hi];
              return (
                <div key={s.name} className="mc-tip-row">
                  <i style={{ background: s.color }} />{s.name}
                  <b>{v === null || !Number.isFinite(v) ? "—" : (s.fmt ?? yFmt)(v)}</b>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </div>
  );
}

/** Legend chips that can toggle series on/off and show the value at the crosshair. */
export function Legend({ items, onToggle }: {
  items: { key: string; name: string; color: string; value?: string; on?: boolean; dash?: boolean }[];
  onToggle?: (key: string) => void;
}) {
  return (
    <div className="mc-legend">
      {items.map((it) => {
        const body = (
          <>
            <i className={it.dash ? "dash" : ""} style={{ background: it.dash ? undefined : it.color, borderColor: it.color }} />
            {it.name}
            {it.value && <b>{it.value}</b>}
          </>
        );
        return onToggle ? (
          <button key={it.key} type="button" className={`chip-toggle ${it.on === false ? "off" : ""}`} aria-pressed={it.on !== false} onClick={() => onToggle(it.key)}>{body}</button>
        ) : <span key={it.key} className="chip-static">{body}</span>;
      })}
    </div>
  );
}
