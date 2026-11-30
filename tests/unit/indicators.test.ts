import { describe, expect, it } from "vitest";
import { atr, bollinger, ema, macd, rsi, sma } from "../../src/indicators";

const ramp = (n: number, start = 100, step = 1) => Array.from({ length: n }, (_, i) => start + i * step);

describe("moving averages", () => {
  it("SMA is null until enough data, then the plain average", () => {
    const s = sma([1, 2, 3, 4, 5], 3);
    expect(s.slice(0, 2)).toEqual([null, null]);
    expect(s.slice(2)).toEqual([2, 3, 4]);
  });
  it("EMA starts at the SMA and follows a constant series exactly", () => {
    const e = ema([5, 5, 5, 5, 5, 5], 3);
    expect(e[1]).toBeNull();
    expect(e.slice(2)).toEqual([5, 5, 5, 5]);
  });
});

describe("RSI (Wilder)", () => {
  it("is 100 when prices only rise", () => expect(rsi(ramp(30), 14).at(-1)).toBe(100));
  it("is 0 when prices only fall", () => expect(rsi(ramp(30, 200, -1), 14).at(-1)).toBeCloseTo(0));
  it("stays between 0 and 100 on a noisy series", () => {
    const xs = Array.from({ length: 200 }, (_, i) => 100 + Math.sin(i / 3) * 5 + (i % 7));
    for (const v of rsi(xs, 14)) if (v !== null) expect(v).toBeGreaterThanOrEqual(0), expect(v).toBeLessThanOrEqual(100);
  });
});

describe("Bollinger bands", () => {
  it("collapse onto the price for a constant series", () => {
    const b = bollinger(Array(25).fill(50), 20, 2);
    expect(b.upper.at(-1)).toBe(50);
    expect(b.lower.at(-1)).toBe(50);
  });
  it("are symmetric around the 20-day average", () => {
    const xs = Array.from({ length: 40 }, (_, i) => 100 + (i % 5));
    const b = bollinger(xs, 20, 2);
    expect(b.upper.at(-1)! - b.mid.at(-1)!).toBeCloseTo(b.mid.at(-1)! - b.lower.at(-1)!);
  });
});

describe("MACD", () => {
  it("is positive in a steady uptrend", () => {
    const m = macd(ramp(80));
    expect(m.line.at(-1)!).toBeGreaterThan(0);
    expect(m.signal.at(-1)).not.toBeNull();
  });
});

describe("ATR", () => {
  it("equals the bar range when every bar has the same range", () => {
    const c = Array(30).fill(100);
    const a = atr(c.map((x) => x + 2), c.map((x) => x - 2), c, 14);
    expect(a.at(-1)).toBeCloseTo(4);
  });
});
