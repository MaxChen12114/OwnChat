/**
 * The content-canvas frame element: creation, the load/timeout heuristics, the bootstrap injection
 * into a same-origin document, and the message subscription relay.
 *
 * Every function here is the old `tooling/l0/wiring/panel-frame.js` body with its platform reads
 * routed through {@link FrameDeps}. What stayed put: the attribute order in {@link applyMode} (clear
 * first, then set — a mode switch must not leave a stale sandbox behind), the 3500ms "this is a hint,
 * not a verdict" notice, the theme envelope contents, and the `__panel` version filter on incoming
 * messages.
 *
 * Security decisions (which sandbox a payload gets, the envelope) are in services/panel/panel-frame.ts
 * and are called, never re-derived, here.
 * @module services/panel/frame/frame
 */
import { PANEL_BOOTSTRAP, PANEL_FRAME_VERSION, inferPanelMode, isTextOnlySpec, panelEnvelope, panelSandbox, panelSrcDoc, visibilityEnvelope } from "../panel-frame";
import type { PanelFrameSpec, PanelMode } from "../panel-frame";
import type { FrameDeps, FrameEl } from "./deps";
import type { FrameEvent, FrameHandler, FrameState } from "./state";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The readiness hint only: a cross-origin refusal cannot be probed, so this never decides. */
const LOAD_TIMEOUT_MS = 3500;

/** `inferPanelMode`'s three answers, spelled once so the frame code does not repeat literals. */
export const FRAME_MODES = { trusted: "trusted", hostHtml: "host-html", external: "external" } as const;

/** The six variables a framed page receives in its `ready` envelope. */
const THEME_VARS = ["--bg", "--panel", "--border", "--text", "--muted", "--accent"];

/** What `mount` reports to the tab host. */
export interface FrameMountResult {
  mode: string;
  title: string;
  url: string;
}

/** What `current` reports for a mounted box. */
export interface FrameCurrent {
  mode: string;
  title: string;
  loaded: boolean;
}

/** The frame surface the tab host calls; the same members the old global exposed. */
export interface FrameController {
  mount(box: HTMLElement | null, spec: PanelFrameSpec | null | undefined): FrameMountResult | null;
  unmount(box: HTMLElement | null): void;
  current(box: HTMLElement | null): FrameCurrent | null;
  post(box: HTMLElement | null, msg: unknown): boolean;
  resize(box: HTMLElement | null): void;
  setVisible(box: HTMLElement | null, visible: unknown): boolean;
  hasFrame(box: HTMLElement | null): boolean;
  on(handler: unknown): () => void;
}

/**
 * The old wiring's private escaper. Kept verbatim: `panelSrcDoc` composes the payload itself and
 * nothing calls this today, but a future notice/attribute path in this file is expected to use it
 * rather than a second, differently-behaved escaper.
 */
