// App colour themes: "black" (default) and "meridian" (the logo's deep green and mint).
export type Theme = "black" | "meridian";
const META: Record<Theme, string> = { black: "#000000", meridian: "#08090A" };

export function applyTheme(t: Theme) {
  const root = document.documentElement;
  if (t === "meridian") root.dataset.theme = "meridian"; else delete root.dataset.theme;
  document.querySelector('meta[name="theme-color"]')?.setAttribute("content", META[t]);
  try { localStorage.setItem("theme", t); } catch { /* storage blocked */ }
}
