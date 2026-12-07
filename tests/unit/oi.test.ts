import { describe, expect, it } from "vitest";
import { readOi } from "../../worker/perp";

const H = 3_600_000, now = 100 * 24 * H;
const series = (oi: (h: number) => number, px: (h: number) => number) =>
  Array.from({ length: 24 * 8 }, (_, k) => { const h = 24 * 8 - 1 - k; return { at: now - h * H, oi: oi(h), price: px(h) }; });

describe("open interest reading", () => {
  it("needs a few snapshots", () => { expect(readOi([], now)).toBeNull(); });
  it("spots shorts piling in while price falls", () => {
    const r = readOi(series((h) => 1000 - h * 2, (h) => 100 + h * 0.05), now)!;
    expect(r.ch24!).toBeGreaterThan(0.03);
    expect(r.px24!).toBeLessThan(0);
    expect(r.reading).toMatch(/new shorts/);
  });
  it("spots a short squeeze (price up, open interest down)", () => {
    expect(readOi(series((h) => 600 + h * 3, (h) => 100 - h * 0.05), now)!.reading).toMatch(/short squeeze/);
  });
});
