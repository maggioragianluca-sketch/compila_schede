/* Service worker — cache dell'app per il funzionamento offline.
   Strategia: prova prima la rete (così gli aggiornamenti arrivano subito),
   in caso di offline serve la copia in cache. Aumentare CACHE_VERSION a ogni
   rilascio per invalidare le copie vecchie. */

const CACHE_VERSION = "compila-schede-v2";
const ASSETS = [
  "./",
  "./index.html",
  "./app.js?v=2",
  "./db.js?v=2",
  "./vendor/jszip.min.js",
  "./manifest.webmanifest",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches.open(CACHE_VERSION)
      .then((c) => c.addAll(ASSETS))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE_VERSION).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", (e) => {
  if (e.request.method !== "GET") return;
  e.respondWith(
    fetch(e.request)
      .then((resp) => {
        const copy = resp.clone();
        caches.open(CACHE_VERSION).then((c) => c.put(e.request, copy)).catch(() => {});
        return resp;
      })
      .catch(() => caches.match(e.request, { ignoreSearch: true })
        .then((m) => m || caches.match("./index.html")))
  );
});
