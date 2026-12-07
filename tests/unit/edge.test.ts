import { describe, expect, it } from "vitest";
import { edge, mtf, regime, smc, trigger } from "../../src/quant/edge";
import type { Bars, DeepReport } from "../../src/quant/deep";

const H = 3_600_000;
function bars(rows: [number, number, number, number][], step = H): Bars {
  return { t: rows.map((_, i) => i * step), o: rows.map((r) => r[0]), h: rows.map((r) => r[1]), l: rows.map((r) => r[2]), c: rows.map((r) => r[3]), v: rows.map(() => 1) };
}
/** A gentle trend with small candles; `f` gives the close. */
const path = (n: number, f: (i: number) => number): [number, number, number, number][] =>
  Array.from({ length: n }, (_, i) => { const c = f(i), o = i ? f(i - 1) : c; return [o, Math.max(o, c) + 0.2, Math.min(o, c) - 0.2, c]; });

/** Minimal report: one buy tier with a zone at 95–97, daily ATR 2. */
const report = (zlo = 95, zhi = 97, tone = "up") => ({ atr: 2, price: 100, verdict: { tone }, plan: { tiers: [{ zone: { lo: zlo, hi: zhi }, limit: 96.5, now: false }], stop: 92, targets: [] } } as unknown as DeepReport);

describe("smart-money structure", () => {
  it("finds an unfilled bullish fair value gap and a break of structure", () => {
    const rows = path(40, (i) => 100 + Math.sin(i / 3) * 2);
    // Impulse up: candle 41's low is above candle 39's high.
    rows.push([100, 101, 99.5, 100.8], [100.8, 106, 100.7, 105.8], [105.8, 108, 103.5, 107.5]);
    for (let i = 0; i < 6; i++) rows.push([107.5, 108.5, 106.8, 108]);
    const s = smc(bars(rows));
    // The impulse leaves a gap between candle 40's high (101) and candle 42's low (103.5).
    const g = s.gaps.find((x) => x.dir === "bull" && Math.abs(x.lo - 101) < 1e-9);
    expect(g).toBeTruthy();
    expect(g!.hi).toBeCloseTo(103.5, 5);
    expect(s.breaks.some((x) => x.dir === "up")).toBe(true);
    expect(s.bias).toBe("up");
  });
  it("drops gaps once price fills them", () => {
    const rows = path(30, () => 100);
    rows.push([100, 100.2, 99.8, 100], [100, 104, 100.5, 103.8], [103.8, 106, 103, 105.5]);
    rows.push([105.5, 105.6, 99, 99.5]); // back through the whole gap
    expect(smc(bars(rows)).gaps.filter((x) => x.dir === "bull" && x.lo >= 100)).toHaveLength(0);
  });
});

describe("market regime and timeframes", () => {
  it("reads risk-on and risk-off", () => {
    expect(regime({ c: Array.from({ length: 260 }, (_, i) => 100 + i) }, "S&P 500")!.state).toBe("risk-on");
    expect(regime({ c: Array.from({ length: 260 }, (_, i) => 400 - i) }, "S&P 500")!.state).toBe("risk-off");
    expect(regime({ c: [1, 2, 3] }, "x")).toBeNull();
  });
  it("scores agreement across timeframes", () => {
    const up = bars(path(120, (i) => 100 + i * 0.5)), down = bars(path(120, (i) => 200 - i * 0.5));
    expect(mtf([["1W", up], ["1D", up], ["4H", up]])!.score).toBe(3);
    const m = mtf([["1W", up], ["1D", down], ["4H", null]])!;
    expect(m.rows).toHaveLength(2);
    expect(m.text).toMatch(/Mixed/);
  });
});

describe("hourly entry trigger", () => {
  it("waits while price is above the zone", () => {
    expect(trigger(bars(path(60, () => 110)), report()).state).toBe("idle");
  });
  it("arms at the zone and triggers on a sweep and reclaim", () => {
    const rows = path(50, (i) => 104 - i * 0.15);            // drift down into the zone (~96.6)
    rows.push([96.6, 96.8, 94.2, 95.4]);                       // wick under 95: stops taken
    rows.push([95.4, 96.9, 95.3, 96.7], [96.7, 97.6, 96.5, 97.4]); // reclaim
    const t = trigger(bars(rows), report());
    expect(t.state).toBe("triggered");
    expect(t.reasons.join(" ")).toMatch(/Swept below/);
    expect(t.stop!).toBeLessThan(94.2);
    const armed = trigger(bars(path(60, (i) => 104 - i * 0.12)), report());
    expect(armed.state).toBe("armed");
    // Same turn while the daily picture says avoid: only a bounce, never a full trigger.
    const bounce = trigger(bars(rows), report(95, 97, "down"));
    expect(bounce.state).toBe("armed");
    expect(bounce.label).toBe("Bounce only");
  });
  it("ignores a tiny poke under the zone", () => {
    const rows = path(50, (i) => 104 - i * 0.15);
    rows.push([96.6, 96.8, 94.98, 95.4], [95.4, 96.9, 95.3, 96.7]);
    expect(trigger(bars(rows), report()).reasons.join(" ")).not.toMatch(/Swept/);
  });
  it("reports a broken zone", () => {
    expect(trigger(bars(path(60, (i) => 100 - i * 0.2)), report()).state).toBe("failed");
  });
});

describe("expected value", () => {
  it("combines hit rate and reward/risk", () => {
    expect(edge(0.5, 10, 2).r).toBeCloseTo(0.5, 6);
    expect(edge(0.25, 10, 2).r).toBeCloseTo(-0.25, 6);
    expect(edge(null, 0, 2).r).toBeNull();
  });
});
