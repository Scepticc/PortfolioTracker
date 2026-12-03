// Paint the saved colour theme before React starts (also on the lock screen).
try { const t = localStorage.getItem("theme"); if (t === "meridian") document.documentElement.dataset.theme = t; } catch { /* storage blocked */ }
import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import App from "./App";
import "./styles.css";

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);

/**
 * Self-repair: if the stylesheet didn't load (e.g. a stale cached copy after a deploy),
 * clear the offline cache and service worker, then reload once.
 */
function stylesLoaded() {
  return getComputedStyle(document.documentElement).getPropertyValue("--bg").trim() !== "";
}
async function repair() {
  try {
    if (sessionStorage.getItem("vantage-repair") === "1") return; // only try once per session
    sessionStorage.setItem("vantage-repair", "1");
  } catch { /* storage unavailable: still try */ }
  try {
    const regs = (await navigator.serviceWorker?.getRegistrations?.()) ?? [];
    await Promise.all(regs.map((r) => r.unregister()));
    const keys = (await caches?.keys?.()) ?? [];
    await Promise.all(keys.map((k) => caches.delete(k)));
  } catch { /* best effort */ }
  location.reload();
}
window.addEventListener("load", () => {
  setTimeout(() => {
    if (!stylesLoaded()) repair();
    else { try { sessionStorage.removeItem("vantage-repair"); } catch { /* ignore */ } }
  }, 300);
});

if ("serviceWorker" in navigator && import.meta.env.PROD) {
  // `updateViaCache: "none"` makes the browser always check for a new service worker.
  navigator.serviceWorker.register("/sw.js", { updateViaCache: "none" }).then((r) => r.update()).catch(() => {});
}
