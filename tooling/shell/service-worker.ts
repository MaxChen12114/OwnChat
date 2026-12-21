/* tooling/shell/service-worker.ts
 * ─────────────────────────────────────────────────────────────────────
 * Service Worker 真源。产物 public/service-worker.js 由 tooling/l0/emit.mjs 的类型剥离生成
 * （`node tooling/l0/emit.mjs --write`），勿手改产物。
 *
 * 为什么保留固定 URL：注册路径 /service-worker.js 就是 scope（根作用域）。进 bundle 会把这份
 * 脚本搬到另一个 URL，scope 与缓存闸门一起消失 —— 所以它是「TS 发射 + 固定 URL」，不是 bundle。
 *
 * 产物是 classic 脚本：`export type` / `declare const self` 都会被剥离器擦掉，运行期仍是
 * ServiceWorker 全局作用域里的 self。这不是类型逃逸：没有 any / as / 抑制注释，
 * 只是用一份局部接口把 SW 全局面写清楚（DOM lib 不含 ServiceWorkerGlobalScope）。
 * 类型声明放在文件末尾：剥离后只剩尾部空行，产物里不会出现「类型块留下的一串空行」。
 *
 * 改缓存清单要同步递增 CACHE 版本号，否则旧缓存不会刷新。
 * ─────────────────────────────────────────────────────────────────────
 */

/* Service Worker（离线壳 + 请求闸门）—— 版本化资源 cache-first，其余 network-first */
// 2026-12-02: /styles-2.css 已整文件并入 /styles.css，条目移除（留着会让 addAll 因 404 整单失败）。
// 2026-11-26: 补 /styles-controls.css(控件原语层) 与 /themes/lumen/*（流光主题）。
// 2026-11-27: 手机壳成为唯一手机 UI，补 /shell/mobile-shell.css。
// 2026-12-11: 流光/毛玻璃背景层独立成表，补 /themes/theme-field.css；缓存版本递增。
// 2026-12-16: 带 ?v= 内容哈希的同源静态资源改 cache-first（URL 即版本键；build --check 保证
//   v = 内容哈希，所以命中不可能过期）。无 v 的静态资源与 navigation 仍 network-first，
//   /api /sync /img /config.js 继续绕过。改列表/匹配规则要同步递增 CACHE 版本号。
const CACHE = "cfw-shell-v12";
const SHELL = [
  "/",
  "/styles.css",
  "/styles-panel.css",
  "/styles-legacy-inline.css",
  "/styles-controls.css",
  "/themes/lumen/tokens.css",
  "/themes/lumen/app.css",
  "/themes/theme-field.css",
  "/styles-chat-present.css",
  "/shell/mobile-shell.css",
  "/manifest.json",
  "/assets/icon-192.png",
  "/assets/icon-512.png",
];

self.addEventListener("install", (event) => {
  self.skipWaiting();
  event.waitUntil(
    caches.open(CACHE).then((c) => c.addAll(SHELL).catch(() => {}))
  );
});

self.addEventListener("activate", (event) => {
  event.waitUntil(
    caches.keys()
      .then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k))))
      .then(() => self.clients.claim())
  );
});

// Never intercept dynamic/back-end routes — keeps API/sync/images/config live.
function isBypassed(url: URL): boolean {
  return (
    url.pathname.startsWith("/api/") ||
    url.pathname.startsWith("/sync") ||
    url.pathname.startsWith("/img/") ||
    url.pathname === "/config.js"
  );
}

self.addEventListener("fetch", (event) => {
  const req = event.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  if (isBypassed(url)) return;

  // SPA navigations: try network, fall back to cached shell.
  if (req.mode === "navigate") {
    event.respondWith(fetch(req).catch(() => caches.match("/")));
    return;
  }

  // Versioned static assets (`?v=` = content hash): cache-first. The URL is the version key —
  // build --check keeps v = the bytes' sha256[:8] — so a hit can never be stale, while a miss
  // (first visit after a deploy) fetches once and is stored under that same key. This is what lets
  // the boot line's ~200 scripts come from disk on the second load instead of the network.
  if (url.searchParams.has("v")) {
    event.respondWith(
      caches.match(req).then((hit) => {
        if (hit) return hit;
        return fetch(req).then((res) => {
          if (res && res.ok) {
            const copy = res.clone();
            caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
          }
          return res;
        });
      })
    );
    return;
  }

  // Unversioned static assets: network-first, cache the fresh copy, fall back to cache offline.
  // Tool pages and the lazy ZIP/skills loaders request these URLs without a hash, so a cache-first
  // rule here would pin them to the old file after a deploy.
  event.respondWith(
    fetch(req)
      .then((res) => {
        const copy = res.clone();
        caches.open(CACHE).then((c) => c.put(req, copy)).catch(() => {});
        return res;
      })
      .catch(() => caches.match(req))
  );
});

export type ServiceWorkerScope = {
  location: Location;
  skipWaiting(): Promise<void>;
  clients: ServiceWorkerClients;
  addEventListener(type: "install", listener: (event: LifecycleEvent) => void): void;
  addEventListener(type: "activate", listener: (event: LifecycleEvent) => void): void;
  addEventListener(type: "fetch", listener: (event: FetchEventLike) => void): void;
};

interface ServiceWorkerClients {
  claim(): Promise<void>;
}

interface LifecycleEvent extends Event {
  waitUntil(promise: Promise<unknown>): void;
}

interface FetchEventLike extends LifecycleEvent {
  request: Request;
  respondWith(response: Promise<Response | undefined> | Response): void;
}

declare const self: ServiceWorkerScope;
