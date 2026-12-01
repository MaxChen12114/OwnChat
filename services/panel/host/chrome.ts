/**
 * The chrome bar: the row of page-owned buttons at the top of the canvas.
 *
 * `tool.json`'s `chrome` string says "this page owns a chrome bar"; the page then sends the buttons
 * over the frame channel (`{__panel:1, type:"chrome", data:{items}}`). No definitions are hardcoded
 * here, which is why this module can be small: it renders what the page declared, forwards clicks
 * and reconciles the two sticky buttons (skin / run) with the state the page reports.
 * @module services/panel/host/chrome
 */
import { byId, esc, paneElOf, q } from "./dom";
import type { El } from "./dom";
import type { ChromeItem, FrameEventData, PanelHostDeps } from "./deps";
import type { PanelHostState } from "./state";
import { trackListener } from "./state";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

export interface PanelChrome {
  /** Replace the bar's buttons with the page's declaration; empty/hidden when it owns none. */
  setChromeItems(items: ChromeItem[] | undefined): void;
  /** Drop the previous page's buttons when the active tab's `chrome` kind differs. */
  updateChrome(): void;
  /** Wire the bar's one delegated click handler. */
  bindChrome(): void;
  /** Reconcile the skin / run buttons with the page-reported state. */
  onFrameState(data: FrameEventData | undefined): void;
}

/** One item's markup: a segmented group, a toggle or a plain command button. */
function chromeItemNode(item: ChromeItem | null | undefined): HTMLElement | null {
  if (!item || typeof item !== "object") return null;
  if (item.type === "seg" && Array.isArray(item.items)) {
    const seg = domSvc.el("span", { class: "seg" });
    item.items.forEach(function (b) {
      seg.appendChild(domSvc.el("button", { attrs: { type: "button", "data-cmd": b.cmd, "data-val": b.val } }, String(b.text == null ? "" : b.text)));
    });
    return seg;
  }
  const btn = domSvc.el(
    "button",
    { attrs: { type: "button", "data-cmd": item.cmd, "data-tgl": item.toggle ? "1" : undefined } },
    String(item.text == null ? "" : item.text),
  );
  if (item.toggle) btn.className = "tgl on";
  return btn;
}

/** Build the chrome bar's four operations over the shared state. */
export function createPanelChrome(deps: PanelHostDeps, state: PanelHostState): PanelChrome {
  const tabs = deps.tabs;

  function activeContent() {
    const tab = tabs.active(state.tset);
    return tab ? tabs.contentOf(tab, state.pages) : null;
  }

  function setChromeItems(items: ChromeItem[] | undefined): void {
    const bar = byId("panelChrome");
    if (!bar) return;
    const content = activeContent();
    if (!content || !content.chrome || !Array.isArray(items) || items.length === 0) {
      bar.hidden = true;
      domSvc.clear(bar);
      return;
    }
    bar.hidden = false;
    const frag = domSvc.frag();
    items.forEach(function (item) {
      const node = chromeItemNode(item);
      if (node) frag.appendChild(node);
    });
    domSvc.setHtml(bar, frag);
  }

  function updateChrome(): void {
    const bar = byId("panelChrome");
    if (!bar) return;
    const content = activeContent();
    const kind = content && content.chrome ? content.chrome : "";
    // A different page owns the bar: drop the previous page's buttons. The new page declares its
    // own through the `chrome` message; until then the bar stays hidden instead of flashing empty.
    if (bar.getAttribute("data-chrome") !== kind) {
      bar.hidden = true;
      domSvc.clear(bar);
      bar.setAttribute("data-chrome", kind);
    }
  }

  function bindChrome(): void {
    const bar = byId("panelChrome");
    if (!bar) return;
    trackListener(state, bar, "click", function (e: MouseEvent) {
      const hit = e.target instanceof Element ? e.target.closest("button[data-cmd]") : null;
      const b = hit instanceof HTMLElement ? hit : null;
      if (!b) return;
      const cmd = b.getAttribute("data-cmd");
      const payload: { name: string | null; value?: unknown } = { name: cmd };
      if (b.hasAttribute("data-tgl")) {
        const on = !b.classList.contains("on");
        b.classList.toggle("on", on);
        payload.value = on;
      } else if (b.hasAttribute("data-val")) {
        payload.value = b.getAttribute("data-val");
      }
      const tab = tabs.active(state.tset);
      const pane: El | null = tab ? paneElOf(state, tab.id) : null;
      if (pane && state.frame) state.frame.post(pane, { __panel: 1, type: "command", data: payload });
    });
  }

  function onFrameState(data: FrameEventData | undefined): void {
    const bar = byId("panelChrome");
    if (!bar || !data) return;
    if (data.skin) {
      const list = bar.querySelectorAll<HTMLElement>('button[data-cmd="skin"]');
      for (let i = 0; i < list.length; i++) {
        list[i].classList.toggle("on", list[i].getAttribute("data-val") === data.skin);
      }
    }
    if (typeof data.running === "boolean") {
      const r = q('button[data-cmd="run"]', bar);
      if (r) r.classList.toggle("on", data.running);
    }
  }

  return { setChromeItems: setChromeItems, updateChrome: updateChrome, bindChrome: bindChrome, onFrameState: onFrameState };
}
