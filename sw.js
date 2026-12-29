const CACHE_NAME = "mymoney-shell-v19-" + self.registration.scope;

const APP_FILES = [
  "./",
  "./settings.html",
  "./css/device.css",
  "./js/boot.js",
  "./js/router.js",
  "./js/views.js",
  "./js/shell.js",
  "./js/security.js",
  "./js/passkeys.js",
  "./js/settings.js",
  "./js/pwa.js",
  "./js/privacy.js",
  "./icons/apple-touch-icon.png",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/maskable-512.png",
  "./icons/favicon.png",
  "./data.html",
  "./css/data.css",
  "./js/backup.js",
  "./js/history-files.js",
  "./js/spreadsheets.js",
  "./js/data.js",
  "./js/vendor/fflate.js",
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

const allowed = new Set(
  APP_FILES.map((path) => new URL(path, self.registration.scope).href),
);
self.addEventListener("install", (event) => {
  // A failed precache leaves the installed release and its cache untouched.
  event.waitUntil(
    caches
      .open(CACHE_NAME)
      .then((cache) =>
        cache.addAll(
          APP_FILES.map(
            (path) =>
              new Request(new URL(path, self.registration.scope), {
                cache: "reload",
              }),
          ),
        ),
      ),
  );
});
self.addEventListener("message", (event) => {
  if (
    event.data?.type === "ACTIVATE_UPDATE" &&
    event.source?.url.startsWith(self.registration.scope)
  ) {
    event.waitUntil(self.skipWaiting());
  }
});
self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      for (const name of await caches.keys()) {
        if (
          name !== CACHE_NAME &&
          name.startsWith("mymoney-shell-v") &&
          name.endsWith("-" + self.registration.scope)
        )
          await caches.delete(name);
        // Only delete older, unscoped MyMoney caches that served this app.
        if (/^mymoney-shell-v\d+$/.test(name)) {
          const legacy = await caches.open(name);
          if (
            await legacy.match(new URL("index.html", self.registration.scope))
          )
            await caches.delete(name);
        }
      }
      await self.clients.claim();
    })(),
  );
});
self.addEventListener("fetch", (event) => {
  const request = event.request;
  if (request.method !== "GET" || !allowed.has(request.url)) return;
  event.respondWith(
    (async () => {
      const cache = await caches.open(CACHE_NAME);
      const cached = await cache.match(request);
      if (cached) return cached;
      const response = await fetch(request);
      if (response.ok && response.type === "basic" && !response.redirected)
        await cache.put(request, response.clone()).catch(() => {});
      return response;
    })(),
  );
});
