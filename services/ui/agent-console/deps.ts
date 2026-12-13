/**
 * The agent console's explicit dependency surface: the document handles and the timers the panel
 * needs, plus the one file allowed to touch them directly.
 *
 * Why this file exists: `tooling/l0/wiring/agent-console.js` used to own the DOM tree, the style
 * injection, the elapsed clock and the permission promises in one classic script. The apply loop is
 * now a typed factory beside the plan engine; this resolver is the only place that names `document`
 * or `window`, and `test/agent-console-deps-gate.test.mjs` keeps it that way.
 *
 * Timers and `Date.now` travel through the port for the same reason the settings slice's DOM does:
 * the clock is part of the console's behaviour (`fmtMs` labels), and a test that wants deterministic
 * elapsed times should not have to monkey-patch the global.
 * @module services/ui/agent-console/deps
 */

/** One console element: `HTMLElement` plus the control members the panel sets directly. */
export interface ConsoleEl extends HTMLElement {
  /** Button disabled state. */
  disabled?: boolean;
  /** Form-control value. */
  value?: string;
}

/** The document half: queries, element creation and the two shell queries. */
export interface ConsoleDom {
  /** `document.querySelector` with the hit narrowed to an element. */
  q(selector: string): ConsoleEl | null;
  /** `document.createElement(tag)`. */
  make(tag: string): ConsoleEl;
  /** `<head>`; absent only in exotic embeddings, where style injection is skipped. */
  head(): HTMLElement | null;
  /** Whether `<html>` carries a class (the mobile shell test). */
  rootHasClass(className: string): boolean;
  /** Narrow an `unknown` container to an element. */
  of(value: unknown): ConsoleEl | null;
  /** Dispatch a document-level custom event (`cfw:perm-pending` / `cfw:perm-resolved`). */
  dispatch(type: string): void;
}

/** The clock and timer half. */
export interface ConsoleWin {
  now(): number;
  setTimeout(fn: () => void, ms: number): number;
  clearTimeout(id: number): void;
  setInterval(fn: () => void, ms: number): number;
  clearInterval(id: number): void;
}

/** One dependency object per console mount. */
export interface AgentConsoleDeps {
  readonly dom: ConsoleDom;
  readonly win: ConsoleWin;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
}

/** `instanceof HTMLElement` with the environment guard the console always carried. */
function elOf(value: unknown): ConsoleEl | null {
  try {
    return value instanceof HTMLElement ? value : null;
  } catch (e) {
    return null;
  }
}

/**
 * Resolve the console dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the console factory.
 */
export function resolveAgentConsoleDeps(): AgentConsoleDeps {
  const dom: ConsoleDom = {
    q(selector: string) {
      try {
        return elOf(document.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    head() {
      return document.head || null;
    },
    rootHasClass(className: string) {
      try {
        return document.documentElement.classList.contains(className);
      } catch (e) {
        return false;
      }
    },
    of(value: unknown) {
      return elOf(value);
    },
    dispatch(type: string) {
      window.dispatchEvent(new CustomEvent(type));
    },
  };

  const win: ConsoleWin = {
    now() {
      return Date.now();
    },
    setTimeout(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    clearTimeout(id: number) {
      window.clearTimeout(id);
    },
    setInterval(fn: () => void, ms: number) {
      return window.setInterval(fn, ms);
    },
    clearInterval(id: number) {
      window.clearInterval(id);
    },
  };

  return {
    dom: dom,
    win: win,
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) {
        // a console mounted before the catalog shows the key for one frame
      }
      return key;
    },
  };
}
