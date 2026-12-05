import { describe, expect, it } from "vitest";
import { adx, deepAnalyze, normCdf, pivots, roundLevels, testZone, toBars, touchProb, volumeProfile } from "../../src/quant/deep";
import { atr } from "../../src/indicators";

const DAY = 86_400_000;
/** A range market: bounces between ~100 (support) and ~120 (resistance), ending in an upswing. */
function rangeSeries(n = 520) {
  const t: number[] = [], o: number[] = [], h: number[] = [], l: number[] = [], c: number[] = [], v: number[] = [];
  let seed = 3;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  for (let i = 0; i < n; i++) {
    const phase = (i % 60) / 60; // 60-day cycle
    const base = 110 + 9.5 * Math.cos(phase * 2 * Math.PI + Math.PI) * -1;
    const close = base + (rnd() - 0.5) * 1.2;
    const open = i ? c[i - 1] : close;
    t.push(Date.UTC(2024, 0, 1) + i * DAY); o.push(open); c.push(close);
    h.push(Math.max(open, close) + rnd() * 0.8); l.push(Math.min(open, close) - rnd() * 0.8);
    v.push(1e6 * (0.5 + rnd()));
  }
  return { t, o, h, l, c, v };
}

describe("deep analysis helpers", () => {
  it("normal CDF and touch probability behave", () => {
    expect(normCdf(0)).toBeCloseTo(0.5, 3);
    expect(normCdf(1.96)).toBeCloseTo(0.975, 2);
    expect(touchProb(100, 95, 0.02, 20)).toBeGreaterThan(touchProb(100, 85, 0.02, 20));
    expect(touchProb(100, 100, 0.02, 20)).toBeCloseTo(1, 5);
  });
  it("finds fractal pivots", () => {
    const s = toBars({ t: [0, 1, 2, 3, 4, 5, 6], c: [1, 2, 3, 5, 3, 2, 1] });
    expect(pivots(s, 2)).toEqual([{ i: 3, price: 5, kind: "high" }]);
  });
  it("round numbers sit on 'nice' prices", () => {
    const r = roundLevels(187, 140, 260).map((x) => x.price);
    expect(r).toContain(150); expect(r).toContain(200); expect(r).toContain(250);
    expect(roundLevels(0.52, 0.4, 0.7).map((x) => x.price)).toContain(0.5);
  });
  it("ADX is high in a steady trend and low in a range", () => {
    const n = 200, t = Array.from({ length: n }, (_, i) => i);
    const up = toBars({ t, c: t.map((i) => 100 + i), h: t.map((i) => 101 + i), l: t.map((i) => 99.5 + i) });
    expect(adx(up).adx[n - 1]!).toBeGreaterThan(40);
    const flat = toBars({ t, c: t.map((i) => 100 + Math.sin(i)), h: t.map((i) => 101 + Math.sin(i)), l: t.map((i) => 99 + Math.sin(i)) });
    expect(adx(flat).adx[n - 1]!).toBeLessThan(25);
  });
  it("volume profile puts the POC where most trading happened", () => {
    const n = 100, t = Array.from({ length: n }, (_, i) => i);
    const c = t.map((i) => (i < 80 ? 50 : 70));
    const vp = volumeProfile(toBars({ t, c, h: c.map((x) => x + 0.5), l: c.map((x) => x - 0.5), v: t.map(() => 1000) }), 0)!;
    expect(Math.abs(vp.poc - 50)).toBeLessThan(1.5);
  });
});

describe("support/resistance map and plan", () => {
  const s = rangeSeries();
  const r = deepAnalyze(s, null, null)!;
  it("detects the range floor and ceiling", () => {
    expect(r).not.toBeNull();
    const sup = r.zones.filter((z) => z.kind !== "resistance");
    const res = r.zones.filter((z) => z.kind === "resistance");
    expect(sup.some((z) => z.lo <= 101.5 && z.hi >= 99.5)).toBe(true);
    expect(res.some((z) => z.lo <= 120.5 && z.hi >= 118.5) || r.price > 118).toBe(true);
  });
  it("the floor has a strong, tested hold record", () => {
    const floor = r.zones.filter((z) => z.kind !== "resistance" && z.lo <= 101.5 && z.hi >= 99.5).sort((a, b) => b.strength - a.strength)[0];
    expect(floor.reaction.tests).toBeGreaterThanOrEqual(4);
    expect(floor.reaction.holdRate!).toBeGreaterThan(0.7);
    expect(floor.strength).toBeGreaterThanOrEqual(50);
  });
  it("orders sit above the zone middle, stop below the zone and below 100", () => {
    const p = r.plan;
    expect(p.tiers.length).toBeGreaterThan(0);
    for (const t of p.tiers) expect(t.limit).toBeGreaterThanOrEqual(t.zone.mid - 1e-9);
    expect(p.stop!).toBeLessThan(Math.min(...p.tiers.map((t) => t.zone.lo)));
    if (p.tiers.some((t) => t.zone.lo < 101)) expect(p.stop!).toBeLessThan(100);
    expect(p.tiers.reduce((a, t) => a + t.weight, 0)).toBeCloseTo(1, 6);
    for (const tg of p.targets) expect(tg.price).toBeGreaterThan(r.price);
  });
  it("produces the full report", () => {
    expect(r.checklist.length).toBeGreaterThan(8);
    // Most important checks first, and the weighted score stays within ±100.
    const w = r.checklist.map((c) => c.weight);
    expect(w).toEqual([...w].sort((a, b) => b - a));
    expect(r.checklist.filter((c) => c.weight === 3).length).toBe(4);
    expect(Math.abs(r.verdict.score)).toBeLessThanOrEqual(100);
    expect(r.volatility.move20[0]).toBeLessThan(0);
    expect(r.volatility.move20[1]).toBeGreaterThan(0);
    expect(r.analog === null || r.analog.n > 0).toBe(true);
    expect(["up", "flat", "down"]).toContain(r.verdict.tone);
  });
  it("testZone counts holds at a level price keeps respecting", () => {
    const b = toBars(s);
    const re = testZone(b, atr(b.h, b.l, b.c, 14), { lo: 99.5, hi: 101.5, mid: 100.5 }, "support");
    expect(re.holds).toBeGreaterThan(re.breaks);
  });
});
