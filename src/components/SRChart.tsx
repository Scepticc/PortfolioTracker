// Candle chart with support/resistance zones and price tags on the right edge
// (the "chart first" analysis view). Plain SVG plus absolutely positioned HTML tags.
import { useLayoutEffect, useMemo, useRef, useState } from "react";

export interface SRZone { lo: number; hi: number; kind: "support" | "resistance" }
export interface SRTag { price: number; label: string; kind: "support" | "resistance" | "now" }

const UP = "#30d158", DOWN = "#ff453a";

function useWidth() {
  const ref = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(360);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(200, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export function SRChart({ t, o, h, l, c, ma, zones, tags, stop, height, fmt, axisFmt }: {
  t: number[]; o: number[]; h: number[]; l: number[]; c: number[]; ma?: (number | null)[];
  zones: SRZone[]; tags: SRTag[]; stop: number | null; height: number;
  fmt: (v: number) => string; axisFmt: (v: number) => string;
}) {
  const [ref, W] = useWidth();
  const [hover, setHover] = useState<number | null>(null);
  const n = c.length;
  const tagW = 92, padT = 14, padB = 26;
  const plotW = Math.max(60, W - tagW);

  const geo = useMemo(() => {
    let lo = Math.min(...l), hi = Math.max(...h);
    // Keep the levels that matter in view, but not ones miles away.
    const span = hi - lo;
    for (const v of [...tags.map((x) => x.price), ...(stop !== null ? [stop] : [])]) {
      if (v >= lo - span * 0.35 && v <= hi + span * 0.35) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    const pad = (hi - lo) * 0.04; lo -= pad; hi += pad;
    const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
    return { lo, hi, y };
  }, [l, h, tags, stop, height]);

  const { y } = geo;
  const step = plotW / Math.max(1, n);
  const bw = Math.max(1, Math.min(9, step * 0.64));
  let up = "", down = "", wicks = "", maPath = "";
  for (let i = 0; i < n; i++) {
    const x = i * step + (step - bw) / 2;
    wicks += `M${(x + bw / 2).toFixed(1)} ${y(h[i]).toFixed(1)}V${y(l[i]).toFixed(1)}`;
    const yt = y(Math.max(o[i], c[i])), yb = Math.max(y(Math.min(o[i], c[i])), yt + 0.8);
    const r = `M${x.toFixed(1)} ${yt.toFixed(1)}h${bw.toFixed(1)}V${yb.toFixed(1)}h-${bw.toFixed(1)}Z`;
    if (c[i] >= o[i]) up += r; else down += r;
    const m = ma?.[i];
    if (m !== null && m !== undefined) maPath += `${maPath ? "L" : "M"}${(x + bw / 2).toFixed(1)} ${y(m).toFixed(1)}`;
  }
  const inView = (v: number) => v >= geo.lo && v <= geo.hi;

  // Tags: sorted top to bottom and nudged apart so they never overlap.
  const placed = tags.filter((x) => inView(x.price)).map((x) => ({ ...x, top: y(x.price) - 10 })).sort((a, b) => a.top - b.top);
  for (let i = 1; i < placed.length; i++) if (placed[i].top < placed[i - 1].top + 21) placed[i].top = placed[i - 1].top + 21;
  const overflow = placed.length ? placed[placed.length - 1].top + 20 - (height - padB + 4) : 0;
  if (overflow > 0) for (let i = placed.length - 1; i >= 0; i--) { placed[i].top -= overflow; if (i && placed[i - 1].top > placed[i].top - 21) placed[i - 1].top = placed[i].top - 21; }

  const months: { x: number; label: string }[] = [];
  let lastM = -1;
  t.forEach((ts, i) => {
    const d = new Date(ts), mo = d.getUTCMonth();
    if (mo !== lastM && i > 2) months.push({ x: i * step, label: d.toLocaleDateString("en-GB", { month: "short" }) });
    lastM = mo;
  });
  const every = Math.ceil(months.length / Math.max(2, Math.floor(plotW / 54)));

  const hi = hover !== null && hover < n ? hover : null;
  const move = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const i = Math.floor((clientX - r.left) / step);
    setHover(i >= 0 && i < n ? i : null);
  };

  return (
    <div ref={ref} className="sr-chart" style={{ height }}
      onPointerMove={(e) => move(e.clientX)} onPointerDown={(e) => move(e.clientX)} onPointerLeave={() => setHover(null)}>
      <svg width={W} height={height} role="img" aria-label="Daily candles with support and resistance zones">
        {zones.filter((z) => z.hi >= geo.lo && z.lo <= geo.hi).map((z, i) => (
          <rect key={i} x={0} width={W} y={y(Math.min(z.hi, geo.hi))} height={Math.max(2, y(Math.max(z.lo, geo.lo)) - y(Math.min(z.hi, geo.hi)))}
            fill={z.kind === "resistance" ? DOWN : UP} fillOpacity={0.13} />
        ))}
        <path d={wicks} stroke="#636366" strokeWidth={1} fill="none" />
        <path d={up} fill={UP} />
        <path d={down} fill={DOWN} />
        {maPath && <path d={maPath} stroke="#ff9f0a" strokeWidth={1.4} fill="none" />}
        {stop !== null && inView(stop) && <line x1={0} x2={W} y1={y(stop)} y2={y(stop)} stroke={DOWN} strokeDasharray="4 4" />}
        <line x1={0} x2={W} y1={y(c[n - 1])} y2={y(c[n - 1])} stroke="#f5f5f7" strokeOpacity={0.5} strokeDasharray="2 3" />
        {hi !== null && <line x1={hi * step + step / 2} x2={hi * step + step / 2} y1={padT} y2={height - padB} stroke="#f5f5f7" strokeOpacity={0.35} />}
        {months.filter((_, i) => i % every === 0).map((m) => <text key={m.x} x={m.x} y={height - 8} className="sr-axis">{m.label}</text>)}
      </svg>
      {placed.map((x) => <span key={x.label} className={`sr-tag ${x.kind}`} style={{ top: x.top }}>{x.label}</span>)}
      {stop !== null && inView(stop) && <span className="sr-stop" style={{ top: y(stop) + 3 }}>STOP {axisFmt(stop)}</span>}
      {hi !== null && (
        <div className="sr-tip">
          <span>{new Date(t[hi]).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" })}</span>
          <b>{fmt(c[hi])}</b>
          <small>O {axisFmt(o[hi])} · H {axisFmt(h[hi])} · L {axisFmt(l[hi])}</small>
        </div>
      )}
    </div>
  );
}
