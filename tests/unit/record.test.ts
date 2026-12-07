import { describe, expect, it } from "vitest";
import { trackRecord } from "../../src/quant/record";

const DAY = 86_400_000;
/** Bounces between ~100 and ~120 on a 60-day cycle: buying near support should work out. */
function rangeSeries(n: number) {
  const t: number[] = [], o: number[] = [], h: number[] = [], l: number[] = [], c: number[] = [], v: number[] = [];
  let seed = 3;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  for (let i = 0; i < n; i++) {
    const close = 110 - 9.5 * Math.cos(((i % 60) / 60) * 2 * Math.PI) + (rnd() - 0.5) * 1.2;
    const open = i ? c[i - 1] : close;
    t.push(Date.UTC(2023, 0, 1) + i * DAY); o.push(open); c.push(close);
    h.push(Math.max(open, close) + rnd() * 0.8); l.push(Math.min(open, close) - rnd() * 0.8); v.push(1e6 * (0.5 + rnd()));
  }
  return { t, o, h, l, c, v };
}

describe("signal track record", () => {
  it("needs a year of warm-up", async () => {
    expect(await trackRecord(rangeSeries(200), null, null, "S&P 500")).toBeNull();
  });
  it("replays signals without looking ahead", async () => {
    const s = rangeSeries(560);
    const t0 = performance.now();
    const r = (await trackRecord(s, null, null, "S&P 500", { step: 4 }))!;
    expect(performance.now() - t0).toBeLessThan(5000);
    expect(r.all.n).toBeGreaterThan(40);
    expect(r.buy.n + r.avoid.n).toBe(r.events.filter((e) => e.fwd !== null).length);
    expect(r.events.length).toBeGreaterThan(0);
    // Newest first, and every event happened inside the replay window.
    for (let i = 1; i < r.events.length; i++) expect(r.events[i - 1].t).toBeGreaterThan(r.events[i].t);
    // Changing prices after a point must not change signals before it.
    const cut = s.t[400];
    const s2 = { ...s, c: s.c.map((x, i) => (i > 420 ? x * 1.5 : x)), h: s.h.map((x, i) => (i > 420 ? x * 1.5 : x)), l: s.l.map((x, i) => (i > 420 ? x * 1.5 : x)), o: s.o.map((x, i) => (i > 420 ? x * 1.5 : x)) };
    const r2 = (await trackRecord(s2, null, null, "S&P 500", { step: 4 }))!;
    const before = (x: typeof r) => x.events.filter((e) => e.t <= cut).map((e) => `${e.t}:${e.label}`).join();
    expect(before(r2)).toBe(before(r));
  });
});
