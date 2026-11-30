// Quant Lab: one tab for the desk, screener, backtester, optimiser, risk and agents.
import { Agents } from "../Agents";
import { QuantDesk } from "../QuantDesk";
import { useApp } from "../../context";
import { Backtest } from "./Backtest";
import { Optimizer } from "./Optimizer";
import { Risk } from "./Risk";
import { Screener } from "./Screener";

export const QUANT_SECTIONS = [
  { id: "desk", label: "Desk" },
  { id: "screener", label: "Screener" },
  { id: "backtest", label: "Backtest" },
  { id: "optimizer", label: "Optimizer" },
  { id: "risk", label: "Risk" },
  { id: "agents", label: "Agents" },
] as const;
export type QuantSection = (typeof QUANT_SECTIONS)[number]["id"];

export function QuantLab({ section }: { section: QuantSection }) {
  const { navigate } = useApp();
  return (
    <div className="page quant-lab">
      <header className="page-head"><h1>Quant</h1><span className="muted small hide-mobile">Computed on your device · not financial advice</span></header>
      <nav className="ql-tabs" aria-label="Quant sections">
        {QUANT_SECTIONS.map((s) => (
          <button key={s.id} className={section === s.id ? "on" : ""} aria-current={section === s.id ? "page" : undefined} onClick={() => navigate(`quant/${s.id}`)}>{s.label}</button>
        ))}
      </nav>
      {section === "desk" ? <QuantDesk />
        : section === "screener" ? <Screener />
        : section === "backtest" ? <Backtest />
        : section === "optimizer" ? <Optimizer />
        : section === "risk" ? <Risk />
        : <Agents embedded />}
    </div>
  );
}
