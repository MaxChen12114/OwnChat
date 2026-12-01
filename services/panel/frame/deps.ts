/**
 * The content-canvas frame host's explicit dependency surface: the one file allowed to read
 * `document`, `window` and `getComputedStyle` for the iframe host.
 *
 * Why this file exists: `tooling/l0/wiring/panel-frame.js` used to build the frame element, read the
 * six theme variables and register the `message` listener at the point of use. Those pieces are
 * typed factories now (services/panel/frame/state.ts and frame.ts), and
 * `test/panel-frame-deps-gate.test.mjs` keeps this resolver the only platform reader.
 *
 * Cross-document note: the `__stage` / `__stageCall` names stay page globals. They are the protocol
 * an iframe page and the parent document share — the registry in `core/host-api.compat.ts` lives in
 * the main document only, so wrapping them in `hostApi.get/provide` would break `stage_call`.
 * Their text lives in `services/panel/panel-frame.ts` (PANEL_BOOTSTRAP), not here: this file is
 * about the DOM, not about the protocol.
 * @module services/panel/frame/deps
 */

/** An iframe as this slice uses it: attributes, `srcdoc`/`src` and the nested document. */
export interface FrameEl extends HTMLElement {
  src: string;
  srcdoc?: string;
  readonly contentWindow: Window | null;
  readonly contentDocument: Document | null;
}

/** The postMessage end of a mounted frame; `Window` is structurally assignable to it. */
export interface FrameWindow {
  postMessage(message: unknown, targetOrigin: string): void;
}

/** The document half of the seam. */
export interface FrameDom {
  /** A fresh `<iframe>`; the caller sets class/title/loading before mounting it. */
  makeFrame(): FrameEl;
  make(tag: string): HTMLElement;
  textNode(value: string): Node;
  /** Whether a box currently holds the frame element (not a `<pre>`/notice). */
  hasFrame(root: HTMLElement): boolean;
  /** The mounted frame's window, or null when it has none (detached / not yet attached). */
  frameWindow(root: HTMLElement): FrameWindow | null;
  /** The `--bg`/`--panel`/… values of the page, already trimmed and prefix-stripped. */
  themeVars(names: readonly string[]): Record<string, string>;
  /** The cross-frame `message` subscription; registered once per page. */
  onWin(type: string, listener: (event: MessageEvent) => void): void;
  open(url: string, target: string, features: string): void;
}

/** The two timer calls the load heuristic needs. */
export interface FrameClock {
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number | null): void;
}

export interface FrameDeps {
  readonly dom: FrameDom;
  readonly clock: FrameClock;
}

/** `postMessage` presence is the only member this slice calls on a frame's window. */
function isFrameWindow(value: unknown): value is FrameWindow {
  return value !== null && typeof value === "object" && typeof Reflect.get(value, "postMessage") === "function";
}

/** `iframe.pframe` under a box, as an element, or null. */
function frameElementOf(root: HTMLElement): Element | null {
  try {
    return root.querySelector("iframe.pframe");
  } catch (e) {
    return null;
  }
}

/**
 * Resolve the frame dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the frame product factory.
 */
export function resolveFrameDeps(): FrameDeps {
  const dom: FrameDom = {
    makeFrame(): FrameEl {
      return document.createElement("iframe");
    },
    make(tag: string): HTMLElement {
      return document.createElement(tag);
    },
    textNode(value: string): Node {
      return document.createTextNode(value);
    },
    hasFrame(root: HTMLElement): boolean {
      return frameElementOf(root) !== null;
    },
    frameWindow(root: HTMLElement): FrameWindow | null {
      const el = frameElementOf(root);
      if (!el) return null;
      const win: unknown = Reflect.get(el, "contentWindow");
      return isFrameWindow(win) ? win : null;
    },
    themeVars(names: readonly string[]): Record<string, string> {
      const out: Record<string, string> = {};
      try {
        const cs = window.getComputedStyle(document.documentElement);
        for (let i = 0; i < names.length; i++) {
          const key = names[i];
          const value = cs.getPropertyValue(key);
          if (value) out[key.replace(/^--/, "")] = value.trim();
        }
      } catch (e) {
        /* a headless harness has no computed style: send an empty theme */
      }
      return out;
    },
    onWin(type: string, listener: (event: MessageEvent) => void): void {
      window.addEventListener(type, listener);
    },
    open(url: string, target: string, features: string): void {
      try {
        window.open(url, target, features);
      } catch (e) {
        /* a popup blocker is a valid answer; the notice button stays put */
      }
    },
  };

  const clock: FrameClock = {
    setTimeout(fn: () => void, ms: number): number {
      return window.setTimeout(fn, ms);
    },
    clearTimeout(id: number | null): void {
      if (id !== null) window.clearTimeout(id);
    },
  };

  return { dom: dom, clock: clock };
}
