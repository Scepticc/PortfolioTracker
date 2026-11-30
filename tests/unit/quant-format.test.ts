import { describe, expect, it } from "vitest";
import { signalOf } from "../../worker/quant";
import { compact, money, pct } from "../../src/format";

describe("quant signal thresholds", () => {
  it.each([
    [100, "strong_buy"], [40, "strong_buy"], [39, "buy"], [15, "buy"], [14, "hold"],
    [0, "hold"], [-14, "hold"], [-15, "weak"], [-39, "weak"], [-40, "avoid"], [-100, "avoid"],
  ])("score %i → %s", (score, signal) => expect(signalOf(score)).toBe(signal));
});

describe("number formatting", () => {
  it("shows direction with arrows, not colour alone", () => {
    expect(pct(2.345)).toBe("▲ 2.35%");
    expect(pct(-0.5)).toBe("▼ 0.50%");
  });
  it("formats money with sign and currency", () => {
    expect(money(1234.5, "USD", { decimals: 2 })).toBe("$1,234.50");
    expect(money(-10, "EUR", { decimals: 0, sign: true })).toBe("−€10");
    expect(money(5, "EUR", { hidden: true })).toBe("••••••");
  });
  it("compacts large numbers", () => {
    expect(compact(1_500_000, "USD")).toBe("$1.5M");
    expect(compact(950)).toBe("950.00");
  });
});
