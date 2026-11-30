import { useCallback, useEffect, useState, type ReactNode } from "react";
import { Spinner } from "./ui";

/**
 * iOS-style PIN pad. Submits automatically when `length` digits are entered
 * (or with the ✓ key when length is unknown). Digits can also be typed on a keyboard.
 */
export function PinPad({ length, onSubmit, extraKey, busy, error, shake }: {
  length?: number;
  onSubmit: (pin: string) => void | Promise<void>;
  extraKey?: { label: string; icon: ReactNode; onClick: () => void };
  busy?: boolean;
  error?: string | null;
  shake?: number;
}) {
  const [pin, setPin] = useState("");
  const max = length ?? 8;

  useEffect(() => { if (shake) setPin(""); }, [shake]);

  const press = useCallback((d: string) => {
    if (busy) return;
    setPin((p) => {
      if (p.length >= max) return p;
      const next = p + d;
      if (length && next.length === length) setTimeout(() => onSubmit(next), 60);
      return next;
    });
  }, [busy, max, length, onSubmit]);
  const back = useCallback(() => setPin((p) => p.slice(0, -1)), []);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") back();
      else if (e.key === "Enter" && !length && pin.length >= 4) onSubmit(pin);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press, back, length, pin, onSubmit]);

  const dots = length ?? Math.max(4, pin.length);
  return (
    <div className="pinpad">
      <div className={`pin-dots ${shake ? "shake" : ""}`} key={shake} aria-label={`${pin.length} digits entered`} role="status">
        {Array.from({ length: dots }, (_, i) => <span key={i} className={i < pin.length ? "on" : ""} />)}
      </div>
      <div className="pin-msg" aria-live="polite">{busy ? <Spinner /> : error ?? " "}</div>
      <div className="pin-keys">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" className="pin-key" onClick={() => press(d)} aria-label={d}>{d}</button>
        ))}
        {extraKey ? (
          <button type="button" className="pin-key fn" onClick={extraKey.onClick} aria-label={extraKey.label}>{extraKey.icon}</button>
        ) : <span />}
        <button type="button" className="pin-key" onClick={() => press("0")} aria-label="0">0</button>
        {!length && pin.length >= 4 ? (
          <button type="button" className="pin-key fn" onClick={() => onSubmit(pin)} aria-label="Done">✓</button>
        ) : (
          <button type="button" className="pin-key fn" onClick={back} aria-label="Delete" disabled={!pin}>⌫</button>
        )}
      </div>
    </div>
  );
}
