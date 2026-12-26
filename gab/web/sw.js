// GameAutomationBox (GAB) Mobile PWA Service Worker
const CACHE_NAME = "gab-mobile-shell-v42";
const SHELL_ASSETS = [
    "/m",
    "/manifest.webmanifest",
    "/static/assets/pwa-192.png",
    "/static/assets/pwa-512.png"
];

function isNetworkFirstPath(pathname) {
    return (
        pathname === "/m" ||
        pathname === "/manifest.webmanifest" ||
        pathname.startsWith("/static/dist/") ||
        pathname.startsWith("/static/assets/")
    );
}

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
    if (
        req.method !== "GET" ||
        url.pathname.startsWith("/api/") ||
        url.pathname === "/ws" ||
        url.pathname.startsWith("/ws/")
    ) {
        return;
    }

    // 静态外壳采用网络优先策略，确保 PC 端更新后手机端即时同步
    event.respondWith(
        fetch(req)
            .then((resp) => {
                if (resp && resp.ok && isNetworkFirstPath(url.pathname)) {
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
