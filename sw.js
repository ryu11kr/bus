/* 버스첩 Service Worker — networkFirst for shell/JS/CSS to prevent version mismatch */
importScripts("./sw.config.js");

const FALLBACK_CACHE_PREFIX = typeof CACHE_PREFIX === "string" && CACHE_PREFIX ? CACHE_PREFIX : "bus-timetable";
const VERSION_URL = "./version.json";

const PRECACHE_ASSETS = [
  "./",
  "./index.html",
  "./offline.html",
  "./css/styles.css",
  "./js/stop-photos.js",
  "./js/bus-routes.js",
  "./js/bus-local-store.js",
  "./js/modal.js",
  "./js/app-updater.js",
  "./js/photo-processor.js",
  "./js/photo-viewer.js",
  "./js/stop-store.js",
  "./js/link-share.js",
  "./js/app.js",
  "./js/bus-pwa-install.js",
  "./js/cloud-sync.js",
  "./js/cloud-sync-data.js",
  "./js/cloud-share.js",
  "./cloud-sync.config.json",
  "./version.json",
  "./manifest.webmanifest",
  "./pwa.config.json",
  "./sw.config.js",
  "./icons/icon-192.png",
  "./icons/icon-512.png",
  "./icons/icon-maskable-512.png",
];

let cachedName = null;

async function resolveCacheName(forceRefresh = false) {
  if (cachedName && !forceRefresh) return cachedName;
  if (!forceRefresh) {
    // SW가 깨어날 때마다 version.json 을 다시 받지 않도록 기존 캐시 키(가장 높은 빌드)를 우선 사용 (CDN 요청 절감)
    const existing = (await caches.keys())
      .filter((k) => k.startsWith(`${FALLBACK_CACHE_PREFIX}-`))
      .sort((a, b) => {
        const na = parseInt(a.split("-").pop() || "0", 10);
        const nb = parseInt(b.split("-").pop() || "0", 10);
        return nb - na;
      });
    if (existing[0]) {
      cachedName = existing[0];
      return cachedName;
    }
  }
  try {
    const res = await fetch(`${VERSION_URL}?t=${Date.now()}`, { cache: "no-store" });
    if (res.ok) {
      const data = await res.json();
      if (data && typeof data.cacheName === "string" && data.cacheName.trim()) {
        cachedName = data.cacheName.trim();
        return cachedName;
      }
      if (data && Number.isFinite(Number(data.build))) {
        cachedName = `${FALLBACK_CACHE_PREFIX}-${Number(data.build)}`;
        return cachedName;
      }
    }
  } catch {
    // Fall back to highest existing cache key
  }
  const keys = await caches.keys();
  const matched = keys
    .filter((k) => k.startsWith(`${FALLBACK_CACHE_PREFIX}-`))
    .sort((a, b) => {
      const na = parseInt(a.split("-").pop() || "0", 10);
      const nb = parseInt(b.split("-").pop() || "0", 10);
      return nb - na;
    });
  cachedName = matched[0] || `${FALLBACK_CACHE_PREFIX}-shell`;
  return cachedName;
}

self.addEventListener("install", (event) => {
  event.waitUntil(
    (async () => {
      const name = await resolveCacheName(true);
      const cache = await caches.open(name);
      await Promise.allSettled(
        PRECACHE_ASSETS.map((url) =>
          fetch(url, { cache: "no-cache" })
            .then((res) => (res.ok ? cache.put(url, res) : null))
            .catch(() => null)
        )
      );
    })()
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    (async () => {
      const activeCacheName = await resolveCacheName(true);
      const keys = await caches.keys();
      await Promise.all(
        keys
          .filter((key) => key.startsWith(`${FALLBACK_CACHE_PREFIX}-`) && key !== activeCacheName)
          .map((key) => caches.delete(key))
      );
      await self.clients.claim();
    })()
  );
});

self.addEventListener("fetch", (event) => {
  const { request } = event;
  if (request.method !== "GET") return;

  const url = new URL(request.url);
  if (url.origin !== self.location.origin) return;

  if (request.mode === "navigate") {
    event.respondWith(networkFirst(request));
    return;
  }

  const path = url.pathname.replace(/\/$/, "");
  if (
    /\/(?:js\/[^/]+\.js|css\/[^/]+\.css|version\.json|index\.html)$/.test(
      path
    )
  ) {
    event.respondWith(networkFirst(request));
    return;
  }

  // 빌드마다 캐시 이름이 바뀔 때만 갱신되는 정적 설정·아이콘은 캐시 우선 (CDN 요청 절감)
  if (
    /\/(?:pwa\.config\.json|cloud-sync\.config\.json|cloud-sync\.runtime\.json|manifest\.webmanifest|offline\.html)$/.test(
      path
    )
  ) {
    event.respondWith(cacheFirst(request, true));
    return;
  }

  if (/\/(?:icons|images)\/[^/]+$/.test(path)) {
    event.respondWith(cacheFirst(request));
    return;
  }

  event.respondWith(staleWhileRevalidate(request));
});

self.addEventListener("message", (event) => {
  const data = event.data || {};
  if (data.type === "SKIP_WAITING") {
    self.skipWaiting();
    return;
  }
  if (data.type === "REFRESH_CACHE_NAME") {
    resolveCacheName(true).catch(() => {});
    return;
  }
  if (data.type === "PURGE_CACHES") {
    event.waitUntil(
      caches.keys().then((keys) => Promise.all(keys.map((key) => caches.delete(key))))
    );
    return;
  }
  if (data.type === "GET_VERSION") {
    resolveCacheName(false).then((name) => {
      event.source?.postMessage({ type: "VERSION", version: name });
    });
  }
});

async function networkFirst(request) {
  const name = await resolveCacheName(false);
  const cache = await caches.open(name);
  try {
    const fresh = await fetch(request, { cache: "no-cache" });
    if (fresh && fresh.ok && fresh.type === "basic") {
      cache.put(request, fresh.clone()).catch(() => {});
    }
    return fresh;
  } catch {
    const cached = await cache.match(request, { ignoreSearch: false });
    if (cached) return cached;
    if (request.mode === "navigate") {
      const offline = await caches.match("./offline.html");
      if (offline) return offline;
    }
    return new Response("오프라인 상태이고, 저장된 페이지가 없습니다.", {
      status: 503,
      headers: { "Content-Type": "text/plain; charset=utf-8" },
    });
  }
}

async function cacheFirst(request, ignoreSearch = false) {
  const name = await resolveCacheName(false);
  const cache = await caches.open(name);
  const cached = await cache.match(request, { ignoreSearch });
  if (cached) return cached;
  const response = await fetch(request);
  if (response && response.ok && response.type === "basic") {
    cache.put(request, response.clone()).catch(() => {});
  }
  return response;
}

async function staleWhileRevalidate(request) {
  const name = await resolveCacheName(false);
  const cache = await caches.open(name);
  const cached = await cache.match(request);
  const network = fetch(request)
    .then((response) => {
      if (response && response.ok && response.type === "basic") {
        cache.put(request, response.clone()).catch(() => {});
      }
      return response;
    })
    .catch(() => cached);

  return cached || network;
}
