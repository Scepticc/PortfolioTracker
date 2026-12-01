import { useEffect, useState } from "react";
import { api, type AssetType } from "../../api";
import { useApp } from "../../context";

export interface UAsset { symbol: string; name: string; type: AssetType; currency: string; held: boolean; watched: boolean; valueUsd: number }

/** Assets the lab works with: everything you hold plus your watchlist (no indices or FX). */
export function useUniverse() {
  const { dataVersion } = useApp();
  const [list, setList] = useState<UAsset[] | null>(null);
  const [err, setErr] = useState<unknown>(null);
  useEffect(() => {
    Promise.all([api.markets(), api.portfolio()]).then(([m, pf]) => {
      const syms = [...new Set([...m.held, ...m.watchlist])].filter((s) => !/^\^|=X$/.test(s));
      setList(syms.map((s) => {
        const q = m.quotes.find((x) => x.symbol === s);
        const h = pf.holdings.find((x) => x.symbol === s);
        return {
          symbol: s, name: q?.name ?? h?.name ?? s, type: (q?.type ?? h?.type ?? "stock") as AssetType,
          currency: q?.currency ?? h?.currency ?? "USD", held: !!h, watched: m.watchlist.includes(s), valueUsd: h?.value.usd ?? 0,
        };
      }));
    }).catch(setErr);
  }, [dataVersion]);
  return { list, err };
}

export const pctS = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`);
export const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(d));
export const tk = (s: string) => s.replace(/-USD$/, "").split(".")[0];
