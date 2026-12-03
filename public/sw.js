// Service worker: makes the app installable, caches the static shell for speed, and shows push
// notifications. API responses are never cached (they're private and must stay fresh).
//
// Safety rules (v4): only cache real, successful responses of the right type. A hashed asset that
// comes back as an HTML page (e.g. during a deploy) is never stored, and a bad entry is replaced.
const CACHE = "shell-v5";

self.addEventListener("install", (e) => {
  e.waitUntil(caches.open(CACHE).then((c) => c.addAll(["/icon.svg", "/manifest.webmanifest"])).catch(() => {}));
  self.skipWaiting();
});

self.addEventListener("activate", (e) => {
  // Drop every older cache, including any that stored a broken stylesheet.
  e.waitUntil(caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()));
});

const isGoodAsset = (url, res) => {
  if (!res || !res.ok || res.type === "opaque") return false;
  const ct = res.headers.get("Content-Type") || "";
  if (url.pathname.endsWith(".css")) return ct.includes("text/css");
  if (url.pathname.endsWith(".js")) return ct.includes("javascript");
  return !ct.includes("text/html");
};

self.addEventListener("fetch", (e) => {
  const url = new URL(e.request.url);
  if (e.request.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;

  if (e.request.mode === "navigate") {
    // Always try the network first so a new version is picked up immediately.
    e.respondWith(
      fetch(e.request)
        .then((res) => {
          if (res.ok) { const copy = res.clone(); caches.open(CACHE).then((c) => c.put("/", copy)); }
          return res;
        })
        .catch(() => caches.match("/").then((hit) => hit || Response.error())),
    );
    return;
  }

  if (url.pathname.startsWith("/assets/")) {
    e.respondWith((async () => {
      const cache = await caches.open(CACHE);
      const hit = await cache.match(e.request);
      if (hit && isGoodAsset(url, hit)) return hit;
      if (hit) await cache.delete(e.request); // repair a bad entry from an older version
      const res = await fetch(e.request);
      if (isGoodAsset(url, res)) cache.put(e.request, res.clone());
      return res;
    })());
  }
});

// ---- Push notifications (agent alerts) ----
self.addEventListener("push", (e) => {
  let msg = { title: "Meridian", body: "", url: "/" };
  try { msg = { ...msg, ...e.data.json() }; } catch { /* plain or empty payload */ }
  e.waitUntil(self.registration.showNotification(msg.title, {
    body: msg.body,
    icon: "/icon-192.png",
    badge: "/icon-192.png",
    tag: msg.tag,
    renotify: !!msg.tag,
    data: { url: msg.url || "/" },
  }));
});

self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const url = new URL(e.notification.data?.url || "/", self.location.origin).href;
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: "window", includeUncontrolled: true });
    for (const w of wins) {
      if (new URL(w.url).origin === self.location.origin) { await w.focus(); return w.navigate(url); }
    }
    return self.clients.openWindow(url);
  })());
});
