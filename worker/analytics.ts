// Portfolio analytics: value vs invested, time-weighted return (TWR) vs benchmarks, drawdown,
// monthly returns, per-asset contribution / risk / return, correlation matrix and risk stats.
// Everything is computed in both USD and EUR so the client can switch instantly.
import { Hono } from "hono";
import type { AppEnv, Env } from "./env";
import { fxSymbol, getHistory, type Range, type Series } from "./prices";
import { loadAll, position, type Tx } from "./portfolio";

const DAY = 86_400_000;
const YEAR = 365.25 * DAY;
const RANGES: Range[] = ["1M", "3M", "1Y", "ALL"];
export const BENCHMARKS = [
  { symbol: "^GSPC", name: "S&P 500" },
  { symbol: "URTH", name: "MSCI World" },
  { symbol: "BTC-USD", name: "Bitcoin" },
];

type Pair = { usd: number; eur: number };

/** Last value at or before t (binary search); first value if t precedes the series. */
function lookup(s: Series, t: number): number {
  let lo = 0, hi = s.t.length - 1, ans = 0;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (s.t[mid] <= t) { ans = mid; lo = mid + 1; } else hi = mid - 1;
  }
  return s.c[ans];
}

const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
function std(xs: number[]) {
  if (xs.length < 2) return 0;
  const m = mean(xs);
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}
function corr(a: number[], b: number[]) {
  if (a.length < 3) return null;
  const ma = mean(a), mb = mean(b);
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < a.length; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : null;
}
const round = (x: number, d = 6) => (Number.isFinite(x) ? Math.round(x * 10 ** d) / 10 ** d : null);

