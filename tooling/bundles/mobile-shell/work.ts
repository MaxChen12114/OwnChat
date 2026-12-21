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
import { panelTabs, state } from "./state";

/** 空态文案：[标题, 说明]。分段没有内容时给一句「这里是什么、内容从哪来」，不造空清单。 */
const EMPTY: Record<string, [string, string]> = {
  all: ["沙盘是什么", "agent 挂上来的展示页、地图、讨论区与文档，都摆在这个内容台面上；点卡片在页内打开，不跳走对话。控制台是另一块面：底栏「控制台」打开桌面右栏的活动 / 群聊 / 状态。"],
  mount: ["还没有挂载内容", "agent 用 stage_open 挂上来的展示页会收在这里；桌面右栏与手机沙盘共用同一份标签状态机。"],
  map: ["地图入口", "沙盘是独立仓，地址在「设置 → 内容面板」里填；GEO 地图只有配了地址才出现。"],
  image: ["图片索引未接", "对话里生成的插图与形象卡暂时仍回对话查看；这里先留位，等产物索引落地再填，不造空清单。"],
  doc: ["文档索引未接", "导出的文档与报告暂时仍回对话或下载查看；这里先留位，等产物索引落地再填，不造空清单。"],
};

/** 分段顺序；渲染时只保留「全部」与真正有卡片的分段，图片/文档空着就不出现。 */
const SEGMENTS: Array<[string, string]> = [
  ["all", "全部"], ["mount", "挂载"], ["map", "地图"], ["image", "图片"], ["doc", "文档"],
];

/** 宿主页 id：这三页由 panelTabs.hostPages 提供（外部沙盘 / 星图 / GEO），不是工具目录页。 */
const HOST_PAGE_IDS: Record<string, boolean> = { sandbox: true, starmap: true, map: true };

/** 卡片副标题：不暴露 URL / 路径。外部沙盘给动作，工具页交给标题，信息不足就留空。 */
function subOfPage(pg: PanelTabPage): string {
  if (pg.id === "sandbox") return pg.href ? "打开沙盘" : "未配置";
  if (pg.id === "starmap") return pg.href ? "打开星图" : "";
  if (pg.id === "map") return pg.href ? "打开地图" : "";
  return "";
}

/** Catalog + host pages, the same merge the desktop host performs.
 *  Host pages consume window.sandboxViews (services/sandbox/views.ts): the sandbox tab defaults
 *  to demo/play.html and a second 星图 tab appears once the source is configured. */
export function pages(): PanelTabPage[] {
  // panelTabs 晚于壳加载：缺席时返回空目录，等 adoptPanelTabs 接管后由调用方重绘。
  const tabs = panelTabs();
  if (!tabs) return [];
  const cat = win.hostApi.service("toolCatalog") && typeof win.hostApi.service("toolCatalog").entries === "function"
    ? win.hostApi.service("toolCatalog").entries() : [];
  const fromCatalog = tabs.pagesFromCatalog(cat, { panel: true });
  const host = tabs.hostPages({ geoUrl: readStoredUrl(MAP_URL_KEY), views: win.hostApi.service("sandboxViews") });
  return tabs.mergePages(fromCatalog, host);
}

/** 一个标签在舞台上的内容形态；标签没有内容或状态机未就绪时返回 null。 */
export function specOf(tab: PanelTabRecord | null): StageSpec | null {
  if (!tab) return null;
  const tabs = panelTabs();
  if (!tabs) return null;
  const c = tabs.contentOf(tab, pages());
  if (!c) return null;
  // 未配置的宿主沙盘：hostPages 给的是硬编码深色的 host-html 启动引导。手机壳里换成
  // 主题化空态卡（stage.ts 渲染 .sh-stage-note），不打开 iframe；桌面右栏仍走自己的画布。
  if (tab.pageId === "sandbox" && c.mode === "host-html" && !c.url) {
    return { title: String(c.title || tab.title), mode: "shell-empty", text: EMPTY.map[1] };
  }
  const spec: StageSpec = { title: String(c.title || tab.title), mode: c.mode };
  if (c.url) spec.url = c.url;
  if (c.html) spec.html = c.html;
  if (c.text) spec.text = c.text;
  return spec;
}

/** 卡片清单 = 已开标签 + 目录/宿主页（GEO 只在配了地址时由 hostPages 提供）。 */
export function allItems(): ShellItem[] {
  const list: ShellItem[] = [];
  const tabs = panelTabs();
  if (tabs) {
    state.tabs.tabs.forEach(function (t) {
      const c = tabs.contentOf(t, pages());
      // 标签卡的标题已经说明内容；URL / 内联类型不进副标题（路径不暴露给用户）。
      list.push({ id: t.id, title: t.title, sub: "", kind: "mount", url: c && c.url ? String(c.url) : "" });
    });
  }
  pages().forEach(function (pg) {
    list.push({
      id: "page:" + pg.id, title: pg.label,
      sub: subOfPage(pg),
      kind: HOST_PAGE_IDS[pg.id] ? "map" : "mount",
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
    (it.sub ? '<span class="ss">' + esc(it.sub) + '</span>' : '') + '</button>';
}

/** 按分段重绘台面；分段条只出现「全部」和有卡片的分段，没有卡片的分段补主题化空态卡。 */
export function renderWork(which?: string): void {
  if (which) state.workSeg = which;
  const panes = document.getElementById("shWorkPanes");
  if (!panes) return;
  const all = allItems();
  const counts: Record<string, number> = { all: all.length };
  all.forEach(function (it) { counts[it.kind] = (counts[it.kind] || 0) + 1; });
  const segs = SEGMENTS.filter(function (s) { return s[0] === "all" || (counts[s[0]] || 0) > 0; });
  if (!segs.some(function (s) { return s[0] === state.workSeg; })) state.workSeg = "all";
  const segBox = document.getElementById("shWorkSeg");
  if (segBox) {
    segBox.innerHTML = segs.map(function (s) {
      const on = s[0] === state.workSeg;
      return '<button type="button" data-seg="' + s[0] + '" class="' + (on ? "on" : "") +
        '" role="tab" aria-selected="' + (on ? "true" : "false") + '">' + esc(s[1]) + '</button>';
    }).join("");
  }
  const items = state.workSeg === "all" ? all : all.filter(function (it) { return it.kind === state.workSeg; });
  if (items.length) {
    panes.innerHTML = '<div class="sh-grid">' + items.map(cardHtml).join("") + '</div>';
    return;
  }
  const e = EMPTY[state.workSeg] || EMPTY.all;
  panes.innerHTML = '<div class="sh-hint"><b>' + esc(e[0]) + '</b>' + esc(e[1]) + '</div>';
}

/** 新内容到了不抢屏：只在沙盘 tab 上点一个小圆点，跟桌面顶栏 ⊞ 一个语义。 */
export function markNew(on?: boolean): void {
  const b = document.querySelector('.sh-item[data-page="work"]');
  if (b) b.classList.toggle("has-new", !!on);
}
