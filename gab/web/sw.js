// GameAutomationBox (GAB) Mobile PWA Service Worker
const CACHE_NAME = "gab-mobile-shell-v38";
const SHELL_ASSETS = [
    "/m",
    "/static/tokens.css",
    "/static/mobile.css",
    "/static/mobile_panels.css",
    "/static/mobile.js",
    "/static/mobile_views.js",
    "/static/mobile_panels.js",
    "/static/js/mobile_state.js",
    "/static/js/shared/formatters.js",
    "/static/js/shared/api_client.js",
    "/static/js/shared/realtime_sync.js",
    "/static/js/shared/input_guard.js",
    "/static/js/shared/ui_helpers.js",
    "/static/assets/pwa-192.png",
    "/static/assets/pwa-512.png"
];

self.addEventListener("install", (event) => {
    self.skipWaiting();
    event.waitUntil(
        caches.open(CACHE_NAME).then((cache) => cache.addAll(SHELL_ASSETS)).catch(() => {})
    );
});

self.addEventListener("activate", (event) => {
    event.waitUntil(
        caches.keys().then((keys) =>
            Promise.all(keys.filter((k) => k !== CACHE_NAME).map((k) => caches.delete(k)))
        ).then(() => self.clients.claim())
    );
});

self.addEventListener("fetch", (event) => {
    const req = event.request;
    const url = new URL(req.url);

    // API、WebSocket 与非 GET 请求绝不缓存，始终直连实时服务
    if (req.method !== "GET" || url.pathname.startsWith("/api/") || url.pathname === "/ws") {
        return;
    }

    // 静态外壳采用网络优先策略，确保 PC 端更新后手机端即时同步
    event.respondWith(
        fetch(req)
            .then((resp) => {
                if (resp && resp.ok && (url.pathname === "/m" || url.pathname.startsWith("/static/"))) {
                    const cloned = resp.clone();
                    caches.open(CACHE_NAME).then((cache) => cache.put(url.pathname, cloned)).catch(() => {});
                }
                return resp;
            })
            .catch(() =>
                caches.match(req, { ignoreSearch: true }).then((cached) => {
                    if (cached) return cached;
                    if (req.mode === "navigate" || url.pathname === "/m") {
                        return caches.match("/m", { ignoreSearch: true });
                    }
                    return cached;
                })
            )
    );
});

