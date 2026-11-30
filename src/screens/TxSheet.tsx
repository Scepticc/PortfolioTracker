import { useEffect, useState } from "react";
import { api, type Quote, type TxType } from "../api";
import { useApp } from "../context";
import type { TxPrefill } from "../context";
import { money, priceDecimals, ticker } from "../format";
import { AssetSearch } from "../components/AssetSearch";
import { AssetIcon, ErrorNote, Segmented, Sheet, Spinner } from "../components/ui";

const toLocalInput = (t: number) => {
  const d = new Date(t);
  d.setMinutes(d.getMinutes() - d.getTimezoneOffset());
  return d.toISOString().slice(0, 16);
};

export function TxSheet({ prefill, onClose }: { prefill: TxPrefill | null; onClose: () => void }) {
  const { bump } = useApp();
  const [symbol, setSymbol] = useState<string | null>(null);
  const [quote, setQuote] = useState<Quote | null>(null);
  const [type, setType] = useState<TxType>("buy");
  const [f, setF] = useState({ quantity: "", price: "", fee: "", currency: "USD", date: toLocalInput(Date.now()), note: "" });
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<unknown>(null);

  useEffect(() => {
    if (!prefill) return;
    setSymbol(prefill.symbol ?? null);
    setType(prefill.type ?? "buy");
    setF({ quantity: "", price: "", fee: "", currency: "USD", date: toLocalInput(Date.now()), note: "" });
    setErr(null);
    setQuote(null);
  }, [prefill]);

  useEffect(() => {
    if (!symbol) return;
    api.asset(symbol).then((d) => {
      setQuote(d.quote);
      setF((x) => ({ ...x, currency: d.quote.currency, price: d.quote.price.toFixed(priceDecimals(d.quote.price)) }));
    }).catch(setErr);
  }, [symbol]);

  const isTransfer = type.startsWith("transfer");
  const total = Number(f.quantity) * Number(f.price) + (type === "buy" ? 1 : -1) * Number(f.fee || 0);
  const currencies = [...new Set([quote?.currency ?? "USD", "USD", "EUR"])];

  const submit = async () => {
    if (!symbol) return;
    setBusy(true); setErr(null);
    try {
      await api.addTx({
        symbol, type,
        quantity: Number(f.quantity), price: Number(f.price || 0), fee: Number(f.fee || 0),
        currency: f.currency, date: new Date(f.date).getTime(), note: f.note || undefined,
      });
      bump();
      onClose();
    } catch (e) { setErr(e); } finally { setBusy(false); }
  };

  return (
    <Sheet open={!!prefill} onClose={onClose} title="New transaction">
      {!symbol ? (
        <AssetSearch autoFocus onPick={(r) => setSymbol(r.symbol)} />
      ) : (
        <form className="stack" onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <div className="row picked">
            <AssetIcon symbol={symbol} />
            <div className="row-main">
              <b>{quote?.name ?? ticker(symbol)}</b>
              <span className="muted">{ticker(symbol)} {quote && `· now ${money(quote.price, quote.currency)}`}</span>
            </div>
            {!prefill?.symbol && <button type="button" className="link" onClick={() => { setSymbol(null); setQuote(null); }}>Change</button>}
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
            <label>Date<input type="datetime-local" value={f.date} max={toLocalInput(Date.now())} onChange={(e) => setF({ ...f, date: e.target.value })} required /></label>
          </div>
          <label>Note<input value={f.note} maxLength={200} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="Optional" /></label>
          {Number.isFinite(total) && total > 0 && !isTransfer && (
            <div className="total-line"><span>{type === "buy" ? "Total cost" : "Proceeds"}</span><b>{money(total, f.currency, { decimals: 2 })}</b></div>
          )}
          <button className="primary big" disabled={busy}>{busy && <Spinner />} Save {type.replace("_", " ")}</button>
          <ErrorNote error={err} />
        </form>
      )}
    </Sheet>
  );
}
