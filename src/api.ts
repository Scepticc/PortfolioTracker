// Typed API client. Handles the "locked" (401) and "reauth" (403) flows centrally.
export type Money = { usd: number; eur: number };
export type AssetType = "stock" | "etf" | "crypto";
export type Range = "1D" | "1W" | "1M" | "3M" | "1Y" | "ALL";
/** Internal-only longer window used as indicator warm-up. */
export type FetchRange = Range | "2Y";
export type TxType = "buy" | "sell" | "transfer_in" | "transfer_out";

export interface Quote {
  symbol: string; name: string; type: AssetType; currency: string; exchange: string;
  price: number; prevClose: number; change: number; changePct: number; time: number; spark: number[];
}
export interface Holding {
  symbol: string; name: string; type: AssetType; currency: string; quantity: number; price: number;
  changePct: number; spark: number[]; value: Money; cost: Money; day: Money; pnl: Money; stale: boolean;
}
export interface Portfolio {
  holdings: Holding[];
  totals: { value: Money; cost: Money; day: Money; realized: Money; unrealized: Money; dayPct: Money };
  eurUsd: number;
  updatedAt: number;
}
export interface HistoryPoint { t: number; usd: number; eur: number }
export interface Series { t: number[]; c: number[]; o?: number[]; h?: number[]; l?: number[]; v?: number[]; currency: string }
type Dual<T> = { usd: T; eur: T };
export interface RiskStats {
  totalReturn: number | null; cagr: number | null; volatility: number | null; sharpe: number | null;
  maxDrawdown: number | null; best: { r: number | null; t: number }; worst: { r: number | null; t: number };
  beta: number | null; years: number | null;
}
export type Analytics = { empty: true } | {
  empty: false; range: Range; t: number[];
  pnl: Dual<number[]>; ret: Dual<number[]>; fxEffect: Dual<number[]>; priceEffect: Dual<number[]>;
  fxByCurrency: ({ currency: string } & Dual<number | null>)[];
  allocByType: { stock: number[]; etf: number[]; crypto: number[] };
  value: Dual<number[]>; invested: Dual<number[]>; twr: Dual<number[]>; drawdown: Dual<number[]>;
  benchmarks: ({ symbol: string; name: string } & Dual<(number | null)[]>)[];
  monthly: ({ y: number; m: number } & Dual<number | null>)[];
  assets: { symbol: string; name: string; type: AssetType; held: boolean; weight: number | null; contrib: Dual<number | null>; ret: Dual<number | null>; vol: number | null }[];
  corr: { symbols: string[]; matrix: (number | null)[][] };
  stats: Dual<RiskStats>;
};
export interface Tx {
  id: number; symbol: string; type: TxType; quantity: number; price: number; fee: number; currency: string;
  rate_usd: number; rate_eur: number; date: number; note: string | null; name?: string;
}
export interface Alert {
  id: number; symbol: string; name: string; condition: "above" | "below" | "change_up" | "change_down";
  threshold: number; note: string | null; status: "watching" | "triggered" | "paused"; repeat: number;
  last_price: number | null; triggered_at: number | null; created_at: number; text: string; quote: Quote | null;
}
export interface AssetDetail {
  quote: Quote; rate: { usd: number; eur: number }; transactions: Tx[]; watched: boolean; alerts: Alert[];
  position: { qty: number; cost: Money; realized: Money; invested: Money; value: Money; pnl: Money };
}
export interface Status {
  setupDone: boolean; authenticated: boolean; locked?: boolean; pin?: boolean; pinLength?: number; totp?: boolean; name?: string; passkeys: number;
  currency?: "EUR" | "USD"; autolockMinutes?: number; memberSince?: number;
}
export interface FlowData {
  symbol: string; mid: number; time: number; bids: [number, number][]; asks: [number, number][];
  netDelta: number; buyCount: number; sellCount: number;
  walls: { side: "bid" | "ask"; p: number; v: number }[];
  largest: { p: number; v: number; t: number; side: "buy" | "sell" }[];
  tape: { p: number; v: number; t: number; side: "buy" | "sell" }[];
}

export interface Box3Year {
  year: number; date: number; estimate: boolean; totalEur: number; complete: boolean;
  items: { symbol: string; name: string; type: AssetType; qty: number; eur: number | null; usd: number | null }[];
}
export type Targets = { mode: "type" | "asset"; weights: Record<string, number> };

export interface NewsItem { id: string; title: string; publisher: string; link: string; time: number; thumb: string | null; tickers: string[] }
export interface NewsEvent { kind: "move" | "high" | "low" | "dividend" | "alert"; symbol: string; title: string; detail: string; value?: number; time: number }

export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string) {
    super(message);
  }
}

type Handlers = { onLocked: () => void; onReauth: () => Promise<boolean> };
let handlers: Handlers = { onLocked: () => {}, onReauth: async () => false };
export const setApiHandlers = (h: Handlers) => (handlers = h);

export async function req<T>(path: string, init: RequestInit & { json?: unknown } = {}, retry = true): Promise<T> {
  const { json, ...rest } = init;
  const res = await fetch(`/api${path}`, {
    credentials: "same-origin",
    ...rest,
    headers: { ...(json !== undefined ? { "Content-Type": "application/json" } : {}), ...rest.headers },
    body: json !== undefined ? JSON.stringify(json) : rest.body,
  });
  if (res.ok) return (res.headers.get("Content-Type") ?? "").includes("json") ? res.json() : (res as unknown as T);
  const body = await res.json().catch(() => ({}) as Record<string, string>);
  if (res.status === 401 && body.error === "locked") handlers.onLocked();
  if (res.status === 403 && body.error === "reauth" && retry) {
    if (await handlers.onReauth()) return req<T>(path, init, false);
  }
  throw new ApiError(res.status, body.error ?? "error", body.message ?? body.error ?? `Request failed (${res.status})`);
}

