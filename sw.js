const CACHE_NAME = "macroscale-v22";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./i18n.js",
  "./db.js",
  "./barcode.js",
  "./driveSync.js",
  "./gemini.js",
  "./app.js",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png",
  "./images/recipes/makaronilada.jpg",
  "./images/recipes/lingonkvarg.jpg",
  "./images/recipes/lins_kycklinggryta.jpg",
  "./images/recipes/ranch_quinoa_rotfrukter.jpg",
  "./images/recipes/tomatsoppa_grynost.jpg",
  "./images/recipes/kottfarslimpa_rotfrukter.jpg",
  "./images/recipes/lasagne.jpg",
  "./images/recipes/proteinkvarg_bar.jpg"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) => cache.addAll(APP_SHELL))
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  // Never intercept or cache external APIs / CDNs
  if (
    url.hostname.includes("generativelanguage.googleapis.com") ||
    url.hostname.includes("openfoodfacts.org") ||
    url.hostname.includes("cdn.jsdelivr.net") ||
    url.hostname.includes("accounts.google.com") ||
    url.hostname.includes("www.googleapis.com")
  ) {
    return;
  }

  if (event.request.method !== "GET") {
    return;
  }

  event.respondWith(
    fetch(event.request)
      .then((response) => {
        if (response && response.status === 200 && url.origin === self.location.origin) {
          const copy = response.clone();
          caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
        }
        return response;
      })
      .catch(() => caches.match(event.request).then((cached) => cached || caches.match("./index.html")))
  );
});
