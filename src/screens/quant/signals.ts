// Loads the daily quant signal for every starred asset (and holdings, if switched on).
import { useEffect, useState } from "react";
import { api, type QuantItem } from "../../api";
import { useApp } from "../../context";

export function useSignals() {
  const { dataVersion } = useApp();
  const [list, setList] = useState<Awaited<ReturnType<typeof api.quantList>> | null>(null);
  const [items, setItems] = useState<Record<string, QuantItem | "loading" | "error">>({});
  const [err, setErr] = useState<unknown>(null);
  const [round, setRound] = useState(0);

  useEffect(() => {
    let live = true;
    setErr(null);
    api.quantList().then(async (l) => {
      if (!live) return;
      setList(l);
      setItems(Object.fromEntries(l.items.map((i) => [i.symbol, "loading" as const])));
      // One request per asset (keeps each request small); 4 at a time.
      const queue = [...l.items];
      const worker = async () => {
        while (queue.length && live) {
          const x = queue.shift()!;
          try {
            const r = await api.quantItem(x.symbol);
            if (live) setItems((s) => ({ ...s, [x.symbol]: r }));
          } catch {
            if (live) setItems((s) => ({ ...s, [x.symbol]: "error" }));
          }
        }
      };
      await Promise.all([worker(), worker(), worker(), worker()]);
    }).catch((e) => live && setErr(e));
    return () => { live = false; };
  }, [dataVersion, round]);

  const setSetting = async (b: { includeHeld?: boolean; notify?: boolean }) => {
    await api.quantSettings(b);
    setRound((r) => r + 1);
  };
  const done = Object.values(items).filter((v): v is QuantItem => typeof v === "object");
  const sorted = [...done].sort((a, b) => b.score - a.score);
  const pending = Object.entries(items).filter(([, v]) => v === "loading").map(([s]) => s);
  const failed = Object.entries(items).filter(([, v]) => v === "error").map(([s]) => s);
  return { list, sorted, pending, failed, err, setSetting, refresh: () => setRound((r) => r + 1) };
}
