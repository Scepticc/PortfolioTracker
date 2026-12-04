// Animated background for the lock / sign-in screens: slowly drifting colour fields and a
// price chart that flows continuously to the left while its head glides to the next price.
// Drawn straight into the SVG each frame (no React re-renders). Purely decorative: the prices
// are simulated. Pauses when the page is hidden and stands still with "Reduce Motion" on.
import { useEffect, useRef } from "react";

const W = 1440, H = 900;
const TOP = 300, BOT = 600;          // the chart band, centred vertically
const LO = 60500, HI = 67500;        // fixed scale, so the line never jumps
const N = 160;                       // points across the screen
const STEP_MS = 700;                 // time for the head to reach the next price
const HEAD_X = W - 120;              // where the newest point sits

function makeWalk(seed: number) {
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  // Gentle upward drift, pulled back towards the middle of the band, clamped inside it.
  return (v: number) => Math.min(HI - 400, Math.max(LO + 400, v + 12 + (64000 - v) * 0.03 + (rnd() - 0.5) * 950));
}
const y = (p: number) => TOP + (1 - (p - LO) / (HI - LO)) * (BOT - TOP);

export function LockBackground() {
  const line = useRef<SVGPathElement>(null), area = useRef<SVGPathElement>(null);
  const dash = useRef<SVGLineElement>(null), halo = useRef<SVGCircleElement>(null), dot = useRef<SVGCircleElement>(null);
  const tag = useRef<SVGRectElement>(null), label = useRef<SVGTextElement>(null);

  useEffect(() => {
    const walk = makeWalk(Date.now() % 100000);
    const pts: number[] = [];
    let v = 63500;
    for (let i = 0; i < N + 1; i++) { v = walk(v); pts.push(v); }
    const step = HEAD_X / (N - 1);
    let last = performance.now(), raf = 0;

    const draw = (phase: number) => {
      // pts[0..N-1] are settled points; pts[N] is the price the head is moving towards.
      const head = pts[N - 1] + (pts[N] - pts[N - 1]) * phase;
      let d = "";
      for (let i = 0; i < N; i++) {
        const xi = (i - phase) * step;
        d += `${i ? "L" : "M"}${xi.toFixed(1)} ${y(pts[i]).toFixed(1)}`;
      }
      d += `L${HEAD_X} ${y(head).toFixed(1)}`;
      const hy = y(head);
      line.current?.setAttribute("d", d);
      area.current?.setAttribute("d", `${d}L${HEAD_X} ${H}L${(-phase * step).toFixed(1)} ${H}Z`);
      dash.current?.setAttribute("y1", hy.toFixed(1)); dash.current?.setAttribute("y2", hy.toFixed(1));
      halo.current?.setAttribute("cy", hy.toFixed(1)); dot.current?.setAttribute("cy", hy.toFixed(1));
      tag.current?.setAttribute("y", (hy - 12).toFixed(1));
      if (label.current) { label.current.setAttribute("y", (hy + 5).toFixed(1)); label.current.textContent = Math.round(head).toLocaleString("en-US"); }
    };

    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (still) { draw(0); return; }
    const frame = (now: number) => {
      if (!document.hidden) {
        let phase = (now - last) / STEP_MS;
        while (phase >= 1) { pts.shift(); pts.push(walk(pts[pts.length - 1])); last += STEP_MS; phase -= 1; }
        draw(phase);
      } else last = now;
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, []);

  let grid = "";
  for (let k = 0; k <= 4; k++) grid += `M0 ${(TOP + (k / 4) * (BOT - TOP)).toFixed(0)}H${W}`;
  return (
    <div className="lock-bg" aria-hidden="true">
      <div className="lock-blobs">
        <i className="b1" /><i className="b2" /><i className="b3" /><i className="b4" />
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMaxYMid slice">
        <defs>
          <linearGradient id="lockFade" x1="0" x2="0" y1="0" y2="1">
            <stop offset="0" stopColor="#7CE3B0" stopOpacity="0.14" />
            <stop offset="1" stopColor="#7CE3B0" stopOpacity="0" />
          </linearGradient>
        </defs>
        <path d={grid} stroke="#fff" strokeOpacity={0.06} fill="none" />
        <path ref={area} fill="url(#lockFade)" />
        <path ref={line} fill="none" stroke="#E8FFF4" strokeOpacity={0.5} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
        <line ref={dash} x1={0} x2={W} stroke="#7CE3B0" strokeOpacity={0.35} strokeDasharray="3 5" />
        <circle ref={halo} cx={HEAD_X} r={12} fill="#7CE3B0" fillOpacity={0.25} className="lock-pulse" />
        <circle ref={dot} cx={HEAD_X} r={4.5} fill="#7CE3B0" />
        <rect ref={tag} x={HEAD_X + 18} width={84} height={24} rx={5} fill="#7CE3B0" fillOpacity={0.9} />
        <text ref={label} x={HEAD_X + 60} textAnchor="middle" fontSize={13} fontWeight={600} fill="#06221A" />
      </svg>
      <div className="lock-tint" />
    </div>
  );
}
