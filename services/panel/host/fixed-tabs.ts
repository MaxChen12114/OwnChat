/**
 * The fixed strip: the three pinned tabs (活动 / 群聊 / 状态) rendered from `PANEL_VIEWS`, and the
 * selection path a click and an automatic move share.
 *
 * It lives here (not in the page) so the three views are declared exactly once, in the service.
 * `selectTab` is the one place that moves the highlight and the visible panel together — when each
 * module painted its own copy, the next paint re-showed the old panel under a new tab.
 * @module services/panel/host/fixed-tabs
 */
import { PANEL_VIEWS, tabState } from "../panel-host";
import { all, byId, esc, iconSvg, q } from "./dom";
import type { PanelHostDeps } from "./deps";
import type { PanelHostState } from "./state";
import { emitPanelEvent, trackListener } from "./state";
import type { PanelView } from "./view";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


export interface PanelFixedTabs {
  /** Re-render the strip from `PANEL_VIEWS` with the stored tab highlighted. */
  renderFixedTabs(): void;
  /** Adopt a tab, optionally without persisting (an automatic move must not survive a reload). */
  selectTab(name: unknown, opts?: { persist?: boolean }): void;
  /** Bind one click per rendered tab. */
  bindTabs(): void;
}

/** Build the fixed-strip operations over the shared state. */
export function createPanelFixedTabs(
  deps: PanelHostDeps,
  state: PanelHostState,
  view: PanelView,
): PanelFixedTabs {
  function renderFixedTabs(): void {
    const box = byId("rsTabs") || q("#rightSidebar .rs-tabs");
    if (!box) return;
    const frag = domSvc.frag();
    PANEL_VIEWS.forEach(function (entry) {
      const on = entry.tab === state.st.tab;
      const btn = domSvc.el("button", {
        class: "rs-tab" + (on ? " active" : ""),
        attrs: { "data-rs-tab": entry.tab, role: "tab", "aria-selected": on ? "true" : "false", type: "button" },
      });
      btn.appendChild(domSvc.htmlTrusted(iconSvg(deps, entry.icon), "icon:repository-table"));
      btn.appendChild(domSvc.el("span", {}, entry.label));
      btn.appendChild(domSvc.el("span", { class: "rs-dot", attrs: { "aria-hidden": "true" } }));
      frag.appendChild(btn);
    });
    domSvc.setHtml(box, frag);
  }

  function selectTab(name: unknown, opts?: { persist?: boolean }): void {
    const persist = !(opts && opts.persist === false);
    state.st = tabState(state.st, name);
    if (persist) view.save();
    view.paint();
    const list = all("#rightSidebar .rs-tab");
    for (let i = 0; i < list.length; i++) {
      const on = list[i].getAttribute("data-rs-tab") === state.st.tab;
      list[i].classList.toggle("active", on);
      list[i].setAttribute("aria-selected", on ? "true" : "false");
      // Looking at a tab clears its unread dot. The rule (`clearActivity`) is owned by
      // services/ui/right-sidebar-tabs.ts; that module's own clear only reaches the buttons it
      // snapshotted, which are none — this strip is rendered from PANEL_VIEWS.
      if (on) list[i].classList.remove("has-activity");
    }
    if (persist) emitPanelEvent(state, "tab", { tab: state.st.tab });
  }

  function bindTabs(): void {
    const list = all("#rightSidebar .rs-tab");
    if (!list.length) return;
    for (let i = 0; i < list.length; i++) {
      const btn = list[i];
      trackListener(state, btn, "click", function () {
        selectTab(btn.getAttribute("data-rs-tab"));
      });
    }
  }

  return { renderFixedTabs: renderFixedTabs, selectTab: selectTab, bindTabs: bindTabs };
}
