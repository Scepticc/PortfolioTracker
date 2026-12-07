import { describe, expect, it } from "vitest";
import { eventRisk, fomcEvents, macroKind, parseMacroFeed, reactions, sessionOf, type MarketEvent } from "../../src/quant/events";
import { deepAnalyze } from "../../src/quant/deep";

const DAY = 86_400_000;
const NOW = Date.parse("2026-12-07T12:00:00Z");
const earn = (at: number, over: Partial<MarketEvent> = {}): MarketEvent => ({ id: "earn:AAPL", kind: "earnings", symbol: "AAPL", at, title: "AAPL earnings", detail: "", impact: 2, session: "post", estimate: false, ...over });

describe("macro feed", () => {
  it("keeps the big US releases and maps them to plain names", () => {
    const evs = parseMacroFeed([
      { title: "CPI m/m", country: "USD", date: "2026-12-10T08:30:00-05:00", impact: "High" },
      { title: "Core CPI m/m", country: "USD", date: "2026-12-10T08:30:00-05:00", impact: "High" },
      { title: "Federal Funds Rate", country: "USD", date: "2026-12-09T14:00:00-05:00", impact: "High" },
      { title: "German ZEW", country: "EUR", date: "2026-12-08T05:00:00-05:00", impact: "High" },
      { title: "Crude Oil Inventories", country: "USD", date: "2026-12-09T10:30:00-05:00", impact: "Low" },
    ]);
    expect(evs.map((e) => e.kind).sort()).toEqual(["cpi", "fomc"]); // core + headline CPI collapse to one row
    expect(evs.find((e) => e.kind === "cpi")!.at).toBe(Date.parse("2026-12-10T13:30:00Z"));
  });
  it("ignores headlines it doesn't know", () => {
    expect(macroKind("Natural Gas Storage")).toBeNull();
    expect(macroKind("Non-Farm Employment Change")!.kind).toBe("jobs");
  });
  it("has this year's Fed decisions", () => {
    const f = fomcEvents();
    expect(f).toHaveLength(8);
    expect(f.some((e) => e.id === "fomc:2026-12-09")).toBe(true);
  });
});

describe("earnings timing", () => {
  it("reads before the open / after the close in New York time", () => {
    expect(sessionOf(Date.parse("2026-01-29T21:30:00Z"))).toBe("post"); // 16:30 EST
    expect(sessionOf(Date.parse("2026-07-29T11:00:00Z"))).toBe("pre");  // 07:00 EDT
    expect(sessionOf(Date.parse("2026-07-29T04:00:00Z"))).toBeNull();   // midnight: a bare date
  });

  it("finds the reaction to each past report", () => {
    const t: number[] = [], c: number[] = [];
    let p = 100;
    for (let i = 0; i < 300; i++) { t.push(NOW - (300 - i) * DAY); p *= 1 + (i % 2 ? 0.004 : -0.004); if (i === 200) p *= 1.09; c.push(p); }
    const q = t[200] - 40 * DAY;
    const rx = reactions(t, c, [{ q, epsActual: 1.2, epsEstimate: 1, surprise: 0.2 }]);
    expect(rx).toHaveLength(1);
    expect(rx[0].at).toBe(t[200]);
    expect(rx[0].move).toBeGreaterThan(0.08);
  });
});

describe("event risk", () => {
  it("flags earnings within a week", () => {
    const r = eventRisk([earn(NOW + 2 * DAY)], "AAPL", { now: NOW, hasEarnings: true, avgMove: 0.05 });
    expect(r.level).toBe("high");
    expect(r.text).toMatch(/in 2 days.*after the close.*±5\.0%.*gap past the stop/);
  });
  it("is clear with a long runway, watch in between", () => {
    expect(eventRisk([earn(NOW + 40 * DAY)], "AAPL", { now: NOW, hasEarnings: true }).level).toBe("clear");
    expect(eventRisk([earn(NOW + 12 * DAY)], "AAPL", { now: NOW, hasEarnings: true }).level).toBe("watch");
    expect(eventRisk([], "AAPL", { now: NOW, hasEarnings: true }).level).toBe("unknown");
  });
  it("lists the big macro releases of the next three days", () => {
    const fed: MarketEvent = { ...earn(NOW + DAY), id: "fomc:x", kind: "fomc", symbol: null, impact: 3 };
    const r = eventRisk([fed], "BTC-USD", { now: NOW });
    expect(r.macro).toHaveLength(1);
    expect(r.level).toBe("unknown");
  });

  it("enters the checklist and the verdict", () => {
    const n = 400, t: number[] = [], o: number[] = [], h: number[] = [], l: number[] = [], c: number[] = [], v: number[] = [];
    let p = 100;
    for (let i = 0; i < n; i++) { const prev = p; p *= 1 + 0.002 + 0.015 * Math.sin(i / 6); t.push(NOW - (n - i) * DAY); o.push(prev); c.push(p); h.push(Math.max(prev, p) * 1.01); l.push(Math.min(prev, p) * 0.99); v.push(1e6); }
    const s = { t, o, h, l, c, v };
    const risk = eventRisk([earn(NOW + DAY)], "AAPL", { now: NOW, hasEarnings: true });
    const a = deepAnalyze(s, null, null, "S&P 500")!, b = deepAnalyze(s, null, null, "S&P 500", { events: risk })!;
    const chk = b.checklist.find((x) => /Earnings/.test(x.text));
    expect(chk?.ok).toBe(false);
    expect(a.checklist.some((x) => /Earnings/.test(x.text))).toBe(false);
    expect(b.verdict.score).toBeLessThan(a.verdict.score);
  });
});
