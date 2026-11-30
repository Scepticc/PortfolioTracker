import { describe, expect, it } from "vitest";
import { STRATEGIES, simulate, sweep, type Bars } from "../../src/quant/backtest";
import { align } from "../../src/quant/data";
import { capWeights, minVol, model, portStats, randomPortfolios, riskContributions, riskParity } from "../../src/quant/optimize";
import { beta, valueAtRisk, worstWindow } from "../../src/quant/risk";
import { perfMetrics } from "../../src/quant/stats";

const DAY = 86_400_000;
const bars = (c: number[]): Bars => ({ t: c.map((_, i) => Date.UTC(2024, 0, 1) + i * DAY), c });

describe("backtest simulation", () => {
  it("buy & hold follows the price, minus one entry fee", () => {
    const b = bars([100, 110, 121]);
    const r = simulate(b, [1, 1, 1], { feeBps: 10 });
    expect(r.equity.at(-1)).toBeCloseTo(1.21 * 0.999);
    expect(r.bh.at(-1)).toBeCloseTo(1.21);
  });

  it("has no look-ahead: a signal on day k only earns from day k+1", () => {
    const b = bars([100, 100, 200]);
    // Signal turns on at the close of day 2 (index 2): the jump into day 2 must not be captured.
    const r = simulate(b, [0, 0, 1], { feeBps: 0 });
    expect(r.equity.at(-1)).toBeCloseTo(1);
    const early = simulate(b, [0, 1, 1], { feeBps: 0 });
    expect(early.equity.at(-1)).toBeCloseTo(2);
  });

  it("charges fees on entry and exit and records the trade", () => {
    const b = bars([100, 100, 110, 110]);
    const r = simulate(b, [1, 1, 0, 0], { feeBps: 100 });
    expect(r.trades).toHaveLength(1);
    expect(r.equity.at(-1)).toBeCloseTo(0.99 * 1.1 * 0.99);
    expect(r.trades[0].ret).toBeCloseTo(1.1 * 0.99 * 0.99 - 1);
  });

  it("exits on the stop-loss and stays out until the signal resets", () => {
    const b = bars([100, 100, 85, 90, 95]);
    const r = simulate(b, [1, 1, 1, 1, 1], { feeBps: 0, stopPct: 10 });
    expect(r.trades[0].stopped).toBe(true);
    expect(r.trades[0].exitPx).toBe(85);
    expect(r.equity.at(-1)).toBeCloseTo(0.85);
  });

  it("every strategy produces a valid position series", () => {
    const c = Array.from({ length: 400 }, (_, i) => 100 + 20 * Math.sin(i / 25) + i * 0.1);
    for (const s of STRATEGIES) {
      const params = Object.fromEntries(s.params.map((p) => [p.key, p.value]));
      const pos = s.positions(bars(c), params);
      expect(pos).toHaveLength(400);
      expect(pos.every((x) => x === 0 || x === 1)).toBe(true);
    }
  });

  it("sweeps parameters in-sample and tests the winner out-of-sample", () => {
    const c = Array.from({ length: 500 }, (_, i) => 100 + 15 * Math.sin(i / 30) + i * 0.05);
    const s = STRATEGIES.find((x) => x.id === "sma")!;
    const sw = sweep(bars(c), s, { fast: 20, slow: 100 }, { feeBps: 10 })!;
    expect(sw.grid.length).toBe(sw.ys.length);
    expect(sw.best).not.toBeNull();
    expect(sw.split).toBe(350);
    expect(sw.oos!.result.equity).toHaveLength(150);
  });
});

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

describe("portfolio optimisation", () => {
  const rets = [
    Array.from({ length: 300 }, (_, i) => 0.001 + 0.02 * Math.sin(i * 1.7)),
    Array.from({ length: 300 }, (_, i) => 0.0005 + 0.005 * Math.cos(i * 2.3)),
  ];
  const m = model(rets, 252, 0.02);

  it("caps weights and keeps them summing to 1", () => {
    const w = capWeights([0.9, 0.05, 0.05], 0.5);
    expect(w.reduce((a, b) => a + b, 0)).toBeCloseTo(1);
    expect(Math.max(...w)).toBeLessThanOrEqual(0.5 + 1e-9);
  });

  it("minimum volatility leans on the calmer asset", () => {
    const w = minVol(m, randomPortfolios(m, 500, 1), 1);
    expect(w[1]).toBeGreaterThan(w[0]);
    expect(portStats(w, m).vol).toBeLessThanOrEqual(portStats([0.5, 0.5], m).vol + 1e-9);
  });

  it("risk parity equalises risk contributions", () => {
    const rc = riskContributions(riskParity(m), m.cov);
    expect(rc[0]).toBeCloseTo(rc[1], 2);
  });
});

describe("risk", () => {
  it("historical VaR and expected shortfall", () => {
    const r = Array.from({ length: 100 }, (_, i) => (i - 50) / 1000); // -5% … +4.9%
    const v = valueAtRisk(r, 0.95);
    expect(v.hist).toBeCloseTo(0.04505, 3);
    expect(v.es).toBeGreaterThan(v.hist);
  });
  it("beta of a series against itself is 1", () => {
    const r = [0.01, -0.02, 0.015, 0.003, -0.01];
    expect(beta(r, r)).toBeCloseTo(1);
  });
  it("finds the worst multi-day window", () => {
    const w = worstWindow([0.01, -0.05, -0.05, 0.02], [1, 2, 3, 4], 2);
    expect(w.ret).toBeCloseTo(0.95 * 0.95 - 1);
    expect(w.at).toBe(3);
  });
});

describe("aligning histories", () => {
  it("keeps only days every asset traded", () => {
    const a = align([[0, DAY, 2 * DAY], [DAY, 2 * DAY, 3 * DAY]], [[1, 2, 3], [10, 20, 30]]);
    expect(a.px[0]).toEqual([2, 3]);
    expect(a.px[1]).toEqual([10, 20]);
  });
});
