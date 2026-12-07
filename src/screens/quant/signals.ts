// The scanner behind the Quant watchlist: one request returns every watched asset with its live
// price and the background watcher's latest signal (the same analysis as the chart). Assets that
// were never checked are analysed a few at a time; we ask again until all are in.
import { useEffect, useMemo, useState } from "react";
import { api, type ScanItem, type ScanResult } from "../../api";
import { useApp } from "../../context";

/** Sort order: entry triggers first, then armed, then buy signals closest to their level. */
export function rank(x: ScanItem) {
  const s = x.signal;
  if (!s) return 9;
  const t = s.trigger?.state;
  if (t === "triggered") return 0;
  if (t === "armed" && s.tone !== "down") return 1;
  if (s.tone === "up") return 2;
  if (s.tone === "flat") return 3;
  return 4;
}
export const distToBuy = (x: ScanItem) => (x.signal?.b1 && x.price ? x.price / x.signal.b1 - 1 : null);

export function useScanner() {
  const { dataVersion } = useApp();
  const [data, setData] = useState<ScanResult | null>(null);
  const [err, setErr] = useState<unknown>(null);
  const [round, setRound] = useState(0);
  useEffect(() => {
    let live = true, timer = 0;
    const load = () => api.scan().then((d) => {
      if (!live) return;
      setData(d); setErr(null);
      if (d.missing > 0) timer = window.setTimeout(load, 500); // keep filling in unchecked assets
    }).catch((e) => live && setErr(e));
    load();
    const id = window.setInterval(() => { if (!document.hidden) load(); }, 60_000);
    return () => { live = false; clearTimeout(timer); clearInterval(id); };
  }, [dataVersion, round]);
  const sorted = useMemo(() => [...(data?.items ?? [])].sort((a, b) => rank(a) - rank(b) || (distToBuy(a) ?? 9) - (distToBuy(b) ?? 9)), [data]);
  const setSetting = async (b: { includeHeld?: boolean; notify?: boolean }) => { await api.quantSettings(b); setRound((r) => r + 1); };
  return { data, sorted, err, setSetting, refresh: () => setRound((r) => r + 1) };
}
