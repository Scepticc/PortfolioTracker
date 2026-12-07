// Quant tab: the chart terminal (watchlist, chart with indicators, trade plan) and agents.
import { Agents } from "../Agents";
import { useApp } from "../../context";
import { Terminal } from "./Terminal";
import { Calendar } from "./Calendar";

export const QUANT_SECTIONS = [
  { id: "watchlist", label: "Watchlist" },
  { id: "calendar", label: "Calendar" },
  { id: "agents", label: "Agents" },
] as const;
export type QuantSection = (typeof QUANT_SECTIONS)[number]["id"];

export function QuantLab({ section, symbol }: { section: QuantSection; symbol?: string }) {
  const { navigate } = useApp();
  const chartOpen = section === "watchlist" && !!symbol;
  return (
    <div className={`page quant-lab ${chartOpen ? "chart-open" : ""}`}>
      <header className="page-head ql-head">
        <h1>Quant</h1>
        <nav className="ql-tabs" aria-label="Quant sections">
          {QUANT_SECTIONS.map((s) => (
            <button key={s.id} className={section === s.id ? "on" : ""} aria-current={section === s.id ? "page" : undefined} onClick={() => navigate(`quant/${s.id}`)}>{s.label}</button>
          ))}
        </nav>
      </header>
      {section === "agents" ? <Agents embedded /> : section === "calendar" ? <Calendar /> : <Terminal symbol={symbol} />}
    </div>
  );
}
