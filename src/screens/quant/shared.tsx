import { useEffect, useMemo, useState } from "react";
import { api, type AssetType, type Series } from "../../api";
import { align, history, inCurrency } from "../../quant/data";
import { returns as rets, periodsPerYear } from "../../quant/stats";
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

/** Load several histories in parallel; failures are skipped and reported. */
export function useHistories(symbols: string[], range: "1Y" | "2Y" = "2Y") {
  const [data, setData] = useState<Record<string, Series> | null>(null);
  const [failed, setFailed] = useState<string[]>([]);
  const key = symbols.join(",") + range;
  useEffect(() => {
    let live = true;
    setData(null);
    const out: Record<string, Series> = {};
    const bad: string[] = [];
    Promise.all(symbols.map((s) => history(s, range).then((h) => { if (h.c.length > 30) out[s] = h; else bad.push(s); }).catch(() => bad.push(s))))
      .then(() => { if (live) { setData(out); setFailed(bad); } });
    return () => { live = false; };
  }, [key]); // eslint-disable-line react-hooks/exhaustive-deps
  return { data, failed };
}

export const pctS = (v: number | null | undefined, d = 1) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : `${v >= 0 ? "+" : "−"}${Math.abs(v * 100).toFixed(d)}%`);
export const num = (v: number | null | undefined, d = 2) => (v === null || v === undefined || !Number.isFinite(v) ? "—" : v.toFixed(d));
export const tk = (s: string) => s.replace(/-USD$/, "").split(".")[0];


export interface PortData {
  symbols: string[]; names: string[]; weights: number[]; valueDisplay: number; t: number[]; px: number[][]; r: number[][]; ppy: number;
  failed: string[]; extra: Record<string, Series>;
}

/**
 * Daily prices of the assets you hold (or a chosen set), converted to the display currency and
 * aligned on common days, plus current weights. `extras` are loaded alongside (benchmarks).
 */
export function usePortfolioData(symbolsOverride: string[] | null, extras: string[] = []) {
  const { currency } = useApp();
  const { list, err } = useUniverse();
  const held = (list ?? []).filter((a) => a.held && a.valueUsd > 0);
  const syms = symbolsOverride ?? held.map((a) => a.symbol);
  const { data, failed } = useHistories(list ? [...syms, ...extras, "EURUSD=X"] : [], "2Y");
  const out = useMemo<PortData | null>(() => {
    if (!data || !list) return null;
    const ok = syms.filter((s) => data[s]);
    if (!ok.length) return { symbols: [], names: [], weights: [], valueDisplay: 0, t: [], px: [], r: [], ppy: 252, failed, extra: {} };
    const fx = data["EURUSD=X"] ?? null;
    const al = align(ok.map((s) => data[s].t), ok.map((s) => inCurrency(data[s], currency, fx)), "ffill");
    const usd = ok.map((s) => list.find((a) => a.symbol === s)?.valueUsd ?? 0);
    const tot = usd.reduce((a, b) => a + b, 0);
    const lastFx = fx ? fx.c[fx.c.length - 1] : 1.08;
    const extra: Record<string, Series> = {};
    extras.forEach((e) => { if (data[e]) extra[e] = data[e]; });
    return {
      symbols: ok, names: ok.map((s) => list.find((a) => a.symbol === s)?.name ?? s),
      weights: tot > 0 ? usd.map((v) => v / tot) : ok.map(() => 1 / ok.length),
      valueDisplay: currency === "EUR" ? tot / lastFx : tot,
      t: al.t, px: al.px, r: al.px.map(rets), ppy: periodsPerYear(al.t), failed: failed.filter((f) => f !== "EURUSD=X"), extra,
    };
  }, [data, list, currency, syms.join(",")]); // eslint-disable-line react-hooks/exhaustive-deps
  return { pd: out, list, err };
}
