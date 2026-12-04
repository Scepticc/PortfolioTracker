// Animated background for the lock / sign-in screens: slowly drifting colour fields and a
// live-looking price chart that scrolls as new (simulated) prices arrive. Purely decorative.
// Stops when the page is hidden and stands still with "Reduce Motion" on.
import { useEffect, useRef, useState } from "react";

const W = 1440, H = 900, TOP = 470, BOT = 820;

function makeStep(seed: number) {
  let s = seed;
  const rnd = () => { s = (s * 1664525 + 1013904223) % 4294967296; return s / 4294967296; };
  // Random walk with a slight upward drift, pulled back into a band so it never leaves the screen.
  return (v: number) => v + 14 + (64000 - v) * 0.015 + (rnd() - 0.5) * 480;
}

export function LockBackground() {
  const step = useRef(makeStep(Date.now() % 100000));
  const [pts, setPts] = useState(() => {
    const out: number[] = [];
    let v = 62000;
    for (let i = 0; i < 140; i++) { v = step.current(v); out.push(v); }
    return out;
  });
  useEffect(() => {
    const still = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    if (still) return;
    const id = setInterval(() => {
      if (document.hidden) return;
      setPts((p) => [...p.slice(1), step.current(p[p.length - 1])]);
    }, 600);
    return () => clearInterval(id);
  }, []);

  const lo = Math.min(...pts) - 300, hi = Math.max(...pts) + 300;
  const x = (i: number) => (i / (pts.length - 1)) * (W - 110);
  const y = (p: number) => TOP + (1 - (p - lo) / (hi - lo)) * (BOT - TOP);
  const line = pts.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)} ${y(p).toFixed(1)}`).join("");
  const area = `${line}L${x(pts.length - 1).toFixed(1)} ${H}L0 ${H}Z`;
  const last = pts[pts.length - 1], ly = y(last), lx = x(pts.length - 1);
  let grid = "";
  for (let k = 0; k <= 4; k++) grid += `M0 ${(TOP + (k / 4) * (BOT - TOP)).toFixed(0)}H${W}`;

  return (
    <div className="lock-bg" aria-hidden="true">
      <div className="lock-blobs">
        <i className="b1" /><i className="b2" /><i className="b3" /><i className="b4" />
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMaxYMid slice">
        <path d={grid} stroke="#fff" strokeOpacity={0.06} fill="none" />
        <path d={area} fill="#7CE3B0" fillOpacity={0.08} />
        <path d={line} fill="none" stroke="#E8FFF4" strokeOpacity={0.7} strokeWidth={2} strokeLinejoin="round" />
        <line x1={0} x2={W} y1={ly} y2={ly} stroke="#7CE3B0" strokeOpacity={0.35} strokeDasharray="3 5" />
        <circle cx={lx} cy={ly} r={12} fill="#7CE3B0" fillOpacity={0.25} className="lock-pulse" />
        <circle cx={lx} cy={ly} r={4.5} fill="#7CE3B0" />
        <rect x={lx + 18} y={ly - 12} width={80} height={24} rx={5} fill="#7CE3B0" fillOpacity={0.9} />
        <text x={lx + 58} y={ly + 5} textAnchor="middle" fontSize={13} fontWeight={600} fill="#06221A">{Math.round(last).toLocaleString("en-US")}</text>
      </svg>
      <div className="lock-tint" />
    </div>
  );
}
