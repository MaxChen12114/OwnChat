/* tooling/bundles/mobile-shell/env.ts
 * ─────────────────────────────────────────────────────────────────────
 * 壳的运行环境端口：一份收窄过的 window、document.documentElement，以及三个跨模块共用的读法。
 *
 * 为什么收窄：壳真正读到的 window 成员是一份短清单（__host / __panel / slotRegistry / __shell
 * 加全局 facade）。把清单写成 `ShellWindow` 类型并在模块内 `declare const window` 局部遮蔽，
 * 就不用给共享 d.ts 增加只在壳里成立的声明，也不需要 any / as 断言。运行期仍是全局 window。
 *
 * `slot()` 与 `api()` 是「三条纪律」里的两条落地处：插槽只经 slot() 读、跨模块只经 api() 取，
 * L1a / L1b 收口时只改这两个函数。
 * ─────────────────────────────────────────────────────────────────────
 */
import type { ShellWindow } from "./contracts";

declare const window: ShellWindow;

/** 收窄后的全局 window（与运行期全局 window 是同一个对象）。 */
export const win: ShellWindow = window;

/** 根元素：壳的所有模式类（shell-mobile / shell-chat / shell-console-open / shell-cap-open）都挂在这里。 */
export const html = document.documentElement;

/** 壳版本号：对外是 __shell.version，与 `?v=` 无关（那是内容哈希，见下）。 */
export const VERSION = "0.7.0";

/**
 * 壳样式的兜底 URL：index.html 已静态加载；单独分发 bundle 时 injectCss 用它补一份。
 *
 * 2026-12-06：这里曾经是 `?v=VERSION`，而 VERSION 是手写的语义化版本。壳 CSS 改了三次
 * （含 12-02 令牌化整批替换）版本号却一直停着，缓存键因此从不变化 —— 部署之后手机
 * 仍然命中旧样式。现在 index.html 与这里都用**内容哈希**：前者由
 * `tooling/scripts/check-css-versions.mjs` 强制等式，后者由 `tooling/l0/bundle.mjs`
 * 在打包时把下面这个占位符换成目标文件的真实哈希。
 *
 * 占位符而不是运行时 fetch：bundle 是静态产物，运行时算哈希要么多一次请求、要么
 * 逼壳自己去读文件。构建期替换的代价是零，且与 index.html 用的是同一口径。
 */
export const CSS_HREF = "/shell/mobile-shell.css?v=__SHELL_CSS_HASH__";

/** 沙盘 / GEO 地图根地址的存储键（与桌面内容面板共用同一份设置）。 */
export const MAP_URL_KEY = "cfw_panel_map_url_v1";

/** L1b：插槽解析。registry 不在就用属性兜底。 */
export function slot(name: string): HTMLElement | null {
  // L1b 的唯一注册表全局就是 slotRegistry，不再引入新的契约名。
  const reg = win.hostApi.service("slotRegistry");
  const el = reg && typeof reg.get === "function" ? reg.get(name) : null;
  if (el instanceof HTMLElement) return el;
  const marked = document.querySelector('[data-slot="' + name + '"]');
  if (marked instanceof HTMLElement) return marked;
  // 静态 id 容器（rightSidebar）不在 15 项 slot 表里，按 id 兜底。
  return document.getElementById(name);
}

/** L1a：全局对象代理。hostApi 不在就退回旧的 window 全局（__ 前缀）。 */
export function api(name: string): unknown {
  const host = win.__host;
  return (host && host[name]) || win["__" + name];
}

/** HTML 文本转义：卡片的标题 / 副标题来自目录数据，一律按文本进 DOM。 */
export function esc(s: unknown): string {
  return String(s == null ? "" : s).replace(/&/g, "&amp;").replace(/</g, "&lt;")
    .replace(/>/g, "&gt;").replace(/"/g, "&quot;");
}

/** 统一尺寸的内联图标（24×24 视图框，描边跟随 currentColor）。 */
export function iconSvg(paths: string, size?: number): string {
  const n = size || 22;
  return '<svg width="' + n + '" height="' + n + '" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
    'stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + '</svg>';
}

/** 读一个存储型 URL（设置页写入）；读不到就是空串，调用方按「未配置」处理。 */
export function readStoredUrl(key: string): string {
  try { return String(localStorage.getItem(key) || "").trim(); } catch (e) { return ""; }
}
