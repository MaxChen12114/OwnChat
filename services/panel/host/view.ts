/**
 * The view machine's DOM half: paint the mode/view state onto the column, switch views, expand,
 * collapse, resize (drag and double-click) and keep the topbar's width variable in step.
 *
 * The rules themselves — which section is visible, whether expanding resets the view, how widths
 * clamp — are pure functions in services/panel/panel-host.ts. This module only calls them and
 * writes the result into the DOM, which is why a state change here is always: mutate state → save →
 * paint → emit.
 * @module services/panel/host/view
 */
import { PANEL_DESKTOP_MIN, PANEL_LS_STATE, PANEL_TOPBAR_TIGHT, PANEL_W_DEFAULT } from "../panel-host";
import { activeKeyOf } from "../panel-host";
import { expandedState } from "../panel-host";
import { viewState } from "../panel-host";
import { widthState } from "../panel-host";
import { all, byId, markNew, of, paneElOf, q } from "./dom";
import type { El } from "./dom";
import type { PanelHostDeps } from "./deps";
import type { PanelHostState } from "./state";
import { emitPanelEvent, trackListener, trackManual, writeStored } from "./state";
import type { PanelPanes } from "./panes";
import type { PanelDetached } from "./detached";

/** Drag bands around the column's left edge, in px. */
const SEAM_W = 10;
const HIT_W = 10;

/**
 * The expanded header's merged row (canvas tab strip + panel buttons). Below this header width the
 * strip would be squeezed to a sliver (five 34 px buttons already take 186 px), so the two halves
 * wrap back into two rows — the narrow-panel fallback, not the default.
 */
const ROW_MERGE_MIN = 350;

export interface PanelView {
  /** Push the mode/view state into the DOM (the old inner `apply`). */
  paint(): void;
  setView(name: unknown): void;
  setExpanded(on: unknown): void;
  setWidth(w: unknown): void;
  /** Persist the view state record. */
  save(): void;
  /** Whether the column is wide enough for the expanded mode (boot's second gate). */
  isDesktop(): boolean;
  /** Recompute the topbar gap variable. */
  refitTopbar(): void;
  /** Reflow hooks: resize listener + ResizeObserver on #app. */
  wireTopbarFit(): void;
  /** Seam drag and double-click reset. */
  bindResize(): void;
  /** Topbar toggle (stage or panel button). */
  bindToggle(): void;
  /** The expanded bar's view/pop/close buttons. */
  bindBar(bar: El | null): void;
}

