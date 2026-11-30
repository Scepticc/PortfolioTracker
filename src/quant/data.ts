// Loading and aligning price histories for the Quant Lab (computed in the browser).
import { api, type FetchRange, type Series } from "../api";

export const DAY = 86_400_000;
const memo = new Map<string, Promise<Series>>();

/** Daily history (cached per session). */
export function history(symbol: string, range: FetchRange = "2Y"): Promise<Series> {
  const key = `${symbol}|${range}`;
  let p = memo.get(key);
  if (!p) {
    p = api.assetHistory(symbol, range).catch((e) => { memo.delete(key); throw e; });
    memo.set(key, p);
  }
  return p;
}

/** Last value at or before t (forward fill). */
export function valueAt(s: { t: number[]; c: number[] }, t: number): number | null {
  let lo = 0, hi = s.t.length - 1, ans = -1;
  while (lo <= hi) { const m = (lo + hi) >> 1; if (s.t[m] <= t) { ans = m; lo = m + 1; } else hi = m - 1; }
  return ans < 0 ? null : s.c[ans];
}

/** Convert a price series into the display currency (USD/EUR) using the EURUSD series. */
export function inCurrency(s: Series, display: "EUR" | "USD", eurusd: Series | null): number[] {
  if (!eurusd || s.currency === display || (s.currency !== "USD" && s.currency !== "EUR")) return s.c;
  return s.c.map((p, i) => {
    const fx = valueAt(eurusd, s.t[i]) ?? eurusd.c[eurusd.c.length - 1];
    return display === "EUR" ? p / fx : p * fx; // USD→EUR or EUR→USD
  });
}

export interface Aligned { t: number[]; px: number[][] }

/**
 * Align several series on common calendar days. "intersect" keeps days every asset traded
 * (right for correlations); "ffill" keeps all days and carries prices forward.
 */
export function align(ts: number[][], cs: number[][], mode: "intersect" | "ffill" = "intersect"): Aligned {
  const dayMaps = ts.map((t, i) => {
    const m = new Map<number, number>();
    t.forEach((x, k) => m.set(Math.floor(x / DAY), cs[i][k]));
    return m;
  });
  let days: number[];
  if (mode === "intersect") {
    days = [...dayMaps[0].keys()].filter((d) => dayMaps.every((m) => m.has(d)));
  } else {
    const all = new Set<number>();
    dayMaps.forEach((m) => m.forEach((_, d) => all.add(d)));
    days = [...all];
  }
  days.sort((a, b) => a - b);
  const last: (number | null)[] = cs.map(() => null);
  const px: number[][] = cs.map(() => []);
  const keep: number[] = [];
  for (const d of days) {
    dayMaps.forEach((m, i) => { const v = m.get(d); if (v !== undefined) last[i] = v; });
    if (last.some((v) => v === null)) continue; // wait until every asset has a first price
    keep.push(d * DAY + DAY / 2);
    last.forEach((v, i) => px[i].push(v as number));
  }
  return { t: keep, px };
}
