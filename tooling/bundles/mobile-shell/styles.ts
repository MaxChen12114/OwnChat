/* tooling/bundles/mobile-shell/styles.ts
 * ─────────────────────────────────────────────────────────────────────
 * 壳样式的兜底注入。
 *
 * index.html 已在 <head> 静态加载壳 CSS（首帧就贴 shell-mobile，加载过程中不会先画出旧 UI），
 * 所以正常路径这里什么也不做。只有单独分发 bundle、页头没有那份 <link> 时才补一份，
 * 保证「拆走 index.html 的那一行，壳仍然可用」这条可拆卸性成立。
 * ─────────────────────────────────────────────────────────────────────
 */
import { CSS_HREF } from "./env";

export function injectCss(): void {
  if (document.querySelector('link[data-shell-css], link[href*="/shell/mobile-shell.css"]')) return;
  const link = document.createElement("link");
  link.rel = "stylesheet";
  link.href = CSS_HREF;
  link.setAttribute("data-shell-css", "1");
  document.head.appendChild(link);
}
