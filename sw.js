// Copyright (c) 2026 Daniel Granström. All rights reserved.
const CACHE_NAME = "macroscale-v55";
const IMG_CACHE_NAME = "macroscale-img-cache-v1";
const FONT_CACHE_NAME = "macroscale-font-cache-v1";
const APP_SHELL = [
  "./",
  "./index.html",
  "./styles.css",
  "./i18n.js",
  "./db.js",
  "./foodMedia.js",
  "./barcode.js",
  "./driveSync.js",
  "./gemini.js",
  "./app.js",
  "./picadeli.json",
  "./manifest.json",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/apple-touch-icon.png"
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches.open(CACHE_NAME).then((cache) =>
      cache.addAll(APP_SHELL.map((u) => new Request(u, { cache: "reload" })))
    )
  );
  self.skipWaiting();
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys().then((keys) =>
      Promise.all(
        keys
          .filter((k) => k !== CACHE_NAME && k !== IMG_CACHE_NAME && k !== FONT_CACHE_NAME)
          .map((k) => caches.delete(k))
      )
    )
  );
  self.clients.claim();
});

self.addEventListener("fetch", (event) => {
  const url = new URL(event.request.url);

  if (event.request.method !== "GET") {
    return;
  }

  // Persistent cache-first strategy for product thumbnails (Open Food Facts & Picadeli)
  const isProductImage =
    url.hostname === "images.openfoodfacts.org" ||
    (url.hostname === "www.picadeli.fi" && url.pathname.includes("/sites/default/files/"));
  const isFontAsset =
    url.hostname === "fonts.googleapis.com" ||
    url.hostname === "fonts.gstatic.com";
  if (isProductImage || isFontAsset) {
    const cacheTarget = isFontAsset ? FONT_CACHE_NAME : IMG_CACHE_NAME;
    event.respondWith(
      caches.open(cacheTarget).then((cache) =>
        cache.match(event.request).then((cached) => {
          if (cached) return cached;
          return fetch(event.request).then((response) => {
            if (response && (response.ok || response.type === "opaque")) {
              cache.put(event.request, response.clone());
            }
            return response;
          });
        })
      )
    );
    return;
  }

  // Never intercept or cache external APIs / CDNs or iOS .shortcut downloads
  if (
    url.pathname.endsWith(".shortcut") ||
    url.hostname.includes("generativelanguage.googleapis.com") ||
    url.hostname.includes("openfoodfacts.org") ||
    url.hostname.includes("cdn.jsdelivr.net") ||
    url.hostname.includes("accounts.google.com") ||
    url.hostname.includes("www.googleapis.com")
  ) {
    return;
  }

  event.respondWith(
    caches.match(event.request).then((cached) => {
      const networkFetch = fetch(event.request)
        .then((response) => {
          if (response && response.status === 200 && url.origin === self.location.origin) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(event.request, copy));
          }
          return response;
        })
        .catch(() => null);
      if (cached) {
        event.waitUntil(networkFetch);
        return cached;
      }
      return networkFetch.then((res) => res || caches.match("./index.html"));
    })
  );
});
