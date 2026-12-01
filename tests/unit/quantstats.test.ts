import { describe, expect, it } from "vitest";
import { align } from "../../src/quant/data";
import { perfMetrics } from "../../src/quant/stats";

const DAY = 86_400_000;

describe("performance metrics", () => {
  it("steady growth has no drawdown", () => {
    const eq = Array.from({ length: 253 }, (_, i) => 1.0003 ** i);
    const t = eq.map((_, i) => i * DAY * (365.25 / 252));
    const m = perfMetrics(eq, t);
    expect(m.maxDD).toBe(0);
    expect(m.cagr).toBeGreaterThan(0.07);
  });
  it("measures the largest peak-to-trough fall", () => {
    const m = perfMetrics([1, 1.2, 0.9, 1.1], [0, DAY, 2 * DAY, 3 * DAY]);
    expect(m.maxDD).toBeCloseTo(0.9 / 1.2 - 1);
  });
});

describe("aligning histories", () => {
  it("keeps only days every asset traded", () => {
    const a = align([[0, DAY, 2 * DAY], [DAY, 2 * DAY, 3 * DAY]], [[1, 2, 3], [10, 20, 30]]);
    expect(a.px[0]).toEqual([2, 3]);
    expect(a.px[1]).toEqual([10, 20]);
  });
});
