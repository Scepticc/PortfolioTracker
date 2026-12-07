import { describe, expect, it } from "vitest";
import { liqMap, perpCoin, type Candle } from "../../src/quant/liq";

const H = 3_600_000;
const flat = (n: number, p: number): Candle[] => Array.from({ length: n }, (_, i) => ({ t: i * H, h: p * 1.002, l: p * 0.998, c: p, v: 1000 }));

describe("estimated liquidation map", () => {
  it("maps symbols to Hyperliquid coins", () => {
    expect(perpCoin("BTC-USD")).toBe("BTC");
    expect(perpCoin("HYPE32196-USD")).toBe("HYPE");
    expect(perpCoin("AAPL")).toBeNull();
  });
  it("puts long liquidations below and short liquidations above", () => {
    const m = liqMap(flat(100, 100), 100, 50);
    expect(m.longBelow!.price).toBeLessThan(100);
    expect(m.shortAbove!.price).toBeGreaterThan(100);
    // 10x longs opened at 100 get liquidated around 91 (−10% + 1% maintenance).
    const near91 = m.bins.filter((b) => b.lo <= 91 && b.hi >= 90.5).reduce((a, b) => a + b.long, 0);
    expect(near91).toBeGreaterThan(0.1);
    const total = m.bins.reduce((a, b) => a + b.long + b.short, 0);
    expect(total).toBeCloseTo(1, 6);
  });
  it("drops levels that price already traded through", () => {
    // Opened at 100, then a crash to 85 wipes the 10x/25x/50x longs; only 5x (≈81) remain.
    const cs = [...flat(50, 100), { t: 50 * H, h: 100, l: 85, c: 88, v: 1 }, ...flat(10, 88).map((k, i) => ({ ...k, t: (51 + i) * H }))];
    const m = liqMap(cs, 88, 50);
    const longAbove85 = m.bins.filter((b) => b.lo > 85 && b.hi < 99).reduce((a, b) => a + b.long, 0);
    const from100 = m.bins.filter((b) => b.lo > 80 && b.hi < 82).reduce((a, b) => a + b.long, 0);
    expect(from100).toBeGreaterThan(0);
    // What's left between 85 and 99 can only come from the later positions opened at 88.
    expect(longAbove85).toBeLessThan(0.05);
  });
});
