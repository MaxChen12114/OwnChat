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
 * ─────────────────────────────────────────────────────────────────────
 */

if ('serviceWorker' in navigator) {
  window.addEventListener('load', function () {
    navigator.serviceWorker.register('/service-worker.js').catch(function (e: unknown) {
      console.warn('SW register failed', e);
    });
  });
}
