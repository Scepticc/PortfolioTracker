import { describe, expect, it } from "vitest";
import { cashDelta, position, sequenceOk, type Tx } from "../../worker/portfolio";

let id = 0;
const tx = (p: Partial<Tx>): Tx => ({
  id: ++id, symbol: "AAPL", type: "buy", quantity: 1, price: 100, fee: 0, currency: "USD",
  rate_usd: 1, rate_eur: 0.9, date: id * 1000, note: null, broker: null, cash_applied: 0, ...p,
});

describe("position (average cost, USD + EUR)", () => {
  it("averages the cost of several buys, fees included", () => {
    const p = position([tx({ quantity: 10, price: 100, fee: 5 }), tx({ quantity: 10, price: 200 })]);
    expect(p.qty).toBe(20);
    expect(p.cost.usd).toBeCloseTo(3005);
    expect(p.cost.eur).toBeCloseTo(3005 * 0.9);
    expect(p.invested.usd).toBeCloseTo(3005);
  });

  it("books realized P/L on a sale against the average cost", () => {
    const p = position([
      tx({ quantity: 10, price: 100 }),
      tx({ quantity: 10, price: 200 }),          // avg cost 150
      tx({ type: "sell", quantity: 5, price: 300, fee: 10 }),
    ]);
    expect(p.qty).toBe(15);
    expect(p.realized.usd).toBeCloseTo(5 * 300 - 10 - 5 * 150); // 740
    expect(p.cost.usd).toBeCloseTo(15 * 150);
  });

  it("uses each transaction's own exchange rate for EUR", () => {
    const p = position([tx({ quantity: 1, price: 100, rate_eur: 0.8 }), tx({ quantity: 1, price: 100, rate_eur: 1.0 })]);
    expect(p.cost.eur).toBeCloseTo(180);
  });

  it("treats transfers as moving units, not as trades", () => {
    const p = position([tx({ type: "transfer_in", quantity: 2, price: 50, fee: 99 }), tx({ type: "transfer_out", quantity: 1, price: 0 })]);
    expect(p.qty).toBe(1);
    expect(p.invested.usd).toBe(0);           // transfers are not new money
    expect(p.realized.usd).toBe(0);           // and not a sale
    expect(p.cost.usd).toBeCloseTo(50);       // fee ignored on transfers, half the cost left
  });

  it("resets cost to zero when everything is sold", () => {
    const p = position([tx({ quantity: 3 }), tx({ type: "sell", quantity: 3, price: 120 })]);
    expect(p.qty).toBe(0);
    expect(p.cost.usd).toBe(0);
    expect(p.realized.usd).toBeCloseTo(60);
  });

  it("is independent of the order transactions are passed in", () => {
    const a = tx({ quantity: 10, price: 100, date: 1 });
    const b = tx({ type: "sell", quantity: 4, price: 150, date: 2 });
    expect(position([b, a])).toEqual(position([a, b]));
  });
});

describe("sequenceOk (never sell more than you held at that time)", () => {
  it("accepts a valid history", () => {
    expect(sequenceOk([tx({ quantity: 5, date: 1 }), tx({ type: "sell", quantity: 5, date: 2 })])).toBe(true);
  });
  it("rejects selling before buying", () => {
    expect(sequenceOk([tx({ type: "sell", quantity: 1, date: 1 }), tx({ quantity: 5, date: 2 })])).toBe(false);
  });
  it("rejects an edit that shrinks a buy below a later sale", () => {
    expect(sequenceOk([tx({ quantity: 2, date: 1 }), tx({ type: "sell", quantity: 4, date: 2 })])).toBe(false);
  });
});

describe("cashDelta (what a trade does to the broker's cash)", () => {
  it("buys spend price × quantity plus fee", () => expect(cashDelta({ type: "buy", quantity: 2, price: 100, fee: 1 })).toBe(-201));
  it("sells receive price × quantity minus fee", () => expect(cashDelta({ type: "sell", quantity: 2, price: 100, fee: 1 })).toBe(199));
  it("transfers don't touch cash", () => expect(cashDelta({ type: "transfer_in", quantity: 2, price: 100, fee: 1 })).toBe(0));
});
