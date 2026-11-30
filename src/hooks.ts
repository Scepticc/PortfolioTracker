import { useEffect, useState } from "react";
import { api, type Alert, type Quote } from "./api";
import { useApp } from "./context";

export function useMedia(query: string) {
  const [match, setMatch] = useState(() => window.matchMedia(query).matches);
  useEffect(() => {
    const mq = window.matchMedia(query);
    const on = () => setMatch(mq.matches);
    mq.addEventListener("change", on);
    return () => mq.removeEventListener("change", on);
  }, [query]);
  return match;
}
export const useDesktop = () => useMedia("(min-width: 1000px)");

/** Window height, so charts can grow to fill tall desktop screens. */
export function useViewportHeight() {
  const [h, setH] = useState(() => window.innerHeight);
  useEffect(() => {
    const on = () => setH(window.innerHeight);
    window.addEventListener("resize", on);
    return () => window.removeEventListener("resize", on);
  }, []);
  return h;
}
/** Clamp a size between min and max. */
export const fit = (v: number, min: number, max: number) => Math.round(Math.max(min, Math.min(max, v)));

/** Alerts, refreshed with app data. */
export function useAlerts() {
  const { dataVersion } = useApp();
  const [alerts, setAlerts] = useState<Alert[] | null>(null);
  useEffect(() => {
    api.alerts().then((r) => setAlerts(r.alerts)).catch(() => setAlerts([]));
  }, [dataVersion]);
  return alerts;
}

/** Watchlist quotes. */
export function useWatchlist() {
  const { dataVersion } = useApp();
  const [data, setData] = useState<{ quotes: Quote[]; fx: Awaited<ReturnType<typeof api.markets>>["fx"] } | null>(null);
  useEffect(() => {
    api.markets().then((m) => setData({ quotes: m.watchlist.map((s) => m.quotes.find((q) => q.symbol === s)).filter(Boolean) as Quote[], fx: m.fx })).catch(() => setData({ quotes: [], fx: null }));
  }, [dataVersion]);
  return data;
}
