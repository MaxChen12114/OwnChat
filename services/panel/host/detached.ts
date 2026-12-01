/**
 * The detached window: `?panel=1` is the same index.html taking over as a full-screen mirror, and
 * "拉出" opens it as a popup (web) or a native window (desktop shell).
 *
 * Mirrors the ACTIVE tab only. Mirroring the whole tab set would need a second tab strip in the
 * detached window; the owner ruled that cost is not worth it. Transport is a BroadcastChannel with
 * the `cfw_panel_current_v1` storage record as the fallback, which is what makes the mirror survive
 * a reload of either side.
 * @module services/panel/host/detached
 */
import { PANEL_LS_CURRENT } from "../panel-host";
import { make, q } from "./dom";
import type { PanelHostDeps, PanelSpec } from "./deps";
import type { PanelHostState } from "./state";
import { emitPanelEvent, trackListener, trackTimer, writeStored } from "./state";
import type { PanelPanes } from "./panes";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** One message on the mirror channel. */
interface MirrorMessage {
  kind: string;
  spec?: PanelSpec | null;
  at?: number;
}

export interface PanelDetached {
  /** The one channel, created on first use (null when BroadcastChannel is unavailable). */
  ensureChannel(): BroadcastChannel | null;
  /** The active tab as a frame spec; null when the canvas is empty. */
  activeSpec(): PanelSpec | null;
  /** Publish the active tab for the mirror; the main window is the only publisher. */
  publishCurrent(): void;
  /** "拉出": native window on the desktop shell, `window.open` on the web. */
  popOut(): void;
  /** The `?panel=1` overlay: one title bar plus the mirrored frame. */
  bootWindow(): void;
}

/** Build the mirror transport over the shared state. */
export function createPanelDetached(deps: PanelHostDeps, state: PanelHostState, panes: PanelPanes): PanelDetached {
  function ensureChannel(): BroadcastChannel | null {
    if (state.broadcast) return state.broadcast;
    try {
      state.broadcast = new BroadcastChannel("cfw-panel");
    } catch (e) {
      return null;
    }
    trackListener(state, state.broadcast, "message", function (e: MessageEvent) {
      const d: MirrorMessage = e.data || { kind: "" };
      if (d.kind === "ask" && !state.isPanelWindow) publishCurrent();
    });
    return state.broadcast;
  }

  function activeSpec(): PanelSpec | null {
    const tab = panes.active();
    if (!tab) return null;
    const c = deps.tabs.contentOf(tab, state.pages);
    const spec: PanelSpec = { title: c.title || tab.title, mode: c.mode };
    if (c.url) spec.url = c.url;
    if (c.html) spec.html = c.html;
    if (c.text) spec.text = c.text;
    if (c.chrome) spec.chrome = c.chrome;
    return spec;
  }

  function publishCurrent(): void {
    if (state.isPanelWindow) return; // only the main window publishes
    const msg: MirrorMessage = { kind: "current", spec: activeSpec(), at: Date.now() };
    const ch = ensureChannel();
    if (ch) {
      try {
        ch.postMessage(msg);
      } catch (e) {
        /* a closed channel only loses this publish */
      }
    }
    writeStored(PANEL_LS_CURRENT, JSON.stringify(msg));
  }

  function popOut(): void {
    // The Tauri webview does not implement window.open (it returns null), so the desktop shell opens
    // a native window through the open_panel_window command. The web keeps window.open.
    const url = location.origin + location.pathname + "?panel=1&t=" + Date.now();
    const invoke = deps.tauri ? deps.tauri.invokeOrNull() : null;
    if (invoke) {
      invoke("open_panel_window", { url: url }).then(function () {
        publishCurrent();
      }).catch(function () {
        emitPanelEvent(state, "popup-blocked", {});
      });
      return;
    }
    try {
      state.popupWin = window.open(url, "ownchat_panel", "width=480,height=780");
    } catch (e) {
      state.popupWin = null;
    }
    if (!state.popupWin) {
      emitPanelEvent(state, "popup-blocked", {});
      return;
    }
    publishCurrent();
  }

  // Detached-window mode: a full-screen overlay that renders the mirrored tab plus one title bar.
  function bootWindow(): void {
    document.documentElement.classList.add("panel-window");
    const wrap = make("div");
    wrap.id = "panelWindow";
    domSvc.setHtml(
      wrap,
      domSvc.htmlRaw(
        '<div class="pw-bar"><span class="pw-title">内容面板</span><button class="pw-close" type="button" title="关闭窗口">×</button></div><div class="pw-body"><div class="pframe-box" id="panelWinBox"></div></div>',
      ),
    );
    document.body.appendChild(wrap);

    const box = q("#panelWinBox", wrap);
    const titleEl = q(".pw-title", wrap);
    // The mirror boots before the controller's frame snapshot exists (the old `frame` variable was
    // still null on this path and bootWindow read `global.panelSvcFrame` directly), so read the
    // live port here.
    const f = deps.frame;

    trackListener(state, q(".pw-close", wrap), "click", function () {
      // In the desktop shell window.close() does nothing to a native window, so the shell command
      // closes it.
      const invoke = deps.tauri ? deps.tauri.invokeOrNull() : null;
      if (invoke) {
        invoke("close_panel_window").catch(function () {
          try {
            window.close();
          } catch (e) {
            /* the shell still owns the window */
          }
        });
        return;
      }
      try {
        window.close();
      } catch (e) {
        /* popups opened by script may refuse */
      }
    });

    function applySpec(spec: PanelSpec | null | undefined): void {
      if (!f || !box) return;
      if (!spec) {
        f.unmount(box);
        if (titleEl) titleEl.textContent = "内容面板";
        return;
      }
      f.mount(box, spec);
      if (titleEl) titleEl.textContent = spec.title || (spec.url ? "内容" : "内联内容");
      f.resize(box);
    }

    const ch = ensureChannel();
    if (ch) {
      trackListener(state, ch, "message", function (e: MessageEvent) {
        const d: MirrorMessage = e.data || { kind: "" };
        if (d.kind === "current") applySpec(d.spec);
      });
    }
    trackListener(state, window, "storage", function (e: StorageEvent) {
      if (e.key !== PANEL_LS_CURRENT || !e.newValue) return;
      try {
        const o: MirrorMessage = JSON.parse(e.newValue);
        if (o && o.kind === "current") applySpec(o.spec);
      } catch (err) {
        /* a corrupt record is ignored; the channel or the next publish fixes it */
      }
    });

    try {
      const cached: MirrorMessage = JSON.parse(localStorage.getItem(PANEL_LS_CURRENT) || "null");
      if (cached && cached.kind === "current") applySpec(cached.spec);
    } catch (e) {
      /* no cached record */
    }
    try {
      if (ch) ch.postMessage({ kind: "ask", at: Date.now() });
    } catch (e) {
      /* channel closed between creation and the ask */
    }
    trackTimer(state, function () {
      try {
        if (ch) ch.postMessage({ kind: "ask", at: Date.now() });
      } catch (e) {
        /* same */
      }
    }, 800);

    trackListener(state, window, "resize", function () {
      if (f && box) f.resize(box);
    });
    if (f && box) f.resize(box);
  }

  return {
    ensureChannel: ensureChannel,
    activeSpec: activeSpec,
    publishCurrent: publishCurrent,
    popOut: popOut,
    bootWindow: bootWindow,
  };
}
