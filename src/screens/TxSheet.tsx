import { useEffect, useState } from "react";
import { api, type CashRow, type Quote, type TxType } from "../api";
import { useApp } from "../context";
import type { TxPrefill } from "../context";
import { money, priceDecimals, ticker } from "../format";
import { AssetSearch } from "../components/AssetSearch";
import { AssetIcon, ErrorNote, Segmented, Sheet, Spinner } from "../components/ui";

const COMMON_BROKERS = ["Saxo", "Bolero", "DEGIRO", "Trading 212", "Interactive Brokers", "Bitvavo", "Kraken", "Coinbase", "Binance"];
const lsGet = (k: string) => { try { return localStorage.getItem(k) ?? ""; } catch { return ""; } };
const lsSet = (k: string, v: string) => { try { localStorage.setItem(k, v); } catch { /* ignore */ } };

const toLocalInput = (t: number) => {
  const d = new Date(t);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function TxSheet({ prefill, onClose }: { prefill: TxPrefill | null; onClose: () => void }) {
  const { bump } = useApp();
  const editing = prefill?.edit ?? null;
  const [symbol, setSymbol] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [type, setType] = useState<TxType>("buy");
  const [f, setF] = useState({ quantity: "", price: "", fee: "", currency: "USD", date: toLocalInput(Date.now()), note: "", broker: "" });
  const [brokers, setBrokers] = useState<string[]>([]);
  const [cash, setCash] = useState<CashRow[]>([]);
  const [cashAdjust, setCashAdjust] = useState(true);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  useEffect(() => {
    if (!prefill) return;
    setErr(null);
    setQuote(null);
    api.brokers().then(setBrokers).catch(() => {});
    api.cash().then(setCash).catch(() => {});
    if (editing) {
      setSymbol(editing.symbol);
      setType(editing.type);
      setF({
        quantity: String(editing.quantity), price: String(editing.price), fee: editing.fee ? String(editing.fee) : "",
        currency: editing.currency, date: toLocalInput(editing.date), note: editing.note ?? "", broker: editing.broker ?? "",
      });
      setCashAdjust(!!editing.cash_applied);
    } else {
      setSymbol(prefill.symbol ?? null);
      setType(prefill.type ?? "buy");
      setF({ quantity: "", price: "", fee: "", currency: "USD", date: toLocalInput(Date.now()), note: "", broker: lsGet("lastBroker") });
      setCashAdjust(true);
    }
  }, [prefill]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (!symbol) return;
    api.asset(symbol).then((d) => {
      setQuote(d.quote);
      // New transactions start at today's price; edits keep what was entered.
      if (!editing) setF((x) => ({ ...x, currency: d.quote.currency, price: d.quote.price.toFixed(priceDecimals(d.quote.price)) }));
    }).catch(setErr);
  }, [symbol]); // eslint-disable-line react-hooks/exhaustive-deps

  const isTransfer = type.startsWith("transfer");
  const gross = Number(f.quantity) * Number(f.price);
  const total = gross + (type === "buy" ? 1 : -1) * Number(f.fee || 0);
  const currencies = [...new Set([quote?.currency ?? editing?.currency ?? "USD", "USD", "EUR"])];
  const brokerName = f.broker.trim();
  const cashRow = cash.find((c) => c.broker === brokerName && c.currency === f.currency);
  const showCashToggle = !isTransfer && !!cashRow;

  const submit = async () => {
    if (!symbol) return;
    setBusy(true); setErr(null);
    try {
      const body = {
        type, quantity: Number(f.quantity), price: Number(f.price || 0), fee: Number(f.fee || 0),
        currency: f.currency, date: new Date(f.date).getTime(), note: f.note || undefined,
        broker: brokerName || null, cashAdjust: showCashToggle ? cashAdjust : false,
      };
      if (editing) await api.updateTx(editing.id, body);
      else await api.addTx({ symbol, ...body });
      if (brokerName) lsSet("lastBroker", brokerName);
      bump();
      onClose();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  const del = async () => {
    if (!editing || !confirm("Delete this transaction?")) return;
    setBusy(true); setErr(null);
    try { await api.deleteTx(editing.id); bump(); onClose(); } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  return (
    <Sheet open={!!prefill} onClose={onClose} title={editing ? "Edit transaction" : "New transaction"}>
      {!symbol ? (
        <AssetSearch autoFocus onPick={(r) => setSymbol(r.symbol)} />
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="row picked">
            <AssetIcon symbol={symbol} />
            <div className="row-main">
              <b>{quote?.name ?? editing?.name ?? ticker(symbol)}</b>
              <span className="muted">{ticker(symbol)} {quote && `· now ${money(quote.price, quote.currency)}`}</span>
            </div>
            {!prefill?.symbol && !editing && <button type="button" className="link" onClick={() => { setSymbol(null); setQuote(null); }}>Change</button>}
          </div>
          <Segmented value={type} onChange={setType} options={[
            { value: "buy", label: "Buy" }, { value: "sell", label: "Sell" },
            { value: "transfer_in", label: "Transfer in" }, { value: "transfer_out", label: "Transfer out" },
          ]} />
          {isTransfer && <p className="hint">Transfers move units without a trade, e.g. from another broker or staking rewards. Set price to what you originally paid per unit (or 0 for rewards).</p>}
          <div className="grid2">
            <label>Quantity<input inputMode="decimal" required value={f.quantity} onChange={(e) => setF({ ...f, quantity: e.target.value.replace(",", ".") })} placeholder="0.00" /></label>
            <label>{isTransfer ? "Cost per unit" : "Price per unit"}
              <div className="input-suffix">
                <input inputMode="decimal" required value={f.price} onChange={(e) => setF({ ...f, price: e.target.value.replace(",", ".") })} />
                <select value={f.currency} onChange={(e) => setF({ ...f, currency: e.target.value })}>
                  {currencies.map((c) => <option key={c}>{c}</option>)}
                </select>
              </div>
            </label>
            {!isTransfer && <label>Fee<input inputMode="decimal" value={f.fee} onChange={(e) => setF({ ...f, fee: e.target.value.replace(",", ".") })} placeholder="0.00" /></label>}
            <label>Date<input type="datetime-local" value={f.date} max={toLocalInput(Date.now() + 60_000)} onChange={(e) => setF({ ...f, date: e.target.value })} required /></label>
          </div>
          <div className="grid2">
            <label>Broker
              <input list="broker-list" value={f.broker} maxLength={40} onChange={(e) => setF({ ...f, broker: e.target.value })} placeholder="e.g. Saxo, Bolero" />
              <datalist id="broker-list">{[...new Set([...brokers, ...COMMON_BROKERS])].map((b) => <option key={b} value={b} />)}</datalist>
            </label>
            <label>Note<input value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Optional" /></label>
          </div>
          {showCashToggle && (
            <label className="check">
              <input type="checkbox" checked={cashAdjust} onChange={(e) => setCashAdjust(e.target.checked)} />
              {type === "buy" ? "Take" : "Add"} {Number.isFinite(total) && total > 0 ? money(total, f.currency, { decimals: 2 }) : "the amount"} {type === "buy" ? "from" : "to"} {brokerName} {f.currency} cash
              <span className="muted"> (now {money(cashRow!.amount, cashRow!.currency, { decimals: 2 })})</span>
            </label>
          )}
          {Number.isFinite(total) && total > 0 && !isTransfer && (
            <div className="total-line"><span>{type === "buy" ? "Total cost" : "Proceeds"}</span><b>{money(total, f.currency, { decimals: 2 })}</b></div>
          )}
          <button className="primary big" disabled={busy}>{busy && <Spinner />} {editing ? "Save changes" : `Save ${type.replace("_", " ")}`}</button>
          {editing && <button type="button" className="secondary big danger-text" disabled={busy} onClick={del}>Delete transaction</button>}
          <ErrorNote error={err} />
        </form>
      )}
    </Sheet>
  );
}