export const api = {
  status: () => req<Status>("/auth/status"),
  portfolio: () => req<Portfolio>("/portfolio"),
  history: (range: Range) => req<HistoryPoint[]>(`/portfolio/history?range=${range}`),
  markets: () => req<{ watchlist: string[]; held: string[]; quotes: Quote[]; fx: Record<string, Money> | null }>("/markets"),
  search: (q: string) => req<{ symbol: string; name: string; type: AssetType; exchange: string }[]>(`/search?q=${encodeURIComponent(q)}`),
  asset: (s: string) => req<AssetDetail>(`/assets/${encodeURIComponent(s)}`),
  assetHistory: (s: string, r: FetchRange) => req<Series>(`/assets/${encodeURIComponent(s)}/history?range=${r}`),
  watch: (symbol: string) => req("/watchlist", { method: "POST", json: { symbol } }),
  unwatch: (symbol: string) => req(`/watchlist/${encodeURIComponent(symbol)}`, { method: "DELETE" }),
  transactions: () => req<Tx[]>("/transactions"),
  addTx: (t: { symbol: string; type: TxType; quantity: number; price: number; fee: number; currency: string; date: number; note?: string }) =>
    req<{ ok: true }>("/transactions", { method: "POST", json: t }),
  deleteTx: (id: number) => req(`/transactions/${id}`, { method: "DELETE" }),
  alerts: () => req<{ telegram: boolean; pushDevices: number; alerts: Alert[] }>("/alerts"),
  addAlert: (a: { symbol: string; condition: Alert["condition"]; threshold: number; note?: string; repeat?: boolean }) =>
    req("/alerts", { method: "POST", json: a }),
  setAlert: (id: number, status: "watching" | "paused") => req(`/alerts/${id}`, { method: "PATCH", json: { status } }),
  deleteAlert: (id: number) => req(`/alerts/${id}`, { method: "DELETE" }),
  box3: () => req<{ years: Box3Year[] }>("/plan/box3"),
  targets: () => req<Targets>("/plan/targets"),
  saveTargets: (t: Targets) => req("/plan/targets", { method: "PUT", json: t }),
  newsHoldings: () => req<{ symbols: { symbol: string; name: string; held: boolean }[]; events: NewsEvent[]; items: NewsItem[] }>("/news/holdings"),
  newsMarket: () => req<{ snapshot: Quote[]; items: NewsItem[] }>("/news/market"),
  pushKey: () => req<{ publicKey: string; devices: { device: string; created: number; endpoint: string }[] }>("/push/key"),
  pushSubscribe: (subscription: PushSubscriptionJSON, device: string) => req("/push/subscribe", { method: "POST", json: { subscription, device } }),
  pushUnsubscribe: (endpoint: string) => req(`/push/subscribe?endpoint=${encodeURIComponent(endpoint)}`, { method: "DELETE" }),
  pushTest: () => req<{ results: { device: string; ok: boolean; status: number; error?: string }[] }>("/push/test", { method: "POST", json: {} }),
  analytics: (r: Range) => req<Analytics>(`/analytics?range=${r}`),
  flow: (s: string) => req<FlowData>(`/flow/${encodeURIComponent(s)}`),
  settings: (s: { currency?: "EUR" | "USD"; autolockMinutes?: number; name?: string }) => req("/auth/me/settings", { method: "PATCH", json: s }),
  passkeys: () => req<{ id: string; name: string; created_at: number; last_used_at: number | null }[]>("/auth/me/passkeys"),
  deletePasskey: (id: string) => req(`/auth/me/passkeys/${encodeURIComponent(id)}`, { method: "DELETE" }),
  sessions: () => req<{ id: string; created_at: number; last_seen_at: number; method: string; ip: string; user_agent: string; current: boolean }[]>("/auth/me/sessions"),
  revokeSession: (id: string) => req(`/auth/me/sessions/${id}`, { method: "DELETE" }),
  revokeOthers: () => req("/auth/me/sessions/revoke-others", { method: "POST", json: {} }),
  audit: () => req<{ at: number; event: string; ip: string; user_agent: string; detail: string | null }[]>("/auth/me/audit"),
  changePassword: (current: string, next: string) => req("/auth/me/password", { method: "POST", json: { current, next } }),
  logout: () => req("/auth/logout", { method: "POST", json: {} }),
  lockSession: () => req("/auth/lock", { method: "POST", json: {} }),
  unlockPin: (pin: string) => req<{ ok: true; status: Status }>("/auth/unlock/pin", { method: "POST", json: { pin } }),
  setPin: (pin: string) => req("/auth/me/pin", { method: "PUT", json: { pin } }),
  removePin: () => req("/auth/me/pin", { method: "DELETE" }),
  disableTotp: () => req("/auth/me/totp", { method: "DELETE" }),
  startTotp: () => req<{ secret: string; otpauth: string }>("/auth/me/totp/start", { method: "POST", json: {} }),
  confirmTotp: (code: string) => req("/auth/me/totp/confirm", { method: "POST", json: { code } }),
};
