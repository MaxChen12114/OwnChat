/* tooling/shell/sw-register.ts
 * ─────────────────────────────────────────────────────────────────────
 * Service Worker 注册片段真源。产物 public/js/text/boot/sw-register.js 由 tooling/l0/emit.mjs
 * 的类型剥离生成（`node tooling/l0/emit.mjs --write`），勿手改产物。
 *
 * 位置是契约：core/slot-registry.ts 把它登记为「已外置槽位」（externalizedAs =
 * js/text/boot/sw-register.js），tooling/l0/scripts.json 在 boot 行第 9 位加载。注册 URL 与
 * 时序（window load 之后）都保持不变；这里只是把 6 行壳脚本变成可类型检查的 TS 源。
 *
 * 不新增顶层声明：这个片段与其它 boot 脚本共享同一全局作用域，一个具名顶层函数就会多出
 * 一个可碰撞的全局名。错误回调保持在监听器内部。
 *
 * 2026-12-13（动态 UI 包）：桌面端由 Rust 初始化脚本设置 __OWNCHAT_DESKTOP__。桌面页面
 * 可能从 http://127.0.0.1:<sidecar> 加载**带版本号的下载版 UI**，旧 SW 的作用域缓存会把不
 * 同版本的文件串在一起（SW 缓存按 URL 而不是按版本），所以桌面端一律不注册 SW；Web 端行为
 * 不变。这里用 Reflect.get 读取，避免为平台注入的全局新增一份类型声明。
 * ─────────────────────────────────────────────────────────────────────
 */

if (Reflect.get(window, '__OWNCHAT_DESKTOP__') !== true && 'serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    // updateViaCache:'none' — the SW script itself must never come from the HTTP cache, otherwise
    // a stale /service-worker.js keeps serving the previous shell after a deploy. Together with
    // the no-cache headers for / and /service-worker.js this restores deploy-time updates.
    navigator.serviceWorker.register('/service-worker.js', { updateViaCache: 'none' }).catch(function (e: unknown) {
      console.warn('SW register failed', e);
    });
  });
}
