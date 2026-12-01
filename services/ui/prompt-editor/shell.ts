/**
 * The editor shell: the modal mask, the tab strip, open/close/tab-switch, the sidebar entry button
 * and the two live-refresh listeners.
 *
 * Why it is its own module: the shell is the only part of the editor that must work even when every
 * pane fails (the close button and the tab strip are the way back), and it is the only part that
 * registers document/window listeners. The panes arrive through {@link PromptEditorLate} so this
 * file never imports a sibling.
 * @module services/ui/prompt-editor/shell
 */
import type { PromptEditorDeps } from "./deps";
import type { PromptEditorLate, PromptEditorState } from "./state";
import { TABS, findTab, ueIcon } from "./ui";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The modal id; index.html carries no static copy of it. */
const MASK_ID = "promptEditorMask";

export interface EditorShell {
  open(tabId?: string): void;
  close(): void;
  switchTab(tabId: string): void;
  /** Force a redraw of the current pane (settings.js calls this after writing LS). */
  refresh(): void;
  renderBody(): void;
  /** Bind the sidebar entry button and the two channel listeners; call once at load. */
  start(): void;
}

/**
 * Build the shell.
 * @param deps - platform ports.
 * @param state - the active tab and the mask node.
 * @param late - the three pane renderers, filled right after they exist.
 * @returns The modal controls.
 */
export function createEditorShell(deps: PromptEditorDeps, state: PromptEditorState, late: PromptEditorLate): EditorShell {
  function buildDom(): void {
    if (deps.dom.byId(MASK_ID)) return;
    const mask = deps.dom.make("div");
    mask.id = MASK_ID;
    const dialog = domSvc.el("div", { attrs: { id: "promptEditor", role: "dialog", "aria-label": "提示词编辑器", "aria-modal": "true" } });
    const header = domSvc.el("div", { class: "ue-header" });
    const title = domSvc.el("div", { class: "ue-title" });
    title.appendChild(ueIcon("wrench"));
    title.appendChild(domSvc.text(" 提示词编辑器"));
    header.appendChild(title);
    const closeButton = domSvc.el("button", { class: "ue-close", attrs: { id: "ueCloseBtn", "aria-label": "关闭", title: "关闭(ESC)" } });
    closeButton.appendChild(ueIcon("close"));
    header.appendChild(closeButton);
    dialog.appendChild(header);
    const tabsBox = domSvc.el("div", { class: "ue-tabs", attrs: { id: "ueTabs", role: "tablist" } });
    TABS.forEach(function (t) {
      const tab = domSvc.el("button", { class: "ue-tab", attrs: { role: "tab", "data-tab": t.id, title: t.label } });
      const icon = domSvc.el("span", { class: "ue-tab-icon" });
      icon.appendChild(ueIcon(t.icon));
      tab.appendChild(icon);
      tab.appendChild(domSvc.el("span", { class: "ue-tab-label" }, t.label));
      tabsBox.appendChild(tab);
    });
    dialog.appendChild(tabsBox);
    dialog.appendChild(domSvc.el("div", { class: "ue-body", attrs: { id: "ueBody", role: "tabpanel" } }));
    const footer = domSvc.el("div", { class: "ue-footer" });
    footer.appendChild(domSvc.el("span", { class: "ue-footer-hint" }, "这里改的是本机数据（与左栏面板共用同一份），不会触发聊天。Esc 退出。"));
    footer.appendChild(domSvc.el("button", { class: "ue-btn-ghost", attrs: { id: "ueFooterClose" } }, "关闭"));
    dialog.appendChild(footer);
    domSvc.setHtml(mask, dialog);
    deps.dom.body().appendChild(mask);
    state.mask = mask;

    // Clicking the backdrop closes; clicks inside the dialog do not reach here.
    mask.addEventListener("click", function (e) {
      if (e.target === mask) close();
    });
    const closeBtn = deps.dom.byId("ueCloseBtn");
    if (closeBtn) closeBtn.addEventListener("click", function () { close(); });
    const footerClose = deps.dom.byId("ueFooterClose");
    if (footerClose) footerClose.addEventListener("click", function () { close(); });
    const tabs = deps.dom.byId("ueTabs");
    if (tabs) {
      tabs.addEventListener("click", function (e) {
        const btn = deps.dom.closest(e.target, ".ue-tab");
        if (!btn) return;
        switchTab(btn.getAttribute("data-tab") || "");
      });
    }
    deps.dom.doc.addEventListener("keydown", function (e) {
      if (e.key === "Escape" && state.mask && state.mask.classList.contains("open")) close();
    });
  }

  function renderBody(): void {
    if (state.currentTab === "preset") {
      if (late.renderPresetTab) late.renderPresetTab();
      return;
    }
    if (state.currentTab === "character") {
      if (late.renderCharacterTab) late.renderCharacterTab();
      return;
    }
    if (state.currentTab === "world") {
      if (late.renderWorldTab) late.renderWorldTab();
    }
  }

  function refreshTabs(): void {
    deps.dom.all("#ueTabs .ue-tab").forEach(function (b) {
      const on = b.getAttribute("data-tab") === state.currentTab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  function open(tabId?: string): void {
    buildDom();
    if (tabId && findTab(tabId)) state.currentTab = tabId;
    refreshTabs();
    renderBody();
    if (state.mask) state.mask.classList.add("open");
    deps.dom.body().classList.add("ue-open");
  }

  function close(): void {
    if (!state.mask) return;
    state.mask.classList.remove("open");
    deps.dom.body().classList.remove("ue-open");
  }

  function switchTab(tabId: string): void {
    if (!findTab(tabId)) return;
    state.currentTab = tabId;
    refreshTabs();
    renderBody();
  }

  function refresh(): void {
    if (state.mask && state.mask.classList.contains("open")) renderBody();
  }

  let entryBound = false;

  function bindEntry(): void {
    const btn = deps.dom.byId("promptEditorBtn");
    if (btn && !entryBound) {
      entryBound = true;
      btn.addEventListener("click", function (e) {
        e.preventDefault();
        open();
      });
    }
  }

  function start(): void {
    if (deps.dom.doc.readyState === "loading") deps.dom.doc.addEventListener("DOMContentLoaded", function () { bindEntry(); });
    else bindEntry();
    // Card added/edited from the sidebar while the 角色 tab is open and idle: keep the list in step.
    deps.win.on("character:changed", function () {
      if (!(state.mask && state.mask.classList.contains("open") && state.currentTab === "character")) return;
      const slot = deps.dom.byId("ueCharEditor");
      if (slot && slot.children.length) return;
      if (late.renderCharacterTab) late.renderCharacterTab();
    });
    // Same for the world book, on the 设定集 tab.
    deps.win.on("lorebook:changed", function () {
      if (!(state.mask && state.mask.classList.contains("open") && state.currentTab === "world")) return;
      const slot = deps.dom.byId("ueWorldEditor");
      if (slot && slot.children.length) return;
      if (late.renderWorldTab) late.renderWorldTab();
    });
  }

  return { open: open, close: close, switchTab: switchTab, refresh: refresh, renderBody: renderBody, start: start };
}
