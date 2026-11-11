/* VehicleVault service worker — offline support.
 * Network-first with cache fallback for same-origin files, so new deploys to
 * GitHub Pages show up on the next load while the app still works offline.
 * The GitHub API (your private DB) passes straight through and is never cached.
 * The one other cross-origin host is the jsDelivr CDN serving the text-reading
 * (OCR) engine: those files are version-pinned and never change, so they are
 * kept after first use, which lets scans be read offline too. */
const OCR_CACHE = "vehiclevault-ocr-v1";
const OCR_HOST = "cdn.jsdelivr.net";
const CACHE_NAME = "vehiclevault-cache-v5";
const APP_ASSETS = [
  "./",
  "./index.html",
  "./styles.css",
  "./manifest.webmanifest",
  "./js/app.js",
  "./js/storage.js",
  "./js/github-sync.js",
  "./js/vehicles.js",
  "./js/maintenance.js",
  "./js/reminders.js",
  "./js/expenses.js",
  "./js/documents.js",
  "./js/scanner.js",
  "./js/ocr.js",
  "./js/receipt-parser.js",
  "./js/dashboard.js",
  "./js/export.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png"
];

self.addEventListener("install", event => {
  event.waitUntil(
    caches.open(CACHE_NAME)
      .then(cache => cache.addAll(APP_ASSETS.map(url => new Request(url, { cache: "reload" }))))
      .then(() => self.skipWaiting())
  );
});

self.addEventListener("activate", event => {
  event.waitUntil(
    caches.keys()
      .then(keys => Promise.all(keys.filter(k => k !== CACHE_NAME && k !== OCR_CACHE).map(k => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

self.addEventListener("fetch", event => {
  if (event.request.method !== "GET") return;
  const url = new URL(event.request.url);
  if (url.hostname === OCR_HOST) {
    // Cache-first. Fetched with CORS (the CDN allows it) so the stored copy is
    // a normal, verifiable response rather than an opaque one.
    event.respondWith(
      caches.open(OCR_CACHE).then(cache => cache.match(url.href).then(cached => cached ||
        fetch(url.href, { mode: "cors", credentials: "omit" }).then(response => {
          if (response.ok) cache.put(url.href, response.clone()).catch(() => {});
          return response;
        })))
    );
    return;
  }
  if (url.origin !== location.origin) return;
  event.respondWith(
    fetch(event.request)
      .then(response => {
        if (response.ok) { // never cache error pages over good copies
          const copy = response.clone();
          caches.open(CACHE_NAME).then(cache => cache.put(event.request, copy)).catch(() => {});
        }
        return response;
      })
      .catch(() => caches.match(event.request, { ignoreSearch: true })
        .then(cached => cached || (event.request.mode === "navigate" ? caches.match("./index.html") : undefined)))
  );
});