/** Build the view operations over the shared state. */
export function createPanelView(
  deps: PanelHostDeps,
  state: PanelHostState,
  panes: PanelPanes,
  detached: PanelDetached,
): PanelView {
  function isDesktop(): boolean {
    try {
      return window.innerWidth >= PANEL_DESKTOP_MIN;
    } catch (e) {
      return true;
    }
  }

  function save(): void {
    writeStored(PANEL_LS_STATE, JSON.stringify(state.st));
  }

  function panels(): Record<string, El> {
    const out: Record<string, El> = {};
    const list = all("#rightSidebar .rs-panel");
    for (let i = 0; i < list.length; i++) {
      out[list[i].getAttribute("data-rs-panel")] = list[i];
    }
    return out;
  }

  // The merged header row (tabs + "+" + panel buttons) needs room for both halves. When the panel
  // is narrow the two halves stack again; the class is what CSS keys the fallback on.
  function syncRowMode(): void {
    const header = q("#rightSidebar .rs-header");
    const expanded = document.documentElement.classList.contains("panel-expanded");
    document.documentElement.classList.toggle(
      "panel-row-stack",
      !!header && expanded && header.getBoundingClientRect().width < ROW_MERGE_MIN,
    );
  }

  function refitTopbar(): void {
    syncRowMode();
    const app = byId("app");
    if (app && document.documentElement.classList.contains("panel-expanded")) {
      const gap = Math.round(window.innerWidth - app.getBoundingClientRect().right);
      document.documentElement.style.setProperty("--panel-actual", Math.max(0, gap) + "px");
    }
    if (!app) return;
    const w = app.getBoundingClientRect().width;
    document.documentElement.classList.toggle("topbar-tight", w > 0 && w < PANEL_TOPBAR_TIGHT);
  }

  // Push the mode/view state into the DOM.
  function paint(): void {
    const html = document.documentElement;
    const col = byId("rightSidebar");
    if (!col) return;

    const expanded = state.st.expanded && isDesktop();
    html.classList.toggle("panel-expanded", expanded);
    html.style.setProperty("--panel-w", state.st.width + "px");
    if (expanded) markNew(false);

    if (state.els.bar) state.els.bar.hidden = !expanded;

    const tabs = q("#rightSidebar .rs-tabs");
    if (tabs) tabs.hidden = expanded;

    const ps = panels();
    const activeKey = activeKeyOf(state.st, expanded);
    const active = expanded ? state.st.view : state.st.tab;
    html.setAttribute("data-panel-view", activeKey);

    // 2026-11-30: the strip shares the header row with the bar, so it must own its own visibility
    // (it used to be hidden by its .rs-canvas ancestor). It belongs to the canvas view only:
    // overlay views keep the same row height but drop the tabs, and a hidden strip also closes
    // its page menu.
    const strip = byId("panelTabStrip");
    if (strip) {
      const showStrip = expanded && activeKey === "canvas";
      strip.hidden = !showStrip;
      if (!showStrip) panes.toggleTabMenu(false);
    }

    Object.keys(ps).forEach(function (k) {
      const el = ps[k];
      if (!el) return;
      const show = k === activeKey;
      el.hidden = !show;
      el.classList.toggle("active", show);
    });

    if (state.els.bar) {
      const btns = state.els.bar.querySelectorAll<HTMLElement>("button[data-pv]");
      for (let i = 0; i < btns.length; i++) {
        const on = expanded && btns[i].getAttribute("data-pv") === active && active !== "canvas";
        btns[i].classList.toggle("active", on);
      }
    }

    panes.syncPanes();
    syncRowMode();
    requestAnimationFrame(refitTopbar);
  }

  function setView(name: unknown): void {
    const next = viewState(state.st, name);
    if (next === state.st) return;
    state.st = next;
    save();
    paint();
    emitPanelEvent(state, "view", { view: state.st.view, expanded: state.st.expanded });
  }

  function setExpanded(on: unknown): void {
    state.st = expandedState(state.st, on);
    save();
    paint();
    emitPanelEvent(state, "state", { expanded: state.st.expanded, view: state.st.view, width: state.st.width });
  }

  function setWidth(w: unknown): void {
    state.st = widthState(state.st, w);
    save();
    paint();
    if (state.els.canvasBox && state.frame) {
      const tab = panes.active();
      const pane = tab ? paneElOf(state, tab.id) : null;
      if (pane) state.frame.resize(pane);
    }
  }

  function wireTopbarFit(): void {
    const app = byId("app");
    if (!app) return;
    trackListener(state, window, "resize", function () {
      requestAnimationFrame(refitTopbar);
    });
    if (typeof ResizeObserver === "function") {
      try {
        const ro = new ResizeObserver(function () {
          requestAnimationFrame(refitTopbar);
        });
        ro.observe(app);
        trackManual(state, function () {
          try {
            ro.disconnect();
          } catch (e) {
            /* already gone */
          }
        });
      } catch (e) {
        /* no observer, the resize listener still runs */
      }
    }
    requestAnimationFrame(refitTopbar);
  }

  function bindResize(): void {
    const col = byId("rightSidebar");
    const shell = q(".app-shell");
    if (!col) return;
    let hovered = false;

    function inBand(clientX: number): boolean {
      if (!state.st.expanded || !col) return false;
      const left = col.getBoundingClientRect().left;
      return clientX >= left - SEAM_W && clientX <= left + HIT_W;
    }
    function isControl(e: MouseEvent): boolean {
      const t = of(e.target);
      return !!(t && t.closest("button, input, select, textarea, a, [contenteditable]"));
    }
    function startDrag(e: MouseEvent): void {
      e.preventDefault();
      const startX = e.clientX;
      const startW = state.st.width;
      let moved = false;
      // Pointer events are disabled on every pane while dragging: crossing into an iframe would
      // otherwise stop mousemove on the parent and kill the drag.
      const fs = state.els.canvasBox ? state.els.canvasBox.querySelectorAll<HTMLIFrameElement>("iframe") : [];
      let i = 0;
      for (i = 0; i < fs.length; i++) fs[i].style.pointerEvents = "none";
      document.body.style.cursor = "col-resize";
      document.documentElement.classList.add("panel-resizing");
      function mv(ev: MouseEvent): void {
        moved = true;
        setWidth(startW + (startX - ev.clientX));
      }
      function up(): void {
        document.removeEventListener("mousemove", mv);
        document.removeEventListener("mouseup", up);
        for (i = 0; i < fs.length; i++) fs[i].style.pointerEvents = "";
        document.body.style.cursor = "";
        document.documentElement.classList.remove("panel-resizing");
        if (moved) emitPanelEvent(state, "width", { width: state.st.width });
      }
      trackListener(state, document, "mousemove", mv);
      trackListener(state, document, "mouseup", up);
    }
    function onDown(e: MouseEvent): void {
      if (isControl(e) || !inBand(e.clientX)) return;
      startDrag(e);
    }
    trackListener(state, col, "mousedown", onDown);
    if (shell) {
      trackListener(state, shell, "mousedown", function (e: MouseEvent) {
        if (e.target !== shell) return;
        onDown(e);
      });
    }

    trackListener(state, document, "mousemove", function (e: MouseEvent) {
      const on = inBand(e.clientX);
      if (on === hovered) return;
      hovered = on;
      col.classList.toggle("seam-hover", on);
    });
    trackListener(state, document, "dblclick", function (e: MouseEvent) {
      if (isControl(e) || !inBand(e.clientX)) return;
      setWidth(PANEL_W_DEFAULT);
      emitPanelEvent(state, "width", { width: PANEL_W_DEFAULT });
    });
  }

  function bindToggle(): void {
    const btn = byId("stageToggle") || byId("panelToggle");
    if (!btn) return;
    trackListener(state, btn, "click", function () {
      setExpanded(!state.st.expanded);
    });
  }

  function bindBar(bar: El | null): void {
    if (!bar) return;
    trackListener(state, bar, "click", function (e: MouseEvent) {
      const t = of(e.target);
      const hit = t ? t.closest("button") : null;
      if (!hit) return;
      const pv = hit.getAttribute("data-pv");
      const pa = hit.getAttribute("data-pa");
      if (pv) {
        setView(state.st.view === pv ? "canvas" : pv);
        return;
      }
      if (pa === "pop") {
        detached.popOut();
        return;
      }
      if (pa === "close") {
        setExpanded(false);
        return;
      }
    });
  }

  return {
    paint: paint,
    setView: setView,
    setExpanded: setExpanded,
    setWidth: setWidth,
    save: save,
    isDesktop: isDesktop,
    refitTopbar: refitTopbar,
    wireTopbarFit: wireTopbarFit,
    bindResize: bindResize,
    bindToggle: bindToggle,
    bindBar: bindBar,
  };
}
