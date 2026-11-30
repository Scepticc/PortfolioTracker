import type { Money } from "./api";

export type Cur = "EUR" | "USD";
export const MASK = "••••••";

const fmtCache = new Map<string, Intl.NumberFormat>();
function nf(cur: string | null, min: number, max: number) {
  const key = `${cur}|${min}|${max}`;
  let f = fmtCache.get(key);
  if (!f) {
    f = new Intl.NumberFormat("en-US", cur
      ? { style: "currency", currency: cur, minimumFractionDigits: min, maximumFractionDigits: max }
      : { minimumFractionDigits: min, maximumFractionDigits: max });
    fmtCache.set(key, f);
  }
  return f;
}

export function priceDecimals(v: number) {
  const a = Math.abs(v);
  if (a === 0 || a >= 1) return 2;
  if (a >= 0.01) return 4;
  return 6;
}

export function money(v: number, cur: string, opts: { sign?: boolean; decimals?: number; hidden?: boolean } = {}) {
  if (opts.hidden) return MASK;
  if (!Number.isFinite(v)) return "—";
  const d = opts.decimals ?? priceDecimals(v);
  const s = nf(cur, d, d).format(Math.abs(v));
  if (opts.sign) return `${v >= 0 ? "+" : "−"}${s}`;
  return v < 0 ? `−${s}` : s;
}

export const pick = (m: Money, cur: Cur) => (cur === "EUR" ? m.eur : m.usd);

export function compact(v: number, cur?: string) {
  if (!Number.isFinite(v)) return "—";
  const a = Math.abs(v);
  const sym = cur ? nf(cur, 0, 0).format(0).replace(/[\d.,\s]/g, "") : "";
  const [n, suf] = a >= 1e9 ? [a / 1e9, "B"] : a >= 1e6 ? [a / 1e6, "M"] : a >= 1e3 ? [a / 1e3, "K"] : [a, ""];
  return `${v < 0 ? "−" : ""}${sym}${n.toFixed(n >= 100 || !suf ? (suf ? 0 : 2) : 1)}${suf}`;
}

export function pct(v: number, sign = true) {
  if (!Number.isFinite(v)) return "—";
  // Arrows make direction readable without relying on red/green alone.
  return `${sign ? (v >= 0 ? "▲ " : "▼ ") : ""}${Math.abs(v).toFixed(2)}%`;
}

export function qty(v: number) {
  return nf(null, 0, v >= 1000 ? 2 : v >= 1 ? 4 : 8).format(v);
}

export const tone = (v: number) => (v > 0 ? "up" : v < 0 ? "down" : "flat");

export const ticker = (s: string) => s.replace(/-USD$/, "").replace(/=X$/, "");

export function dateShort(t: number) {
  return new Date(t).toLocaleDateString("en-US", { month: "short", day: "numeric" });
}
export function dateTime(t: number) {
  return new Date(t).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
}
export function timeHM(t: number) {
  return new Date(t).toLocaleTimeString("en-GB", { hour: "2-digit", minute: "2-digit" });
}
export function ago(t: number) {
  const s = (Date.now() - t) / 1000;
  if (s < 60) return "just now";
  if (s < 3600) return `${Math.floor(s / 60)}m ago`;
  if (s < 86400) return `${Math.floor(s / 3600)}h ago`;
  return `${Math.floor(s / 86400)}d ago`;
}
