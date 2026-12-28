const CACHE_NAME = "mymoney-shell-v11";

const APP_FILES = [
  "./",
  "./js/ledger.js",
  "./goals.html",
  "./js/goals.js",
  "./js/savings.js",
  "./css/goals.css",
  "./js/recurring.js",
  "./js/schedules.js",
  "./js/vendor/dexie.mjs",
  "./index.html",
  "./manifest.json",
  "./css/style.css",
  "./css/glass.css",
  "./icons/navigation.svg",
  "./js/app.js",
  "./js/db.js",
  "./icons/icon.svg",
  "./accounts.html",
  "./css/accounts.css",
  "./js/accounts.js",
  "./transactions.html",
  "./css/transactions.css",
  "./js/transactions.js",
  "./analytics.html",
  "./css/analytics.css",
  "./js/analytics.js",
  "./categories.html",
  "./css/categories.css",
  "./js/categories.js",
];

self.addEventListener("install", (event) => {
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) => cache.addAll(APP_FILES))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter(
              (key) => key.startsWith("mymoney-shell-") && key !== CACHE_NAME,
            )
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (event) => {
  const request = event.request;

  if (request.method !== "GET") return;

  const url = new URL(request.url);

  if (url.origin !== self.location.origin) return;
  event.respondWith(
    caches.match(request, { ignoreSearch: true }).then((cached) => {
      return (
        cached ||
        fetch(request).then((response) => {
          if (response.ok) {
            const copy = response.clone();
            caches.open(CACHE_NAME).then((cache) => cache.put(request, copy));
          }
          return response;
        })
      );
    }),
  );
});
