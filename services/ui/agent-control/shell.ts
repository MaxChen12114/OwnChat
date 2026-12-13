/**
 * The agent control console's shell: the modal mask, the tab strip, open/close/tab-switch, the
 * left-sidebar entry button and the one live-refresh listener.
 *
 * Why it is its own module: the shell is the only part that must work even when a pane fails (the
 * close button and the tab strip are the way back), and it is the only part that registers
 * document/window listeners. The panes arrive through {@link AgentControlLate} so this file never
 * imports a sibling — the same wiring rule the prompt editor follows.
 *
 * Three tabs, always visible. The old 900px gate that hid 编排图 on phones is gone (owner's
 * 2026-12-12 ruling): every width shows all three tabs, and the flow pane itself decides whether
 * its canvas fits — the phone keeps the reporting chain, the desktop also gets the node canvas.
 * @module services/ui/agent-control/shell
 */
import type { AgentControlDeps } from "./deps";
import type { AgentControlLate, AgentControlState } from "./state";
import { TABS, acIcon, findTab } from "./ui";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The modal id; index.html carries only the entry button. */
const MASK_ID = "agentControlMask";

export interface AgentControlShell {
  open(tabId?: string): void;
  close(): void;
  switchTab(tabId: string): void;
  /** Force a redraw of the current pane (the two maps are localStorage, so callers may poke them). */
  refresh(): void;
  renderBody(): void;
  /** Bind the sidebar entry button and the character listener; call once at load. */
  start(): void;
}

/**
 * Build the shell.
 * @param deps - platform ports.
 * @param state - the active tab and the mask node.
 * @param late - the three pane renderers, filled right after they exist.
 * @returns The modal controls.
 */
export function createAgentControlShell(deps: AgentControlDeps, state: AgentControlState, late: AgentControlLate): AgentControlShell {
  function buildDom(): void {
    if (deps.dom.byId(MASK_ID)) return;
    const mask = deps.dom.make("div");
    mask.id = MASK_ID;
    const dialog = domSvc.el("div", { attrs: { id: "agentControl", role: "dialog", "aria-label": "智能体控制台", "aria-modal": "true" } });
    const header = domSvc.el("div", { class: "ue-header" });
    const title = domSvc.el("div", { class: "ue-title" });
    title.appendChild(acIcon("control"));
    // No leading space in the text node: `.ue-title` already sets `gap: 8px`, and a space inside the
    // node would make the trimmed dictionary key miss.
    title.appendChild(domSvc.text("智能体控制台"));
    header.appendChild(title);
    const closeButton = domSvc.el("button", { class: "ue-close", attrs: { id: "acCloseBtn", "aria-label": "关闭", title: "关闭(ESC)" } });
    closeButton.appendChild(acIcon("close"));
    header.appendChild(closeButton);
    dialog.appendChild(header);

    const tabsBox = domSvc.el("div", { class: "ue-tabs", attrs: { id: "acTabs", role: "tablist" } });
    TABS.forEach(function (t) {
      const tab = domSvc.el("button", { class: "ue-tab", attrs: { role: "tab", "data-tab": t.id, title: t.label } });
      const icon = domSvc.el("span", { class: "ue-tab-icon" });
      icon.appendChild(acIcon(t.icon));
      tab.appendChild(icon);
      tab.appendChild(domSvc.el("span", { class: "ue-tab-label" }, t.label));
      tabsBox.appendChild(tab);
    });
    dialog.appendChild(tabsBox);
    dialog.appendChild(domSvc.el("div", { class: "ue-body", attrs: { id: "acBody", role: "tabpanel" } }));

    const footer = domSvc.el("div", { class: "ue-footer" });
    footer.appendChild(domSvc.el("button", { class: "ue-btn-ghost", attrs: { id: "acFooterClose" } }, "关闭"));
    dialog.appendChild(footer);

    domSvc.setHtml(mask, dialog);
    deps.dom.body().appendChild(mask);
    state.mask = mask;

    // Clicking the backdrop closes; clicks inside the dialog do not reach here.
    mask.addEventListener("click", function (e) {
      if (e.target === mask) close();
    });
    const closeBtn = deps.dom.byId("acCloseBtn");
    if (closeBtn) closeBtn.addEventListener("click", function () { close(); });
    const footerClose = deps.dom.byId("acFooterClose");
    if (footerClose) footerClose.addEventListener("click", function () { close(); });
    const tabs = deps.dom.byId("acTabs");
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
    if (state.currentTab === "agents") {
      if (late.renderAgentsTab) late.renderAgentsTab();
      return;
    }
    if (state.currentTab === "characters") {
      if (late.renderCharacterTab) late.renderCharacterTab();
      return;
    }
    if (state.currentTab === "flow") {
      if (late.renderFlowTab) late.renderFlowTab();
    }
  }

  /** Paint the active tab. All three tabs are visible at every width (no 900px clamp anymore). */
  function refreshTabs(): void {
    deps.dom.all("#acTabs .ue-tab").forEach(function (b) {
      const on = b.getAttribute("data-tab") === state.currentTab;
      b.classList.toggle("active", on);
      b.setAttribute("aria-selected", on ? "true" : "false");
    });
  }

  function open(tabId?: string): void {
    buildDom();
    const wanted = tabId ? findTab(tabId) : null;
    if (wanted) state.currentTab = wanted.id;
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
    const tab = findTab(tabId);
    if (!tab) return;
    state.currentTab = tab.id;
    refreshTabs();
    renderBody();
  }

  function refresh(): void {
    if (state.mask && state.mask.classList.contains("open")) renderBody();
  }

  let entryBound = false;

  function bindEntry(): void {
    const btn = deps.dom.byId("agentControlBtn");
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
    // A card added/edited from the sidebar while the 角色卡 tab is open: keep the list in step.
    deps.win.on("character:changed", function () {
      if (!(state.mask && state.mask.classList.contains("open") && state.currentTab === "characters")) return;
      if (late.renderCharacterTab) late.renderCharacterTab();
    });
  }

  return { open: open, close: close, switchTab: switchTab, refresh: refresh, renderBody: renderBody, start: start };
}
