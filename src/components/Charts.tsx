import { useLayoutEffect, useMemo, useRef, useState } from "react";

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(300);
  useLayoutEffect(() => {
    if (!ref.current) return;
    const ro = new ResizeObserver(([e]) => setW(Math.max(100, e.contentRect.width)));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

export interface Pt { t: number; v: number }

/** Equity chart from the design: dim volume-style bars under a bright line, with hover crosshair. */
export function EquityChart({ points, height = 180, format, labelFormat, hidden }: {
  points: Pt[]; height?: number; format: (v: number) => string; labelFormat: (t: number) => string; hidden?: boolean;
}) {
  const [ref, W] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const H = height, padT = 26, padB = 22;

  const geo = useMemo(() => {
    if (points.length < 2) return null;
    const vs = points.map((p) => p.v);
    let lo = Math.min(...vs), hi = Math.max(...vs);
    if (hi - lo < 1e-9) { hi += 1; lo -= 1; }
    const span = hi - lo;
    lo -= span * 0.25; hi += span * 0.08;
    const x = (i: number) => (i / (points.length - 1)) * (W - 2) + 1;
    const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (H - padT - padB);
    const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`).join("");
    return { x, y, line };
  }, [points, W, H]);

  if (!geo) return <div ref={ref} className="chart-empty" style={{ height: H }}>Not enough data yet</div>;
  const n = points.length;
  const barW = Math.max(1, W / n - 1.2);
  const hi = hover ?? n - 1;
  const hp = points[hi];
  const ticks = [0, Math.floor(n / 3), Math.floor((2 * n) / 3)];

  const onMove = (clientX: number) => {
    const r = ref.current!.getBoundingClientRect();
    const i = Math.round(((clientX - r.left) / r.width) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };

  return (
    <div
      ref={ref}
      className="equity-chart"
      style={{ height: H }}
      onMouseMove={(e) => onMove(e.clientX)}
      onMouseLeave={() => setHover(null)}
      onTouchMove={(e) => onMove(e.touches[0].clientX)}
      onTouchEnd={() => setHover(null)}
    >
      <svg width={W} height={H} viewBox={`0 0 ${W} ${H}`}>
        <defs>
          <linearGradient id="barfill" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#fff" stopOpacity="0.22" />
            <stop offset="1" stopColor="#fff" stopOpacity="0.03" />
          </linearGradient>
          <pattern id="dots" width="3" height="3" patternUnits="userSpaceOnUse">
            <rect width="1.2" height="1.2" fill="#fff" fillOpacity="0.16" />
          </pattern>
        </defs>
        {[0.33, 0.66].map((f) => (
          <line key={f} x1="0" x2={W} y1={padT + f * (H - padT - padB)} y2={padT + f * (H - padT - padB)} className="grid" />
        ))}
        {points.map((p, i) => {
          const y = geo.y(p.v);
          return <rect key={i} x={geo.x(i) - barW / 2} y={y} width={barW} height={H - padB - y} fill={i <= hi ? "url(#barfill)" : "url(#dots)"} />;
        })}
        <path d={geo.line} className="line" />
        {hover !== null && <line x1={geo.x(hi)} x2={geo.x(hi)} y1={padT - 6} y2={H - padB} className="crosshair" />}
        <circle cx={geo.x(hi)} cy={geo.y(hp.v)} r="3.5" className="dot" />
        {ticks.map((i) => (
          <text key={i} x={geo.x(i)} y={H - 5} className="axis" textAnchor={i === 0 ? "start" : "middle"}>{labelFormat(points[i].t)}</text>
        ))}
        <text x={W - 1} y={H - 5} className="axis" textAnchor="end">{hover === null ? "Now" : labelFormat(hp.t)}</text>
      </svg>
      <div
        className="chart-tip"
        style={{ left: Math.min(W - 90, Math.max(0, geo.x(hi) - 45)), top: Math.max(0, geo.y(hp.v) - 46) }}
      >
        <span>{labelFormat(hp.t)}</span>
        <b>{hidden ? "••••" : format(hp.v)}</b>
      </div>
    </div>
  );
}

export function Sparkline({ data, width = 64, height = 24, tone }: { data: number[]; width?: number; height?: number; tone?: "up" | "down" | "flat" }) {
  if (data.length < 2) return <svg width={width} height={height} />;
  const lo = Math.min(...data), hi = Math.max(...data);
  const r = hi - lo || 1;
  const d = data.map((v, i) => `${i ? "L" : "M"}${((i / (data.length - 1)) * width).toFixed(1)},${(2 + (1 - (v - lo) / r) * (height - 4)).toFixed(1)}`).join("");
  const t = tone ?? (data[data.length - 1] >= data[0] ? "up" : "down");
  return (
    <svg width={width} height={height} className={`spark spark-${t}`} aria-hidden="true">
      <path d={d} />
    </svg>
  );
}

/** Segmented allocation bar ("||||||") from the design. */
export function AllocationBar({ parts, ticks = 64 }: { parts: { key: string; weight: number }[]; ticks?: number }) {
  const total = parts.reduce((s, p) => s + p.weight, 0) || 1;
  const shades = ["#f2f2f2", "#b8b8bc", "#86868b", "#5e5e63", "#3f3f43", "#2c2c2f"];
  const cells: string[] = [];
  let acc = 0;
  parts.forEach((p, i) => {
    acc += p.weight / total;
    while (cells.length < Math.round(acc * ticks)) cells.push(shades[Math.min(i, shades.length - 1)]);
  });
  while (cells.length < ticks) cells.push(shades[shades.length - 1]);
  return (
    <div className="alloc-bar" aria-hidden="true">
      {cells.map((c, i) => <span key={i} style={{ background: c }} />)}
    </div>
  );
}
export const ALLOC_SHADES = ["#f2f2f2", "#b8b8bc", "#86868b", "#5e5e63", "#3f3f43", "#2c2c2f"];
