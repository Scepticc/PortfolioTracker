import { useCallback, useEffect, useRef, useState, type PointerEvent, type MouseEvent, type ReactNode } from "react";
import { Spinner } from "./ui";

/**
 * iOS-style PIN pad, tuned for fast typing:
 * - digits register on pointer-down (finger touches), not on release
 * - `touch-action: manipulation` (CSS) stops Safari waiting for a double-tap zoom
 * - the PIN lives in a ref so rapid taps never read a stale value
 * - submits the instant the last digit is entered
 */
export function PinPad({ length, onSubmit, extraKey, busy, error, shake }: {
  length?: number;
  onSubmit: (pin: string) => void | Promise<void>;
  extraKey?: { label: string; icon: ReactNode; onClick: () => void };
  busy?: boolean;
  error?: string | null;
  shake?: number;
}) {
  const pinRef = useRef("");
  const [pin, setPinState] = useState("");
  const set = useCallback((v: string) => { pinRef.current = v; setPinState(v); }, []);
  const max = length ?? 8;
  const busyRef = useRef(busy);
  busyRef.current = busy;

  useEffect(() => { if (shake) set(""); }, [shake, set]);

  const press = useCallback((d: string) => {
    if (busyRef.current) return;
    const p = pinRef.current;
    if (p.length >= max) return;
    const next = p + d;
    set(next);
    if (length && next.length === length) onSubmit(next);
  }, [max, length, onSubmit, set]);
  const back = useCallback(() => set(pinRef.current.slice(0, -1)), [set]);
  const done = useCallback(() => { if (pinRef.current.length >= 4) onSubmit(pinRef.current); }, [onSubmit]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (/^\d$/.test(e.key)) press(e.key);
      else if (e.key === "Backspace") back();
      else if (e.key === "Enter" && !length) done();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [press, back, done, length]);

  // Fire on touch-down; keep onClick only for keyboard activation (detail === 0) so nothing fires twice.
  const fast = (fn: () => void) => ({
    onPointerDown: (e: PointerEvent) => { if (e.button === 0) { e.preventDefault(); fn(); } },
    onClick: (e: MouseEvent) => { if (e.detail === 0) fn(); },
  });

  const dots = length ?? Math.max(4, pin.length);
  return (
    <div className="pinpad">
      <div className={`pin-dots ${shake ? "shake" : ""}`} key={shake} aria-label={`${pin.length} digits entered`} role="status">
        {Array.from({ length: dots }, (_, i) => <span key={i} className={i < pin.length ? "on" : ""} />)}
      </div>
      <div className="pin-msg" aria-live="polite">{busy ? <Spinner /> : error ?? " "}</div>
      <div className="pin-keys">
        {["1", "2", "3", "4", "5", "6", "7", "8", "9"].map((d) => (
          <button key={d} type="button" className="pin-key" aria-label={d} {...fast(() => press(d))}>{d}</button>
        ))}
        {extraKey ? (
          <button type="button" className="pin-key fn" aria-label={extraKey.label} onClick={extraKey.onClick}>{extraKey.icon}</button>
        ) : <span />}
        <button type="button" className="pin-key" aria-label="0" {...fast(() => press("0"))}>0</button>
        {!length && pin.length >= 4 ? (
          <button type="button" className="pin-key fn" aria-label="Done" {...fast(done)}>✓</button>
        ) : (
          <button type="button" className="pin-key fn" aria-label="Delete" disabled={!pin} {...fast(back)}>⌫</button>
        )}
      </div>
    </div>
  );
}
