const CACHE_NAME = "daycue-shell-v21";
const SHELL_ASSETS = [
  "./",
  "./index.html",
  "./app.css",
  "./app.js",
  "./config.js",
  "./selection.js",
  "./day-store.js",
  "./youtube-feed.js",
  "./app.webmanifest",
  "./assets/apple-touch-icon.png",
  "./assets/icon-192.png",
  "./assets/icon-512.png",
  "./assets/daycue-logo.png",
  "./assets/fonts/geist-latin.woff2",
  "./assets/fonts/dm-sans-latin.woff2",
  "./assets/fonts/outfit-latin.woff2"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      // Einzeln und fehlertolerant: Fehlt eine Datei, soll nicht der ganze Service Worker scheitern
      // (cache.addAll bricht sonst bei einem einzigen 404 komplett ab).
      .then((cache) => Promise.allSettled(SHELL_ASSETS.map((asset) => cache.add(asset))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    ).then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;

  // Network-First, aber am HTTP-Cache vorbei ("no-cache" fragt den Server immer nach Änderungen).
  // GitHub Pages liefert sonst bis zu 10 Minuten alte Dateien aus, und Updates kämen verspätet an.
  event.respondWith(
    fetch(req, { cache: "no-cache" })
      .then((networkRes) => {
        if (networkRes && networkRes.ok && networkRes.type === "basic") {
          const copy = networkRes.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(req, copy));
        }
        return networkRes;
      })
      .catch(async () => {
        const cached = await caches.match(req);
        if (cached) return cached;
        if (req.mode === "navigate") return caches.match("./index.html");
        return Response.error();
      })
  );
});
