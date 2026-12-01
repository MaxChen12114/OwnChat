/* tooling/bundles/mobile-shell/work.ts
 * ─────────────────────────────────────────────────────────────────────
 * 沙盘台面：一个「摆给人看」的内容面。agent 挂上来的展示页、地图、图片、文档都算内容，
 * 不再只有图片算产物。
 *
 * 卡片清单 = 已开标签 + 目录页 + 宿主页（GEO 只在配了地址时由 hostPages 提供）。目录只有一份：
 * window.toolCatalog 是 tool.json 的唯一一次解析，不再手抄内置清单。
 *
 * 新内容到了不抢屏：只在沙盘 tab 上点一个小圆点，跟桌面顶栏 ⊞ 一个语义 —— 点进沙盘才铺开。
 * ─────────────────────────────────────────────────────────────────────
 */
import type { ShellItem, StageSpec } from "./contracts";
import { MAP_URL_KEY, esc, iconSvg, readStoredUrl, win } from "./env";
import { KIND_ICON } from "./icons";
import { state } from "./state";

/** 空态文案：[标题, 说明]。分段没有内容时给一句「这里是什么、内容从哪来」，不造空清单。 */
const EMPTY: Record<string, [string, string]> = {
  all: ["沙盘是什么", "agent 挂上来的展示页、地图、讨论区与文档，都摆在这个内容台面上；点卡片在页内打开，不跳走对话。控制台是另一块面：底栏「控制台」打开桌面右栏的活动 / 群聊 / 状态。"],
  mount: ["还没有挂载内容", "agent 用 stage_open 挂上来的展示页会收在这里；桌面右栏与手机沙盘共用同一份标签状态机。"],
  map: ["地图入口", "沙盘是独立仓，地址在「设置 → 内容面板」里填；GEO 地图只有配了地址才出现。"],
  image: ["图片索引未接", "对话里生成的插图与形象卡暂时仍回对话查看；这里先留位，等产物索引落地再填，不造空清单。"],
  doc: ["文档索引未接", "导出的文档与报告暂时仍回对话或下载查看；这里先留位，等产物索引落地再填，不造空清单。"],
};

/** Catalog + host pages, the same merge the desktop host performs.
 *  Host pages consume window.sandboxViews (services/sandbox/views.ts): the sandbox tab defaults
 *  to demo/play.html and a second 星图 tab appears once the source is configured. */
export function pages(): PanelTabPage[] {
  const cat = win.hostApi.service("toolCatalog") && typeof win.hostApi.service("toolCatalog").entries === "function"
    ? win.hostApi.service("toolCatalog").entries() : [];
  const fromCatalog = win.hostApi.service("panelTabs").pagesFromCatalog(cat, { panel: true });
  const host = win.hostApi.service("panelTabs").hostPages({ geoUrl: readStoredUrl(MAP_URL_KEY), views: win.hostApi.service("sandboxViews") });
  return win.hostApi.service("panelTabs").mergePages(fromCatalog, host);
}

/** 一个标签在舞台上的内容形态；标签没有内容时返回 null。 */
export function specOf(tab: PanelTabRecord | null): StageSpec | null {
  if (!tab) return null;
  const c = win.hostApi.service("panelTabs").contentOf(tab, pages());
  if (!c) return null;
  const spec: StageSpec = { title: String(c.title || tab.title), mode: c.mode };
  if (c.url) spec.url = c.url;
  if (c.html) spec.html = c.html;
  if (c.text) spec.text = c.text;
  return spec;
}

/** 卡片清单 = 已开标签 + 目录/宿主页（GEO 只在配了地址时由 hostPages 提供）。 */
export function allItems(): ShellItem[] {
  const list: ShellItem[] = [];
  state.tabs.tabs.forEach(function (t) {
    const c = win.hostApi.service("panelTabs").contentOf(t, pages());
    const sub = c && c.url ? String(c.url) : (c && c.html ? "内联 HTML" : "纯文本");
    list.push({ id: t.id, title: t.title, sub: sub, kind: "mount", url: c && c.url ? String(c.url) : "" });
  });
  pages().forEach(function (pg) {
    list.push({
      id: "page:" + pg.id, title: pg.label,
      sub: pg.href || "未配置 · 打开看启动引导",
      kind: pg.id === "sandbox" || pg.id === "starmap" || pg.id === "map" ? "map" : "mount",
      url: pg.href || "",
    });
  });
  return list;
}

/** 一张卡片（整卡是按钮：点整块都进内容，不是只有标题可点）。 */
export function cardHtml(it: ShellItem): string {
  return '<button type="button" class="sh-card" data-open="' + esc(it.id) + '">' +
    '<span class="th">' + iconSvg(KIND_ICON[it.kind] || KIND_ICON.mount) + '</span>' +
    '<span class="tt2">' + esc(it.title) + '</span>' +
    '<span class="ss">' + esc(it.sub) + '</span></button>';
}

/** 按分段重绘台面；分段没有内容时补空态文案。 */
export function renderWork(which?: string): void {
  if (which) state.workSeg = which;
  const panes = document.getElementById("shWorkPanes");
  if (!panes) return;
  const items = allItems().filter(function (it) { return state.workSeg === "all" || it.kind === state.workSeg; });
  let html = items.length ? '<div class="sh-grid">' + items.map(cardHtml).join("") + '</div>' : "";
  const e = EMPTY[state.workSeg] || EMPTY.all;
  html += '<div class="sh-hint"><b>' + esc(e[0]) + '</b>' + esc(e[1]) + '</div>';
  panes.innerHTML = html;
}

/** 新内容到了不抢屏：只在沙盘 tab 上点一个小圆点，跟桌面顶栏 ⊞ 一个语义。 */
export function markNew(on?: boolean): void {
  const b = document.querySelector('.sh-item[data-page="work"]');
  if (b) b.classList.toggle("has-new", !!on);
}
