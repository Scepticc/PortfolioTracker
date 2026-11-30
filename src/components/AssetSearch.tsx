import { useEffect, useState } from "react";
import { api, type AssetType } from "../api";
import { ticker } from "../format";
import { AssetIcon, Spinner } from "./ui";
import { ISearch } from "./Icons";

export type Found = { symbol: string; name: string; type: AssetType; exchange: string };

export function AssetSearch({ onPick, placeholder = "Search stocks, ETFs, crypto", autoFocus }: {
  onPick: (r: Found) => void; placeholder?: string; autoFocus?: boolean;
}) {
  const [q, setQ] = useState("");
  const [res, setRes] = useState<Found[] | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (q.trim().length < 1) { setRes(null); return; }
    setBusy(true);
    const id = setTimeout(() => {
      api.search(q.trim()).then(setRes).catch(() => setRes([])).finally(() => setBusy(false));
    }, 250);
    return () => clearTimeout(id);
  }, [q]);

  return (
    <div className="asset-search">
      <label className="search">
        <ISearch size={16} />
        <input autoFocus={autoFocus} value={q} onChange={(e) => setQ(e.target.value)} placeholder={placeholder} autoComplete="off" autoCapitalize="characters" spellCheck={false} />
        {busy && <Spinner />}
      </label>
      {res && (
        <ul className="list search-results">
          {res.length === 0 && !busy && <li className="muted pad">No results. Try a ticker like AAPL, VWCE, BTC.</li>}
          {res.map((r) => (
            <li key={r.symbol} className="row clickable" onClick={() => { onPick(r); setQ(""); setRes(null); }}>
              <AssetIcon symbol={r.symbol} size={30} />
              <div className="row-main">
                <b>{r.name}</b>
                <span className="muted">{ticker(r.symbol)} · {r.exchange} · {r.type.toUpperCase()}</span>
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
