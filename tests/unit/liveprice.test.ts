import { describe, expect, it } from "vitest";
import { withLivePrice } from "../../src/screens/quant/Analysis";

const DAY = 86_400_000;
const t0 = Date.UTC(2026, 11, 1);
const s = { t: [t0 - 2 * DAY, t0 - DAY, t0], o: [50, 52, 54], h: [53, 55, 56], l: [49, 51, 53], c: [52, 54, 55], v: [1, 1, 1], currency: "USD" };

describe("live price on top of cached history", () => {
  it("updates today's bar with the live price", () => {
    const r = withLivePrice(s, 58, t0 + 5 * 3_600_000, DAY);
    expect(r.c.length).toBe(3);
    expect(r.c[2]).toBe(58);
    expect(r.h![2]).toBe(58);
    expect(r.l![2]).toBe(53);
  });
  it("adds a new bar when the history ends yesterday", () => {
    const r = withLivePrice(s, 58, t0 + DAY + 3_600_000, DAY);
    expect(r.c.length).toBe(4);
    expect(r.c[3]).toBe(58);
    expect(r.o![3]).toBe(55);
  });
  it("ignores missing or stale quotes", () => {
    expect(withLivePrice(s, null, t0, DAY)).toBe(s);
    expect(withLivePrice(s, Number.NaN, t0, DAY)).toBe(s);
    expect(withLivePrice(s, 58, t0 - 5 * DAY, DAY)).toBe(s);
  });
});
