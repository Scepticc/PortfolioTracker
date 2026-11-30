import { useLayoutEffect, useRef, useState } from "react";
import { ticker } from "../format";

const UP = "#32d74b", DOWN = "#ff453a";
const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const pctTxt = (v: number, d = 1) => `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`;

function useSize() {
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

/** Diverging fill: green for gains, red for losses, intensity by magnitude. */
export function heat(v: number | null, scale: number) {
  if (v === null || !Number.isFinite(v)) return "#141416";
  const a = Math.min(1, Math.abs(v) / scale);
  const [r, g, b] = v >= 0 ? [50, 215, 75] : [255, 69, 58];
  return `rgba(${r},${g},${b},${0.12 + a * 0.68})`;
}

// ---------------- Treemap (squarified) ----------------
type Rect = { x: number; y: number; w: number; h: number };
function squarify<T extends { value: number }>(items: T[], box: Rect): (T & Rect)[] {
  const total = items.reduce((s, i) => s + i.value, 0);
  if (!total) return [];
  const scale = (box.w * box.h) / total;
  const queue = items.map((i) => ({ item: i, area: i.value * scale })).sort((a, b) => b.area - a.area);
  const out: (T & Rect)[] = [];
  let { x, y, w, h } = box;
  const worst = (row: number[], side: number) => {
    const s = row.reduce((a, b) => a + b, 0);
    return Math.max(...row.map((r) => Math.max((side * side * r) / (s * s), (s * s) / (side * side * r))));
  };
  while (queue.length) {
    const side = Math.min(w, h);
    const row = [queue.shift()!];
    while (queue.length && worst([...row, queue[0]].map((r) => r.area), side) <= worst(row.map((r) => r.area), side)) row.push(queue.shift()!);
    const sum = row.reduce((a, r) => a + r.area, 0);
    const thick = sum / side;
    let off = 0;
    for (const r of row) {
      const len = r.area / thick;
      out.push(w >= h ? { ...r.item, x, y: y + off, w: thick, h: len } : { ...r.item, x: x + off, y, w: len, h: thick });
      off += len;
    }
    if (w >= h) { x += thick; w -= thick; } else { y += thick; h -= thick; }
  }
  return out;
}

export function Treemap({ items, height = 280, onPick }: {
  items: { symbol: string; name: string; value: number; changePct: number; sub: string }[];
  height?: number; onPick?: (s: string) => void;
}) {
  const [ref, W] = useSize();
  const rects = squarify(items.filter((i) => i.value > 0), { x: 0, y: 0, w: W, h: height });
  return (
    <div ref={ref} className="treemap" style={{ height }}>
      {rects.map((r) => {
        const big = r.w > 70 && r.h > 44;
        return (
          <button
            key={r.symbol} type="button" className="tm-cell" onClick={() => onPick?.(r.symbol)}
            title={`${r.name}: ${r.sub}, ${pctTxt(r.changePct / 100, 2)} today`}
            style={{ left: r.x, top: r.y, width: r.w, height: r.h, background: heat(r.changePct / 100, 0.06) }}
          >
            {r.w > 34 && r.h > 20 && <b>{ticker(r.symbol)}</b>}
            {big && <span>{r.sub}</span>}
            {big && <span>{pctTxt(r.changePct / 100, 2)}</span>}
          </button>
        );
      })}
    </div>
  );
}

// ---------------- Monthly returns heatmap ----------------
export function MonthlyHeatmap({ rows }: { rows: { y: number; m: number; v: number | null }[] }) {
  const years = [...new Set(rows.map((r) => r.y))].sort((a, b) => b - a);
  const get = (y: number, m: number) => rows.find((r) => r.y === y && r.m === m)?.v ?? null;
  const yearTotal = (y: number) => rows.filter((r) => r.y === y && r.v !== null).reduce((acc, r) => acc * (1 + r.v!), 1) - 1;
  const scale = Math.max(0.05, ...rows.map((r) => Math.abs(r.v ?? 0)));
  return (
    <div className="mheat" role="table" aria-label="Monthly returns">
      <div className="mheat-row head" role="row">
        <span role="columnheader" />
        {MONTHS.map((m) => <span key={m} role="columnheader">{m}</span>)}
        <span role="columnheader">Year</span>
      </div>
      {years.map((y) => (
        <div key={y} className="mheat-row" role="row">
          <span role="rowheader" className="mheat-year">{y}</span>
          {MONTHS.map((_, m) => {
            const v = get(y, m);
            return <span key={m} role="cell" className="mheat-cell" style={{ background: heat(v, scale) }}>{v === null ? "" : pctTxt(v)}</span>;
          })}
          <span role="cell" className="mheat-cell total" style={{ background: heat(yearTotal(y), scale * 2) }}>{pctTxt(yearTotal(y))}</span>
        </div>
      ))}
    </div>
  );
}

// ---------------- Correlation matrix ----------------
export function CorrMatrix({ symbols, matrix }: { symbols: string[]; matrix: (number | null)[][] }) {
  // Blue = move together, orange = move opposite (colour-blind friendly).
  const color = (v: number | null) => {
    if (v === null) return "#141416";
    const a = Math.min(1, Math.abs(v));
    return v >= 0 ? `rgba(10,132,255,${0.1 + a * 0.75})` : `rgba(255,159,10,${0.1 + a * 0.75})`;
  };
  const n = symbols.length;
  return (
    <div className="corr" style={{ gridTemplateColumns: `56px repeat(${n}, minmax(0, 1fr))` }} role="table" aria-label="Correlation matrix">
      <span />
      {symbols.map((s) => <span key={s} className="corr-h" role="columnheader">{ticker(s).split(".")[0]}</span>)}
      {symbols.map((s, i) => (
        <div key={s} style={{ display: "contents" }} role="row">
          <span className="corr-h row" role="rowheader">{ticker(s).split(".")[0]}</span>
          {matrix[i].map((v, j) => (
            <span key={j} role="cell" className="corr-cell" style={{ background: color(v) }} title={`${ticker(s)} × ${ticker(symbols[j])}: ${v ?? "n/a"}`}>
              {v === null ? "–" : v.toFixed(2)}
            </span>
          ))}
        </div>
      ))}
    </div>
  );
}

// ---------------- Contribution waterfall ----------------
export function Waterfall({ items, fmt, height = 240 }: { items: { label: string; v: number }[]; fmt: (v: number) => string; height?: number }) {
  const [ref, W] = useSize();
  const sorted = [...items].sort((a, b) => b.v - a.v);
  const total = sorted.reduce((s, i) => s + i.v, 0);
  const steps: { label: string; from: number; to: number; total?: boolean }[] = [];
  let acc = 0;
  for (const it of sorted) { steps.push({ label: it.label, from: acc, to: acc + it.v }); acc += it.v; }
  steps.push({ label: "Total", from: 0, to: total, total: true });
  const vals = steps.flatMap((s) => [s.from, s.to, 0]);
  let lo = Math.min(...vals), hi = Math.max(...vals);
  const pad = (hi - lo) * 0.12 || 1; lo -= pad; hi += pad;
  const padT = 18, padB = 22;
  const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
  const slot = W / steps.length, bw = Math.min(46, slot * 0.62);
  return (
    <div ref={ref} className="waterfall">
      <svg width={W} height={height} role="img" aria-label="Contribution to profit by asset">
        <line x1="0" x2={W} y1={y(0)} y2={y(0)} className="mc-zero" />
        {steps.map((s, i) => {
          const cx = slot * i + slot / 2;
          const top = y(Math.max(s.from, s.to)), bot = y(Math.min(s.from, s.to));
          const col = s.total ? "#f5f5f7" : s.to >= s.from ? UP : DOWN;
          const delta = s.to - s.from;
          return (
            <g key={s.label}>
              {i > 0 && !s.total && <line x1={cx - slot + bw / 2} x2={cx - bw / 2} y1={y(s.from)} y2={y(s.from)} stroke="#48484d" strokeDasharray="2 3" />}
              <rect x={cx - bw / 2} y={top} width={bw} height={Math.max(1, bot - top)} rx="3" fill={col} fillOpacity={s.total ? 0.9 : 0.85} />
              <text x={cx} y={delta >= 0 || s.total ? top - 5 : bot + 12} textAnchor="middle" className="wf-val">{fmt(s.total ? s.to : delta)}</text>
              <text x={cx} y={height - 5} textAnchor="middle" className="mc-axis">{s.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---------------- Risk vs return scatter ----------------
export function RiskScatter({ points, height = 260 }: {
  points: { label: string; vol: number; ret: number; weight: number; highlight?: boolean }[]; height?: number;
}) {
  const [ref, W] = useSize();
  const pts = points.filter((p) => Number.isFinite(p.vol) && Number.isFinite(p.ret));
  if (!pts.length) return <div ref={ref} className="mc-empty" style={{ height }}>Not enough data</div>;
  const padL = 46, padR = 14, padT = 14, padB = 30;
  const maxV = Math.max(0.05, ...pts.map((p) => p.vol)) * 1.15;
  let lo = Math.min(0, ...pts.map((p) => p.ret)), hi = Math.max(0, ...pts.map((p) => p.ret));
  const pad = (hi - lo) * 0.15 || 0.05; lo -= pad; hi += pad;
  const x = (v: number) => padL + (v / maxV) * (W - padL - padR);
  const y = (v: number) => padT + (1 - (v - lo) / (hi - lo)) * (height - padT - padB);
  const xt = [0, maxV / 3, (2 * maxV) / 3, maxV];
  const yt = [lo, (lo + hi) / 2, hi];
  return (
    <div ref={ref} className="scatter">
      <svg width={W} height={height} role="img" aria-label="Risk versus return per asset">
        {xt.map((v) => <g key={`x${v}`}><line x1={x(v)} x2={x(v)} y1={padT} y2={height - padB} className="mc-grid" /><text x={x(v)} y={height - 12} textAnchor="middle" className="mc-axis">{(v * 100).toFixed(0)}%</text></g>)}
        {yt.map((v) => <text key={`y${v}`} x={padL - 6} y={y(v) + 3} textAnchor="end" className="mc-axis">{pctTxt(v, 0)}</text>)}
        <line x1={padL} x2={W - padR} y1={y(0)} y2={y(0)} className="mc-zero" />
        <text x={W - padR} y={height - 1} textAnchor="end" className="mc-axis">volatility (annualised) →</text>
        {[...pts].sort((a, b) => b.weight - a.weight).map((p) => {
          const r = p.highlight ? 9 : 5 + Math.sqrt(p.weight) * 26;
          return (
            <g key={p.label}>
              <title>{`${p.label}: return ${pctTxt(p.ret)}, volatility ${(p.vol * 100).toFixed(1)}%`}</title>
              <circle cx={x(p.vol)} cy={y(p.ret)} r={r}
                fill={p.highlight ? "none" : p.ret >= 0 ? "rgba(50,215,75,.28)" : "rgba(255,69,58,.28)"}
                stroke={p.highlight ? "#f5f5f7" : p.ret >= 0 ? UP : DOWN} strokeWidth={p.highlight ? 2.5 : 1.2} />
              <text x={x(p.vol)} y={y(p.ret) - r - 4} textAnchor="middle" className={p.highlight ? "sc-label hl" : "sc-label"}>{p.label}</text>
            </g>
          );
        })}
      </svg>
    </div>
  );
}

// ---------------- Daily P/L calendar ----------------
export function PnlCalendar({ days, fmt }: { days: { t: number; v: number }[]; fmt: (v: number) => string }) {
  const [sel, setSel] = useState<{ t: number; v: number } | null>(null);
  const scrollRef = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (scrollRef.current) scrollRef.current.scrollLeft = scrollRef.current.scrollWidth;
  }, [days.length]);
  if (!days.length) return <div className="mc-empty" style={{ height: 80 }}>Not enough data</div>;
  const DAY = 86_400_000;
  const byDay = new Map(days.map((d) => [Math.floor(d.t / DAY), d]));
  const first = Math.floor(days[0].t / DAY), last = Math.floor(days[days.length - 1].t / DAY);
  // Start on the Monday on/before the first day.
  const dow = (d: number) => (new Date(d * DAY).getUTCDay() + 6) % 7;
  const start = first - dow(first);
  const weeks: number[][] = [];
  for (let d = start; d <= last; d += 7) weeks.push(Array.from({ length: 7 }, (_, i) => d + i));
  const abs = days.map((d) => Math.abs(d.v)).sort((a, b) => a - b);
  const scale = abs[Math.floor(abs.length * 0.9)] || 1;
  const color = (v: number) => {
    const a = Math.min(1, Math.abs(v) / scale);
    return v === 0 ? "#1c1c1f" : v > 0 ? `rgba(50,215,75,${0.18 + a * 0.75})` : `rgba(255,69,58,${0.18 + a * 0.75})`;
  };
  const up = days.filter((d) => d.v > 0).length, down = days.filter((d) => d.v < 0).length;
  const best = days.reduce((a, b) => (b.v > a.v ? b : a)), worst = days.reduce((a, b) => (b.v < a.v ? b : a));
  const dfmt = (t: number) => new Date(t).toLocaleDateString("en-US", { weekday: "short", month: "short", day: "numeric", year: "numeric" });
  return (
    <div className="cal">
      <div className="cal-scroll" ref={scrollRef}>
        <div className="cal-grid">
          <div className="cal-days" aria-hidden="true"><span>Mon</span><span /><span>Wed</span><span /><span>Fri</span><span /><span>Sun</span></div>
          {weeks.map((w, wi) => {
            const m = new Date(w[0] * DAY);
            const showMonth = wi === 0 || m.getUTCDate() <= 7;
            return (
              <div key={wi} className="cal-week">
                <span className="cal-month">{showMonth ? MONTHS[m.getUTCMonth()] : ""}</span>
                {w.map((d) => {
                  const rec = byDay.get(d);
                  if (!rec || d < first || d > last) return <span key={d} className="cal-cell empty" />;
                  return (
                    <button key={d} type="button" className={`cal-cell ${sel?.t === rec.t ? "sel" : ""}`} style={{ background: color(rec.v) }}
                      aria-label={`${dfmt(rec.t)}: ${fmt(rec.v)}`} title={`${dfmt(rec.t)}: ${fmt(rec.v)}`} onClick={() => setSel(rec)} />
                  );
                })}
              </div>
            );
          })}
        </div>
      </div>
      <div className="cal-foot">
        {sel ? <span><b>{dfmt(sel.t)}</b> <span className={sel.v >= 0 ? "up" : "down"}>{fmt(sel.v)}</span></span>
          : <span className="muted">Tap a day for details</span>}
        <span className="muted">{up} up · {down} down · best {fmt(best.v)} · worst {fmt(worst.v)}</span>
      </div>
    </div>
  );
}

// ---------------- Sankey: money in → assets → where it is now ----------------
export function Sankey({ assets, fmt, height = 340 }: {
  assets: { label: string; invested: number; value: number; sold: number }[]; fmt: (v: number) => string; height?: number;
}) {
  const [ref, W] = useSize();
  const rows = assets.filter((a) => a.invested > 0.005 || a.value > 0.005).map((a) => {
    const pnl = a.value + a.sold - a.invested;
    return { ...a, gain: Math.max(0, pnl), loss: Math.max(0, -pnl) };
  }).sort((a, b) => b.invested + b.gain - (a.invested + a.gain));
  if (!rows.length) return <div ref={ref} className="mc-empty" style={{ height: 120 }}>No transactions yet</div>;

  const sum = (f: (r: typeof rows[number]) => number) => rows.reduce((s, r) => s + f(r), 0);
  const left = [
    { key: "in", label: "Money in", v: sum((r) => r.invested), color: "#8e8e93" },
    { key: "gain", label: "Gains", v: sum((r) => r.gain), color: "#32d74b" },
  ].filter((n) => n.v > 0.005);
  const right = [
    { key: "value", label: "Value now", v: sum((r) => r.value), color: "#f5f5f7" },
    { key: "sold", label: "Cashed out", v: sum((r) => r.sold), color: "#0a84ff" },
    { key: "loss", label: "Losses", v: sum((r) => r.loss), color: "#ff453a" },
  ].filter((n) => n.v > 0.005);
  const total = left.reduce((s, n) => s + n.v, 0) || 1;
  const nodeW = 12, padT = 6, labelW = Math.min(150, W * 0.26);
  const gap = 8;
  const maxNodes = Math.max(left.length, rows.length, right.length);
  const k = (height - padT * 2 - gap * (maxNodes - 1) - 28 * 2) / total;
  const xL = labelW, xR = W - labelW - nodeW, xM = (xL + xR) / 2;
  // `slot` reserves room for a two-line label next to small end nodes so labels never overlap.
  const place = <T extends { v: number }>(nodes: T[], slot = 0) => {
    const used = nodes.reduce((s, n) => s + Math.max(slot, n.v * k), 0) + gap * (nodes.length - 1);
    let y = padT + Math.max(0, (height - padT * 2 - used) / 2);
    return nodes.map((n) => {
      const h = Math.max(1, n.v * k);
      const r = { ...n, y: y + Math.max(0, (slot - h) / 2), h };
      y += Math.max(slot, h) + gap;
      return r;
    });
  };
  const L = place(left, 28), M = place(rows.map((r) => ({ ...r, v: r.invested + r.gain }))), R = place(right, 28);
  const outOff = new Map<string, number>(), inOff = new Map<string, number>();
  const take = (m: Map<string, number>, key: string, h: number) => { const o = m.get(key) ?? 0; m.set(key, o + h); return o; };
  const band = (x0: number, y0: number, x1: number, y1: number, h: number) => {
    const c = (x0 + x1) / 2;
    return `M${x0},${y0}C${c},${y0} ${c},${y1} ${x1},${y1}L${x1},${y1 + h}C${c},${y1 + h} ${c},${y0 + h} ${x0},${y0 + h}Z`;
  };
  const links: { d: string; color: string; title: string }[] = [];
  M.forEach((m, i) => {
    const r = rows[i];
    for (const [key, v] of [["in", r.invested], ["gain", r.gain]] as const) {
      const src = L.find((n) => n.key === key);
      if (!src || v <= 0.005) continue;
      const h = v * k;
      links.push({ d: band(xL + nodeW, src.y + take(outOff, key, h), xM, m.y + take(inOff, `m${i}`, h), h), color: src.color, title: `${src.label} → ${r.label}: ${fmt(v)}` });
    }
    for (const [key, v] of [["value", r.value], ["sold", r.sold], ["loss", r.loss]] as const) {
      const dst = R.find((n) => n.key === key);
      if (!dst || v <= 0.005) continue;
      const h = v * k;
      links.push({ d: band(xM + nodeW, m.y + take(outOff, `m${i}`, h), xR, dst.y + take(inOff, key, h), h), color: dst.color, title: `${r.label} → ${dst.label}: ${fmt(v)}` });
    }
  });
  return (
    <div ref={ref} className="sankey">
      <svg width={W} height={height} role="img" aria-label="Where your money went">
        {links.map((l, i) => <path key={i} d={l.d} fill={l.color} fillOpacity="0.22"><title>{l.title}</title></path>)}
        {L.map((n) => (
          <g key={n.key}>
            <rect x={xL} y={n.y} width={nodeW} height={n.h} rx="2" fill={n.color} />
            <text x={xL - 8} y={n.y + n.h / 2 - 2} textAnchor="end" className="sk-label">{n.label}</text>
            <text x={xL - 8} y={n.y + n.h / 2 + 11} textAnchor="end" className="sk-val">{fmt(n.v)}</text>
          </g>
        ))}
        {M.map((n, i) => (
          <g key={i}>
            <rect x={xM} y={n.y} width={nodeW} height={n.h} rx="2" fill="#d1d1d6" />
            {n.h > 12 && <text x={xM + nodeW + 5} y={n.y + n.h / 2 + 3.5} className="sk-label">{rows[i].label}</text>}
          </g>
        ))}
        {R.map((n) => (
          <g key={n.key}>
            <rect x={xR} y={n.y} width={nodeW} height={n.h} rx="2" fill={n.color} />
            <text x={xR + nodeW + 8} y={n.y + n.h / 2 - 2} className="sk-label">{n.label}</text>
            <text x={xR + nodeW + 8} y={n.y + n.h / 2 + 11} className="sk-val">{fmt(n.v)}</text>
          </g>
        ))}
      </svg>
    </div>
  );
}