function esc(s: unknown): string {
  return String(s == null ? "" : s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;");
}

/** `typeof value === "function"` as a narrowing guard; a subscriber is any callable. */
function isHandler(value: unknown): value is FrameHandler {
  return typeof value === "function";
}

/**
 * Build the frame controller over one dependency object.
 * @param deps The DOM and timer ports (services/panel/frame/deps.ts).
 * @param state The subscriber list and the bound flag for this page.
 * @returns The eight frame members.
 */
export function createFrameController(deps: FrameDeps, state: FrameState): FrameController {
  const dom = deps.dom;
  const clock = deps.clock;

  /** Deliver one parsed event to every subscriber; one throwing subscriber must not stop the rest. */
  function emit(ev: FrameEvent): void {
    for (let i = 0; i < state.handlers.length; i++) {
      try {
        state.handlers[i](ev);
      } catch (e) {
        /* 单个订阅者异常不打断其他订阅者 */
      }
    }
  }

  /** Bind the page's `message` listener on first use, and never twice. */
  function bindWindowOnce(): void {
    if (state.winBound) return;
    state.winBound = true;
    dom.onWin("message", function (e: MessageEvent) {
      const d: unknown = e.data;
      if (!d || typeof d !== "object") return;
      if (Reflect.get(d, "__panel") !== PANEL_FRAME_VERSION) return;
      const type = String(Reflect.get(d, "type") || "");
      if (!type) return;
      emit({ type: type, data: Reflect.get(d, "data") || {}, origin: e.origin, source: e.source });
    });
  }

  /**
   * Write the iframe attributes per trust tier. Clear first, then set: a mode switch must not leave
   * a stale sandbox behind. What each tier grants lives in the service's `panelSandbox()`.
   */
  function applyMode(f: FrameEl, spec: PanelFrameSpec): PanelMode {
    const mode = inferPanelMode(spec);
    const attrs = panelSandbox(mode);
    f.removeAttribute("srcdoc");
    f.removeAttribute("src");
    f.removeAttribute("referrerpolicy");
    f.setAttribute("sandbox", attrs.sandbox);
    if (attrs.referrerpolicy) f.setAttribute("referrerpolicy", attrs.referrerpolicy);
    if (mode === FRAME_MODES.hostHtml) {
      f.srcdoc = panelSrcDoc(spec.html);
    } else {
      f.src = String(spec.url || "about:blank");
    }
    return mode;
  }

  function clearBox(box: HTMLElement | null): void {
    if (!box) return;
    try {
      domSvc.clear(box);
    } catch (e) {
      /* a box owned by another document refuses the write; nothing to clear */
    }
    delete box.dataset.pframeMode;
    delete box.dataset.pframeTitle;
  }

  function showNotice(box: HTMLElement, text: string, actionLabel: string, actionFn: () => void): void {
    const n = dom.make("div");
    n.className = "pframe-notice";
    n.textContent = text;
    if (actionLabel && actionFn) {
      const b = dom.make("button");
      b.setAttribute("type", "button");
      b.className = "pframe-notice-btn";
      b.textContent = actionLabel;
      b.addEventListener("click", actionFn);
      n.appendChild(dom.textNode(" "));
      n.appendChild(b);
    }
    box.appendChild(n);
  }

  /** Same-origin only: a cross-origin document is unreadable by design, the page ships its own client. */
  function injectBootstrap(f: FrameEl | null, mode: PanelMode): void {
    if (!f) return;
    try {
      if (mode === FRAME_MODES.trusted && f.contentDocument) {
        const d = f.contentDocument;
        if (d && d.documentElement && !d.documentElement.dataset.stageCall) {
          d.documentElement.dataset.stageCall = "1";
          const s = d.createElement("script");
          s.textContent = PANEL_BOOTSTRAP;
          (d.head || d.documentElement).appendChild(s);
        }
      }
    } catch (e) {
      /* 跨源读不到 document —— 按设计如此，页面自带 client 脚本即可 */
    }
  }

  function mount(box: HTMLElement | null, spec: PanelFrameSpec | null | undefined): FrameMountResult | null {
    if (!box) return null;
    const s: PanelFrameSpec = spec || {};
    bindWindowOnce();
    clearBox(box);

    const title = String(s.title || "");

    // Plain text: no iframe — the smallest attack surface when no script is needed.
    if (isTextOnlySpec(s)) {
      const pre = dom.make("pre");
      pre.className = "pframe-text";
      pre.textContent = String(s.text);
      box.appendChild(pre);
      box.dataset.pframeMode = "text";
      box.dataset.pframeTitle = title;
      return { mode: "text", title: title, url: "" };
    }

    const f = dom.makeFrame();
    f.className = "pframe";
    f.setAttribute("title", title || "内容画布");
    f.setAttribute("loading", "lazy");
    const mode = applyMode(f, s);

    let loaded = false;
    let timer: number | null = null;

    f.addEventListener("load", function () {
      loaded = true;
      if (timer) {
        clock.clearTimeout(timer);
        timer = null;
      }
      box.dataset.pframeLoaded = "1";
      injectBootstrap(f, mode);
      // Parent -> canvas: handshake, initial size, theme.
      post(
        box,
        panelEnvelope("ready", {
          title: title,
          mode: mode,
          w: box.clientWidth,
          h: box.clientHeight,
          theme: dom.themeVars(THEME_VARS),
        }),
      );
      emit({ type: "frame:load", data: { mode: mode, title: title } });
    });

    box.appendChild(f);
    box.dataset.pframeMode = mode;
    box.dataset.pframeTitle = title;
    delete box.dataset.pframeLoaded;

    // Timeout heuristic: a hint only, never a verdict — a cross-origin refusal cannot be probed.
    if (mode !== FRAME_MODES.hostHtml) {
      timer = clock.setTimeout(function () {
        if (loaded) return;
        showNotice(box, "这块内容可能拒绝被嵌入（或网络较慢）。", "新窗打开", function () {
          dom.open(String(s.url || ""), "_blank", "noopener");
        });
      }, LOAD_TIMEOUT_MS);
    }

    return { mode: mode, title: title, url: String(s.url || "") };
  }

  function unmount(box: HTMLElement | null): void {
    if (!box) return;
    clearBox(box);
  }

  function current(box: HTMLElement | null): FrameCurrent | null {
    if (!box || !box.dataset.pframeMode) return null;
    return {
      mode: box.dataset.pframeMode,
      title: box.dataset.pframeTitle || "",
      loaded: box.dataset.pframeLoaded === "1",
    };
  }

  function post(box: HTMLElement | null, msg: unknown): boolean {
    if (!box) return false;
    const f = dom.frameWindow(box);
    if (!f) return false;
    try {
      f.postMessage(msg, "*");
      return true;
    } catch (e) {
      return false;
    }
  }

  function resize(box: HTMLElement | null): void {
    if (!box) return;
    post(box, panelEnvelope("resize", { w: box.clientWidth, h: box.clientHeight }));
  }

  // Pause/resume signal for a background pane. Pages that animate or poll should listen for
  // `{__panel:1,type:"visibility",data:{visible}}`; a page that ignores it is still torn down by the
  // host's live-frame cap, so this is an optimisation, not the safety boundary.
  function setVisible(box: HTMLElement | null, visible: unknown): boolean {
    if (!box) return false;
    return post(box, visibilityEnvelope(visible === true));
  }

  function hasFrame(box: HTMLElement | null): boolean {
    return !!(box && dom.hasFrame(box));
  }

  function on(handler: unknown): () => void {
    if (!isHandler(handler)) return function () {};
    state.handlers.push(handler);
    bindWindowOnce();
    return function () {
      const i = state.handlers.indexOf(handler);
      if (i >= 0) state.handlers.splice(i, 1);
    };
  }

  return {
    mount,
    unmount,
    current,
    post,
    resize,
    setVisible,
    hasFrame,
    on,
  };
}
