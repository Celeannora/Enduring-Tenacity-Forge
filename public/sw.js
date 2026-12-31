const CACHE_NAME = "mtg-builder-v5";
const PRECACHE = ["/", "/manifest.webmanifest", "/fonts/Inter.woff2", "/fonts/Cinzel.woff2", "/icons/mark-96.png"];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(PRECACHE))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  const url = new URL(request.url);

  // Always prefer the live app shell for navigations. This prevents an older
  // cached Vite production index from serving stale hashed JS on localhost and
  // producing a blank page after development restarts.
  if (request.mode === "navigate") {
    event.respondWith(
      fetch(request)
        .then((res) => {
          const clone = res.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(request, clone));
          return res;
        })
        .catch(() => caches.match(request).then((cached) => cached ?? caches.match("/")))
    );
    return;
  }

  // Network-first for Scryfall API calls
  if (url.hostname.includes("scryfall.com")) {
    event.respondWith(
      fetch(request)
        .then((res) => { const clone = res.clone(); caches.open(CACHE_NAME).then((c) => c.put(request, clone)); return res; })
        .catch(() => caches.match(request))
    );
    return;
  }

  // Never cache anything outside this app, in particular the local Forge bridge:
  // its session token changes on every launch, and a cached copy makes every
  // test fail with "wrong bearer token" after the app is restarted.
  if (url.origin !== self.location.origin) return;

  // Cache-first for static assets
  event.respondWith(
    caches.match(request).then((cached) =>
      cached ?? fetch(request).then((res) => {
        const clone = res.clone();
        caches.open(CACHE_NAME).then((c) => c.put(request, clone));
        return res;
      })
    )
  );
});
