/* Winala service worker — small on purpose.
 * - Static build assets: cache-first (they are content-hashed).
 * - Pages: network-first with a short timeout, then the last cached copy,
 *   then /offline. Lets a user on a dropping 3G link reopen what they saw.
 *   A response that arrives after the timeout still updates the cache, so
 *   the next opening is not stuck on the same old page.
 * - An explicit pull-to-refresh is different: the person asked for the new
 *   version, so we wait for the network (no timeout, no HTTP cache) and only
 *   fall back to the cache if the network actually fails.
 * - Never touches POST (server actions, payments) or Next's RSC fetches,
 *   which Next.js retries itself (experimental.useOffline).
 */
const VERSION = "winala-v3";
const STATIC = `${VERSION}-static`;
const PAGES = `${VERSION}-pages`;
// Works at the domain root and under a sub-path (GitHub Pages test build).
const BASE = new URL(self.registration.scope).pathname.replace(/\/$/, "");
const OFFLINE = new URL(self.location.href).searchParams.get("offline") || `${BASE}/offline`;
const PRECACHE = [OFFLINE, `${BASE}/icon-192.png`, `${BASE}/manifest.webmanifest`];

let explicitRefreshUntil = 0;
self.addEventListener("message", (event) => {
  if (event.data && event.data.type === "WINALA_EXPLICIT_REFRESH") {
    explicitRefreshUntil = Date.now() + 15000;
  }
});

self.addEventListener("install", (event) => {
  event.waitUntil(caches.open(PAGES).then((c) => c.addAll(PRECACHE)).then(() => self.skipWaiting()));
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) => Promise.all(keys.filter((k) => !k.startsWith(VERSION)).map((k) => caches.delete(k))))
      .then(() => self.clients.claim()),
  );
});

function timeout(ms) {
  return new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), ms));
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (req.headers.get("RSC") === "1" || url.searchParams.has("_rsc")) return;

  if (url.pathname.includes("/_next/static/") || /\.(png|svg|ico|woff2)$/.test(url.pathname)) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ||
          fetch(req).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              caches.open(STATIC).then((c) => c.put(req, copy));
            }
            return res;
          }),
      ),
    );
    return;
  }

  if (req.mode === "navigate") {
    const explicit = Date.now() < explicitRefreshUntil;
    if (explicit) explicitRefreshUntil = 0;
    // Explicit: bypass the HTTP cache too, the host may hold HTML for minutes.
    const network = (explicit
      ? fetch(req.url, { cache: "no-store", credentials: "same-origin" })
      : fetch(req)
    ).then((res) => {
      if (res.ok) {
        const copy = res.clone();
        caches.open(PAGES).then((c) => c.put(req, copy));
      }
      return res;
    });
    // Even when the timeout wins below, let the late response land in cache.
    event.waitUntil(network.catch(() => {}));
    const fallback = () => caches.match(req).then((hit) => hit || caches.match(OFFLINE));
    event.respondWith(
      explicit ? network.catch(fallback) : Promise.race([network, timeout(6000)]).catch(fallback),
    );
  }
});
