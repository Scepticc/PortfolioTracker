import { useEffect, useRef, type ReactNode } from "react";
import { IClose } from "./Icons";
import { ticker } from "../format";

export function Segmented<T extends string>({ value, options, onChange, size = "md", className = "" }: {
  value: T; options: { value: T; label: ReactNode }[]; onChange: (v: T) => void; size?: "sm" | "md"; className?: string;
}) {
  return (
    <div className={`seg seg-${size} ${className}`} role="tablist">
      {options.map((o) => (
        <button key={o.value} role="tab" aria-selected={o.value === value} className={o.value === value ? "on" : ""} onClick={() => onChange(o.value)}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Sheet({ open, onClose, title, children, wide }: {
  open: boolean; onClose: () => void; title?: ReactNode; children: ReactNode; wide?: boolean;
}) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    ref.current?.querySelector<HTMLElement>("input,select,button.primary")?.focus();
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <div className="sheet-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`sheet ${wide ? "wide" : ""}`} ref={ref} role="dialog" aria-modal="true">
        <div className="sheet-grip" />
        <div className="sheet-head">
          <h2>{title}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><IClose /></button>
        </div>
        <div className="sheet-body">{children}</div>
      </div>
    </div>
  );
}

const TYPE_GLYPH: Record<string, string> = { BTC: "₿", ETH: "Ξ", XMR: "ɱ", SOL: "◎" };

export function AssetIcon({ symbol, size = 34 }: { symbol: string; size?: number }) {
  const t = ticker(symbol).split(".")[0];
  const glyph = TYPE_GLYPH[t] ?? t.slice(0, t.length > 3 ? 2 : 3);
  return (
    <span className="asset-icon" style={{ width: size, height: size, fontSize: glyph.length > 1 ? size * 0.3 : size * 0.5 }}>
      {glyph}
    </span>
  );
}

export function Badge({ tone, children }: { tone: "up" | "down" | "flat" | "warn" | "info"; children: ReactNode }) {
  return <span className={`badge badge-${tone}`}>{children}</span>;
}

export function Card({ children, className = "", title, action }: { children: ReactNode; className?: string; title?: ReactNode; action?: ReactNode }) {
  return (
    <section className={`card ${className}`}>
      {(title || action) && (
        <div className="card-head">
          <span className="label">{title}</span>
          {action}
        </div>
      )}
      {children}
    </section>
  );
}

export function Empty({ children }: { children: ReactNode }) {
  return <div className="empty">{children}</div>;
}

export function Spinner() {
  return <span className="spinner" aria-label="Loading" />;
}

export function ErrorNote({ error }: { error: unknown }) {
  if (!error) return null;
  return <div className="error-note">{error instanceof Error ? error.message : String(error)}</div>;
}
