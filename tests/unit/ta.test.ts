import { describe, expect, it } from "vitest";
import { fibLevels, ichimoku, resample, supertrend, vwap } from "../../src/quant/ta";
import { toBars } from "../../src/quant/deep";

const DAY = 86_400_000;
const series = (n: number, f: (i: number) => number) => {
  const t = Array.from({ length: n }, (_, i) => Date.UTC(2025, 0, 1) + i * DAY);
  const c = t.map((_, i) => f(i));
  return toBars({ t, c, o: c.map((v, i) => (i ? c[i - 1] : v)), h: c.map((v) => v + 1), l: c.map((v) => v - 1), v: c.map(() => 10) });
};

describe("chart indicators", () => {
  it("resamples daily bars into 3-day candles", () => {
    const b = series(9, (i) => 100 + i);
    const r = resample(b, 3);
    expect(r.c.length).toBeGreaterThanOrEqual(3);
    expect(r.c.length).toBeLessThanOrEqual(4);
    expect(r.v.reduce((a, x) => a + x, 0)).toBe(90);
    expect(Math.max(...r.h)).toBe(Math.max(...b.h));
    expect(r.c[r.c.length - 1]).toBe(108);
  });
  it("shifts the Ichimoku cloud 26 bars into the future", () => {
    const b = series(120, (i) => 100 + i);
    const k = ichimoku(b);
    expect(k.spanA.length).toBe(120 + 26);
    expect(k.spanA[25]).toBeNull();
    expect(k.spanA[119 + 26]).not.toBeNull();
  });
  it("supertrend sits below price in a steady uptrend", () => {
    const b = series(80, (i) => 100 + i * 2);
    const s = supertrend(b);
    expect(s.up[79]).toBe(true);
    expect(s.line[79]!).toBeLessThan(b.c[79]);
  });
  it("anchored VWAP starts at the anchor", () => {
    const b = series(20, () => 50);
    const v = vwap(b, 5);
    expect(v[4]).toBeNull();
    expect(v[10]).toBeCloseTo(50, 6);
  });
  it("Fibonacci retracements run from the swing high down in an uptrend", () => {
    const b = series(50, (i) => 100 + i);
    const f = fibLevels(b, 0, 49);
    expect(f[0].price).toBeCloseTo(150, 6);
    expect(f[f.length - 1].price).toBeCloseTo(99, 6);
  });
});