export async function buildAnalytics(env: Env, range: Range) {
  const { assets, bySym } = await loadAll(env);
  const symbols = [...bySym.keys()];
  if (!symbols.length) return { empty: true as const };
  const curOf = (s: string) => assets.get(s)!.currency;
  const currencies = [...new Set([...symbols.map(curOf), "EUR"])].filter((c) => c !== "USD");

  const [series, fxList, benchList] = await Promise.all([
    Promise.all(symbols.map((s) => getHistory(env, s, range).catch(() => null))),
    Promise.all(currencies.map((c) => getHistory(env, fxSymbol(c), range).catch(() => null))),
    Promise.all(BENCHMARKS.map((b) => getHistory(env, b.symbol, range).catch(() => null))),
  ]);
  const fx = new Map(currencies.map((c, i) => [c, fxList[i]]));
  const usdPer = (cur: string, t: number) => {
    if (cur === "USD") return 1;
    const s = fx.get(cur);
    return s ? lookup(s, t) : NaN;
  };
  const eurUsd = (t: number) => usdPer("EUR", t);

  // Daily grid (weekly for ALL), from the first transaction / start of window to now.
  const allTx: (Tx & { i: number })[] = symbols
    .flatMap((s, i) => bySym.get(s)!.map((x) => ({ ...x, i })))
    .sort((a, b) => a.date - b.date || a.id - b.id);
  const firstTx = allTx[0].date;
  const days = new Set<number>();
  series.forEach((s) => s?.t.forEach((t) => days.add(Math.floor(t / DAY))));
  const now = Date.now();
  const firstDay = Math.floor(firstTx / DAY);
  const t = [...days].filter((d) => d >= firstDay).sort((a, b) => a - b).map((d) => Math.min(now, (d + 1) * DAY - 1));
  if (t.length < 2) return { empty: true as const };
  const dataDays = series.map((s) => new Set((s?.t ?? []).map((x) => Math.floor(x / DAY))));

  const n = symbols.length;
  const qty = new Array(n).fill(0);
  let txi = 0;
  const out = {
    value: { usd: [] as number[], eur: [] as number[] },
    invested: { usd: [] as number[], eur: [] as number[] },
    twr: { usd: [] as number[], eur: [] as number[] },
    drawdown: { usd: [] as number[], eur: [] as number[] },
  };
  const ret = { usd: [] as number[], eur: [] as number[] };
  const idx = { usd: 1, eur: 1 }, peak = { usd: 1, eur: 1 }, invested = { usd: 0, eur: 0 };
  let prev: Pair = { usd: 0, eur: 0 };
  const assetV: Pair[][] = symbols.map(() => []);
  const assetF: Pair[][] = symbols.map(() => []);
  const price = (i: number, at: number) => (series[i] ? lookup(series[i]!, at) : NaN);
  // Profit per period, split into "the asset moved" and "the currency moved".
  const pnl = { usd: [] as number[], eur: [] as number[] };
  const fxEff = { usd: [] as number[], eur: [] as number[] }, priceEff = { usd: [] as number[], eur: [] as number[] };
  const cum = { gain: { usd: 0, eur: 0 }, fx: { usd: 0, eur: 0 } };
  const fxByCur = new Map<string, Pair>();
  const allocType: Record<"stock" | "etf" | "crypto", number[]> = { stock: [], etf: [], crypto: [] };

  t.forEach((tk, k) => {
    const qtyPrev = qty.slice();
    const F: Pair = { usd: 0, eur: 0 };
    const Fi: Pair[] = symbols.map(() => ({ usd: 0, eur: 0 }));
    while (txi < allTx.length && allTx[txi].date <= tk) {
      const x = allTx[txi++];
      let fu: number, fe: number;
      if (x.type === "buy" || x.type === "sell") {
        const cash = x.type === "buy" ? x.quantity * x.price + x.fee : -(x.quantity * x.price - x.fee);
        fu = cash * x.rate_usd; fe = cash * x.rate_eur;
      } else {
        // Transfers move units in/out at market value, so they don't distort returns.
        const mv = x.quantity * price(x.i, x.date) * usdPer(curOf(symbols[x.i]), x.date);
        const sign = x.type === "transfer_in" ? 1 : -1;
        fu = Number.isFinite(mv) ? sign * mv : sign * x.quantity * x.price * x.rate_usd;
        fe = Number.isFinite(mv) ? fu / eurUsd(x.date) : sign * x.quantity * x.price * x.rate_eur;
      }
      F.usd += fu; F.eur += fe;
      Fi[x.i].usd += fu; Fi[x.i].eur += fe;
      qty[x.i] += x.type === "buy" || x.type === "transfer_in" ? x.quantity : -x.quantity;
    }
    let vu = 0;
    const er = eurUsd(tk);
    symbols.forEach((s, i) => {
      const v = qty[i] > 1e-12 ? qty[i] * price(i, tk) * usdPer(curOf(s), tk) : 0;
      const safe = Number.isFinite(v) ? v : 0;
      vu += safe;
      assetV[i].push({ usd: safe, eur: safe / er });
      assetF[i].push(Fi[i]);
    });
    const V: Pair = { usd: vu, eur: vu / er };
    invested.usd += F.usd; invested.eur += F.eur;
    for (const c of ["usd", "eur"] as const) {
      // Flows are assumed at the start of the period: r = V_k / (V_{k-1} + F_k) - 1.
      const base = prev[c] + F[c];
      const r = k === 0 || base <= 0 ? 0 : V[c] / base - 1;
      ret[c].push(r);
      idx[c] *= 1 + r;
      peak[c] = Math.max(peak[c], idx[c]);
      out.value[c].push(V[c]);
      out.invested[c].push(invested[c]);
      out.twr[c].push(idx[c] - 1);
      out.drawdown[c].push(idx[c] / peak[c] - 1);
    }
    // Currency effect: holdings at the start of the period × local price × change in FX rate.
    const gain: Pair = k === 0 ? { usd: 0, eur: 0 } : { usd: V.usd - prev.usd - F.usd, eur: V.eur - prev.eur - F.eur };
    const fxk: Pair = { usd: 0, eur: 0 };
    if (k > 0) {
      const tp = t[k - 1], erPrev = eurUsd(tp);
      symbols.forEach((s, i) => {
        if (qtyPrev[i] <= 1e-12) return;
        const cur = curOf(s), p = price(i, tk);
        const xu1 = usdPer(cur, tk), xu0 = usdPer(cur, tp);
        const du = qtyPrev[i] * p * (xu1 - xu0);
        const de = qtyPrev[i] * p * (xu1 / er - xu0 / erPrev);
        if (!Number.isFinite(du) || !Number.isFinite(de)) return;
        fxk.usd += du; fxk.eur += de;
        const acc = fxByCur.get(cur) ?? { usd: 0, eur: 0 };
        acc.usd += du; acc.eur += de;
        fxByCur.set(cur, acc);
      });
    }
    for (const c of ["usd", "eur"] as const) {
      pnl[c].push(gain[c]);
      cum.gain[c] += gain[c];
      cum.fx[c] += fxk[c];
      fxEff[c].push(cum.fx[c]);
      priceEff[c].push(cum.gain[c] - cum.fx[c]);
    }
    const tot = vu || 1;
    (["stock", "etf", "crypto"] as const).forEach((ty) => {
      allocType[ty].push(vu ? symbols.reduce((sum, s, i) => sum + (assets.get(s)!.type === ty ? assetV[i][k].usd : 0), 0) / tot : 0);
    });
    prev = V;
  });

  // Benchmarks, rebased to the first grid point.
  const benchmarks = BENCHMARKS.map((b, j) => {
    const s = benchList[j];
    if (!s || !s.c.length) return null;
    const u = t.map((x) => lookup(s, x) * usdPer(s.currency, x));
    const e = u.map((x, k) => x / eurUsd(t[k]));
    return {
      symbol: b.symbol, name: b.name,
      usd: u.map((x) => round(x / u[0] - 1)), eur: e.map((x) => round(x / e[0] - 1)),
      ret: u.map((x, k) => (k ? x / u[k - 1] - 1 : 0)),
      days: new Set(s.t.map((x) => Math.floor(x / DAY))),
    };
  }).filter(Boolean) as { symbol: string; name: string; usd: (number | null)[]; eur: (number | null)[]; ret: number[]; days: Set<number> }[];

  // Monthly returns (compounded from period returns).
  const monthly = new Map<string, { y: number; m: number; usd: number; eur: number }>();
  t.forEach((x, k) => {
    const d = new Date(x);
    const key = `${d.getUTCFullYear()}-${d.getUTCMonth()}`;
    const row = monthly.get(key) ?? { y: d.getUTCFullYear(), m: d.getUTCMonth(), usd: 1, eur: 1 };
    row.usd *= 1 + ret.usd[k]; row.eur *= 1 + ret.eur[k];
    monthly.set(key, row);
  });

  // Per-asset: contribution, price return, volatility; correlation of held assets.
  const years = (t[t.length - 1] - t[0]) / YEAR;
  const assetRets: { valid: boolean[]; r: number[] }[] = symbols.map((s, i) => {
    const r: number[] = [], valid: boolean[] = [];
    t.forEach((x, k) => {
      const p0 = k ? price(i, t[k - 1]) * usdPer(curOf(s), t[k - 1]) : NaN;
      const p1 = price(i, x) * usdPer(curOf(s), x);
      r.push(k && p0 ? p1 / p0 - 1 : 0);
      valid.push(k > 0 && dataDays[i].has(Math.floor(x / DAY)) && Number.isFinite(p1 / p0));
    });
    return { r, valid };
  });
  const totalNow = out.value.usd[out.value.usd.length - 1] || 1;
  const assetStats = symbols.map((s, i) => {
    const a = assets.get(s)!;
    const v = assetV[i], f = assetF[i];
    const flowsAfterStart = f.slice(1).reduce((acc, x) => ({ usd: acc.usd + x.usd, eur: acc.eur + x.eur }), { usd: 0, eur: 0 });
    const last = v[v.length - 1];
    const contrib = { usd: last.usd - v[0].usd - flowsAfterStart.usd, eur: last.eur - v[0].eur - flowsAfterStart.eur };
    const rs = assetRets[i].r.filter((_, k) => assetRets[i].valid[k]);
    const ppy = years > 0 ? rs.length / years : 252;
    const p0 = price(i, t[0]), p1 = price(i, t[t.length - 1]);
    const u0 = p0 * usdPer(a.currency, t[0]), u1 = p1 * usdPer(a.currency, t[t.length - 1]);
    return {
      symbol: s, name: a.name, type: a.type,
      held: position(bySym.get(s)!).qty > 0,
      weight: round(last.usd / totalNow, 4),
      contrib: { usd: round(contrib.usd, 2), eur: round(contrib.eur, 2) },
      ret: { usd: round(u1 / u0 - 1), eur: round(u1 / eurUsd(t[t.length - 1]) / (u0 / eurUsd(t[0])) - 1) },
      vol: round(std(rs) * Math.sqrt(ppy), 4),
    };
  });

  const heldIdx = symbols.map((s, i) => i).filter((i) => assetStats[i].held);
  const matrix = heldIdx.map((i) => heldIdx.map((j) => {
    if (i === j) return 1;
    const a: number[] = [], b: number[] = [];
    t.forEach((_, k) => {
      if (assetRets[i].valid[k] && assetRets[j].valid[k]) { a.push(assetRets[i].r[k]); b.push(assetRets[j].r[k]); }
    });
    const c = corr(a, b);
    return c === null ? null : round(c, 3);
  }));

  // Risk stats per currency.
  const spx = benchmarks.find((b) => b.symbol === "^GSPC");
  const stats = (c: "usd" | "eur") => {
    const r = ret[c].slice(1);
    const ppy = years > 0 ? r.length / years : 365;
    const vol = std(r) * Math.sqrt(ppy);
    const total = out.twr[c][out.twr[c].length - 1];
    let best = { r: -Infinity, t: 0 }, worst = { r: Infinity, t: 0 };
    r.forEach((x, k) => {
      if (x > best.r) best = { r: x, t: t[k + 1] };
      if (x < worst.r) worst = { r: x, t: t[k + 1] };
    });
    let beta: number | null = null;
    if (spx) {
      const a: number[] = [], b: number[] = [];
      t.forEach((x, k) => { if (k && spx.days.has(Math.floor(x / DAY))) { a.push(ret[c][k]); b.push(spx.ret[k]); } });
      const vb = std(b) ** 2;
      if (a.length > 5 && vb > 0) {
        const ma = mean(a), mb = mean(b);
        beta = a.reduce((s, x, k) => s + (x - ma) * (b[k] - mb), 0) / (a.length - 1) / vb;
      }
    }
    return {
      totalReturn: round(total),
      cagr: years >= 0.5 ? round((1 + total) ** (1 / years) - 1) : null,
      volatility: round(vol, 4),
      sharpe: vol > 0 ? round((mean(r) * ppy) / vol, 2) : null,
      maxDrawdown: round(Math.min(...out.drawdown[c])),
      best: { r: round(best.r), t: best.t },
      worst: { r: round(worst.r), t: worst.t },
      beta: beta === null ? null : round(beta, 2),
      years: round(years, 2),
    };
  };

  return {
    empty: false as const,
    range,
    t,
    pnl: { usd: pnl.usd.map((x) => round(x, 2)), eur: pnl.eur.map((x) => round(x, 2)) },
    ret: { usd: ret.usd.map((x) => round(x)), eur: ret.eur.map((x) => round(x)) },
    fxEffect: { usd: fxEff.usd.map((x) => round(x, 2)), eur: fxEff.eur.map((x) => round(x, 2)) },
    priceEffect: { usd: priceEff.usd.map((x) => round(x, 2)), eur: priceEff.eur.map((x) => round(x, 2)) },
    fxByCurrency: [...fxByCur.entries()].map(([currency, v]) => ({ currency, usd: round(v.usd, 2), eur: round(v.eur, 2) })),
    allocByType: { stock: allocType.stock.map((x) => round(x, 4)), etf: allocType.etf.map((x) => round(x, 4)), crypto: allocType.crypto.map((x) => round(x, 4)) },
    value: { usd: out.value.usd.map((x) => round(x, 2)), eur: out.value.eur.map((x) => round(x, 2)) },
    invested: { usd: out.invested.usd.map((x) => round(x, 2)), eur: out.invested.eur.map((x) => round(x, 2)) },
    twr: { usd: out.twr.usd.map((x) => round(x)), eur: out.twr.eur.map((x) => round(x)) },
    drawdown: { usd: out.drawdown.usd.map((x) => round(x)), eur: out.drawdown.eur.map((x) => round(x)) },
    benchmarks: benchmarks.map(({ symbol, name, usd, eur }) => ({ symbol, name, usd, eur })),
    monthly: [...monthly.values()].map((x) => ({ y: x.y, m: x.m, usd: round(x.usd - 1), eur: round(x.eur - 1) })),
    assets: assetStats,
    corr: { symbols: heldIdx.map((i) => symbols[i]), matrix },
    stats: { usd: stats("usd"), eur: stats("eur") },
  };
}

export const analytics = new Hono<AppEnv>();
analytics.get("/", async (c) => {
  const r = c.req.query("range") as Range;
  return c.json(await buildAnalytics(c.env, RANGES.includes(r) ? r : "1Y"));
});
