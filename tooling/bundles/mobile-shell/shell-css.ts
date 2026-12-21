/* tooling/bundles/mobile-shell/shell-css.ts
 * ─────────────────────────────────────────────────────────────────────
 * 壳样式表在「强制开壳」时的 media 补偿。
 *
 * index.html 给 /shell/mobile-shell.css 挂了 `media="(max-width: 1023px)"`：正常桌面（无参数）
 * 不再为一套永不命中的规则阻塞首帧。但 ?shell=mobile 是桌面调试开关 —— 宽屏强制开壳时 media
 * 条件不成立，壳会建出来却完全没样式。
 *
 * 所以强制路径把这条 link 的 media 改成 all：样式表即使已按「不匹配」低优先级下载，加载后
 * 置 all 仍会正常生效。正常桌面路径永远不调用这里，media 条件保持原样。
 *
 * 单独一个模块而不是写在 boot.ts 里：这个判断要能用假 DOM 做纯函数测试（不依赖浏览器）。
 * ─────────────────────────────────────────────────────────────────────
 */

/** 最小 DOM 面：真实 document 与测试假对象都满足。 */
export interface ShellCssRoot {
  querySelector(selectors: string): Element | null;
}

/**
 * 强制开壳时让壳样式表忽略 media 条件。
 * @param root - 文档（或测试假对象）；null 时安全返回。
 * @returns 是否找到并改写了 link。
 */
export function forceShellCss(root: ShellCssRoot | null): boolean {
  if (!root || typeof root.querySelector !== "function") return false;
  const link = root.querySelector('link[data-shell-css]');
  if (!link || typeof link.setAttribute !== "function") return false;
  link.setAttribute("media", "all");
  return true;
}
