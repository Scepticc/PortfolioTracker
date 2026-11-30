import { createContext, useContext } from "react";
import type { Money, Status, Tx, TxType } from "./api";
import type { Cur } from "./format";
import { money, pick } from "./format";

export interface TxPrefill { symbol?: string; type?: TxType; edit?: Tx }

export interface AppCtx {
  status: Status;
  currency: Cur;
  setCurrency: (c: Cur) => void;
  hidden: boolean;
  toggleHidden: () => void;
  navigate: (path: string) => void;
  openTx: (p?: TxPrefill) => void;
  dataVersion: number; // bump to refetch after mutations
  bump: () => void;
  lock: () => void;
  refreshStatus: () => Promise<void>;
}

export const Ctx = createContext<AppCtx>(null as unknown as AppCtx);
export const useApp = () => useContext(Ctx);

/** Format a dual-currency amount in the chosen display currency. */
export function useMoney() {
  const { currency, hidden } = useApp();
  return {
    currency,
    hidden,
    fmt: (m: Money, o: { sign?: boolean; decimals?: number } = {}) => money(pick(m, currency), currency, { ...o, hidden }),
    /** The secondary EUR line shown when the display currency is USD. */
    eurNote: (m: Money, o: { sign?: boolean } = {}) =>
      currency === "USD" ? `≈ ${money(m.eur, "EUR", { decimals: 2, hidden, ...o })}` : null,
  };
}
