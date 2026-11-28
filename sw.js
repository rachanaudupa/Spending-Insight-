// Service worker: makes the app work with no internet, and refuses to let
// the page reach any other website.
//
// - The app's own files are stored on the phone at install time and served
//   from there (so it opens in Airplane Mode).
// - Any request to another site is blocked here, on top of the page's own
//   security policy.
// - When online, it quietly checks for a newer version of the app's code
//   (code only; your data is never sent anywhere).

const VERSION = "v23";
const CACHE = `spending-insights-${VERSION}`;
const APP_FILES = [
  "./",
  "./index.html",
  "./manifest.webmanifest",
  "./css/style.css",
  "./js/app.js",
  "./js/crypto.js",
  "./js/store.js",
  "./js/vault.js",
  "./js/csv.js",
  "./js/importers.js",
  "./js/transfers.js",
  "./js/categories.js",
  "./js/insights.js",
  "./js/pdf.js",
  "./js/bio.js",
  "./vendor/pdfjs/pdf.min.mjs",
  "./vendor/pdfjs/pdf.worker.min.mjs",
  "./icons/icon-180.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
];

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(CACHE).then((c) => c.addAll(APP_FILES)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil((async () => {
    for (const key of await caches.keys()) if (key !== CACHE) await caches.delete(key);
    await self.clients.claim();
  })());
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);
  if (url.origin !== self.location.origin || event.request.method !== "GET") {
    event.respondWith(Response.error());
    return;
  }
  event.respondWith((async () => {
    const cached = await caches.match(event.request, { ignoreSearch: true });
    if (cached) return cached;
    if (event.request.mode === "navigate") {
      const shell = await caches.match("./index.html");
      if (shell) return shell;
    }
    return fetch(event.request);
  })());
});
