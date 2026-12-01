/* tooling/bundles/mobile-shell/stage.ts
 * ─────────────────────────────────────────────────────────────────────
 * 内容舞台：沙盘页之上那一层覆盖式 iframe / 纯文本视图，以及「哪个标签归舞台所有」的切换。
 *
 * 手机只保留一个前台舞台：切标签时按目标标签重建 iframe，后台标签不进内存；同一个标签重复
 * 进入不重载（沙盘世界不会莫名其妙换一张）。返回只隐藏不销毁 iframe，再进即复用。
 *
 * 自家页要读同源 localStorage 的主题，不套 sandbox；内联 HTML 与外链进隔离沙箱。
 * ─────────────────────────────────────────────────────────────────────
 */
import type { StageSpec } from "./contracts";
import { win } from "./env";
import { markNew, pages, renderWork, specOf } from "./work";
import { build } from "./shell-dom";
import { state } from "./state";

/**
 * 在沙盘页里打开一份内容。
 * @param spec - 舞台内容；`tabId` 非空时表示这份内容归该标签所有。
 */
export function openStage(spec: StageSpec | null | undefined, tabId?: string): void {
  build();
  spec = spec || {};
  const host = document.getElementById("shStage");
  const box = document.getElementById("shStageBox");
  const titleEl = document.getElementById("shStageTitle");
  if (!host || !box) return;
  if (titleEl) titleEl.textContent = String(spec.title || "内容");
  const same = !!tabId && tabId === state.stageTabId && !!box.firstChild;
  if (!same) {
    state.stageTabId = tabId || "";
    box.innerHTML = "";
    if (spec.text != null && !spec.url && spec.html == null) {
      const pre = document.createElement("pre");
      pre.className = "sh-stage-text";
      pre.textContent = String(spec.text);
      box.appendChild(pre);
    } else {
      const f = document.createElement("iframe");
      f.setAttribute("title", String(spec.title || "沙盘内容"));
      f.setAttribute("loading", "lazy");
      // 自家页要读同源 localStorage 的主题，不套 sandbox；内联 HTML 与外链进隔离沙箱
      if (spec.mode === "host-html" || spec.mode === "external") f.setAttribute("sandbox", "allow-scripts allow-forms allow-popups");
      if (spec.url) f.src = String(spec.url);
      else f.srcdoc = String(spec.html || "");
      box.appendChild(f);
    }
  }
  state.stageSpec = spec;
  host.hidden = false;
}

/** @param clear - 真清空（stage_close）；否则只收起视图，iframe 留着复用。 */
export function closeStage(clear?: boolean): void {
  const host = document.getElementById("shStage");
  if (host) host.hidden = true;
  if (!clear) return;
  const box = document.getElementById("shStageBox");
  if (box) box.innerHTML = "";
  state.stageSpec = null;
  state.stageTabId = "";
}

/** 在新窗口打开舞台当前 URL（纯文本 / 内联内容没有 URL，按键静默无效）。 */
export function openStageWindow(): void {
  if (!state.stageSpec || !state.stageSpec.url) return;
  try { win.open(String(state.stageSpec.url), "_blank", "noopener"); } catch (e) { swallow("bundles.mobile-shell.stage", e); }
}

/** 把某个标签的内容铺到舞台上；标签没有内容时清空舞台。 */
export function showTab(tab: PanelTabRecord | null): void {
  const spec = specOf(tab);
  if (!spec) { closeStage(true); return; }
  openStage(spec, tab ? tab.id : "");
  markNew(false);
}

/** 打开目录里的一页：走同一个标签状态机（去重 / 排序规则与桌面一致）。 */
export function openPageItem(pageId: string): void {
  state.tabs = win.hostApi.service("panelTabs").open(state.tabs, { pageId: pageId }, pages(), { now: Date.now(), seq: ++state.pageSeq });
  renderWork();
  showTab(win.hostApi.service("panelTabs").active(state.tabs));
}

/** 卡片 id 可能是已开标签（activate）或目录页（page: 前缀），两路都认。 */
export function openStageById(id: string): void {
  const key = String(id || "");
  if (key.indexOf("page:") === 0) { openPageItem(key.slice(5)); return; }
  const next = win.hostApi.service("panelTabs").activate(state.tabs, key);
  if (next !== state.tabs) { state.tabs = next; renderWork(); showTab(win.hostApi.service("panelTabs").active(state.tabs)); return; }
  const page = win.hostApi.service("panelTabs").findPageById(key, pages());
  if (page) openPageItem(page.id);
}
