// Quant tab: the desk (signals for starred assets), a deep per-asset analysis, and agents.
import { Agents } from "../Agents";
import { QuantDesk } from "../QuantDesk";
import { useApp } from "../../context";
import { Analysis } from "./Analysis";

export const QUANT_SECTIONS = [
  { id: "desk", label: "Desk" },
  { id: "analysis", label: "Analysis" },
  { id: "agents", label: "Agents" },
] as const;
export type QuantSection = (typeof QUANT_SECTIONS)[number]["id"];

export function QuantLab({ section, symbol }: { section: QuantSection; symbol?: string }) {
  const { navigate } = useApp();
  return (
    <div className="page quant-lab">
      <header className="page-head"><h1>Quant</h1><span className="muted small hide-mobile">Computed from past prices · not financial advice</span></header>
      <nav className="ql-tabs" aria-label="Quant sections">
        {QUANT_SECTIONS.map((s) => (
          <button key={s.id} className={section === s.id ? "on" : ""} aria-current={section === s.id ? "page" : undefined} onClick={() => navigate(`quant/${s.id}`)}>{s.label}</button>
        ))}
      </nav>
      {section === "desk" ? <QuantDesk /> : section === "analysis" ? <Analysis symbol={symbol} key={symbol ?? ""} /> : <Agents embedded />}
    </div>
  );
}
