// Shared by the app and the Worker: merge the live quote into a cached price history.
import type { SeriesLike } from "./deep";

/**
 * Put the live price into a cached history: update today's (or this week's) last bar, or add
 * a new bar when the history ends before the quote. Histories are cached for hours on the
 * server, so without this the chart and plan would lag the price shown elsewhere.
 */
export function withLivePrice<S extends SeriesLike>(s: S, price: number | null | undefined, time: number | null | undefined, barMs: number): S {
  if (typeof price !== "number" || !Number.isFinite(price) || price <= 0 || !s.c.length) return s;
  const n = s.c.length, t = typeof time === "number" && Number.isFinite(time) ? time : Date.now();
  const o = s.o ?? s.c, h = s.h ?? s.c, l = s.l ?? s.c, v = s.v ?? s.c.map(() => 0);
  if (t < s.t[n - 1]) return s; // quote older than the history: keep the history
  if (t - s.t[n - 1] < barMs) {
    return { ...s, c: [...s.c.slice(0, -1), price], o: [...o], h: [...h.slice(0, -1), Math.max(h[n - 1], price)], l: [...l.slice(0, -1), Math.min(l[n - 1], price)], v: [...v] };
  }
  return { ...s, t: [...s.t, t], o: [...o, s.c[n - 1]], h: [...h, Math.max(s.c[n - 1], price)], l: [...l, Math.min(s.c[n - 1], price)], c: [...s.c, price], v: [...v, 0] };
}
