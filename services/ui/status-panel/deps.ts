/**
 * The status panel's dependency surface: the document, the timers, the one localStorage key the
 * panel owns, and the sibling services the snapshot reads through.
 *
 * Why this file exists: `tooling/l0/wiring/status-panel.js` used to own the stylesheet, the
 * skeleton, the mount, the input wiring and the 2s refresh loop, and it read eleven globals
 * (`escapeSvc`, `appSvc`, `lorebookSvc`, `skillsSvc`, `characterSvc`, `attachSvc`, `syncSvc`,
 * `convSummarySvc`, `runtimeCore`, `APP_CTX_EXACT`, `APP_CTX_HINTS`) plus `hostApi.cost` wherever it
 * needed one. The mount/render/refresh behaviours are typed factories under this directory now;
 * this resolver is the only reader, and every sibling is a *getter* so a module that mounts later
 * still answers — the boot order is not the dependency order.
 *
 * The contract half stays explicit: the panel only *reads* `hostApi.cost` and never publishes a
 * frozen name of its own (the `sp*` exports are plain globals, not `window.__*` contracts).
 * @module services/ui/status-panel/deps
 */

/** One panel element: `HTMLElement` plus the control members the mount writes. */
export interface PanelEl extends HTMLElement {
  /** Mount-once guard: the skeleton is built only on the first pass. */
  __spDone?: boolean;
  /** Per-host 7/30-day range; deliberately not persisted. */
  __spRange?: number;
  /** Last HTML written into one section; unchanged content skips the DOM write. */
  __spLast?: string;
  /** The manual-limit input's live value (the mount reads and writes it). */
  value?: string | number;
}

/** A usage snapshot as the usage card reads it. */
export interface UsageFacade {
  summary?: Record<string, unknown> | null;
  series(range: number): { label?: string; total?: number }[];
  modelSeries(range: number, top: number): { name?: string; points?: number[] }[];
  heatmap(weeks: number): { level?: number; label?: string }[];
}

/** The app facade's read-only half (`window.appSvc`). */
export interface AppFacade {
  estimateTokens?(text: string): number;
  getSessionMessages?(): unknown[] | null;
  getLastRequestStats?(): unknown;
  attFileTokens?(msg: unknown): number | null;
  getActiveConvId?(): string;
}

/** The runtime container half the panel prints; a page without it shows "未接线". */
export interface RuntimeCoreFacade {
  host?: { status?(): unknown };
}

/** What asking the container produced: no container / the call threw / a snapshot (which may be
 * `null`, printed as an empty section exactly like the old wiring). */
export type RuntimeProbe =
  | { kind: "missing" }
  | { kind: "error" }
  | { kind: "ok"; status: unknown };

/** The panel's own localStorage key: the manual context-window override. */
export const LS_CTX_WINDOW = "cfw_ctx_window_v1";

/** A handle is an element when it can take listeners; the vm harnesses build plain objects. */
function isEl(value: unknown): value is PanelEl {
  if (!value || typeof value !== "object") return false;
  return "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
export function panelElOf(value: unknown): PanelEl | null {
  return isEl(value) ? value : null;
}

/** `target.closest(selector)` for an event target that may not be an element at all
 * (a text node, `null`, the window). The mount's click delegation reads it. */
export function closestOf(target: unknown, selector: string): PanelEl | null {
  if (!target || typeof target !== "object" || !("closest" in target)) return null;
  const fn = target.closest;
  if (typeof fn !== "function") return null;
  return panelElOf(fn.call(target, selector));
}

/** A record read used for the late-bound facades. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * The whole slice's platform surface.
 *
 * `doc` is the live document (like the composer slice): every factory reads it at the call that
 * needs it, so a harness that installs the fake after resolve still works, and the modules keep
 * `document.` out of their own text — the dependency gate measures that.
 */
export interface StatusPanelDeps {
  readonly doc: Document;
  /** `document.getElementById` narrowed to the panel's element shape. */
  byId(id: string): PanelEl | null;
  /** `document.querySelector` on the document (the composer anchor and the row queries). */
  q(selector: string): PanelEl | null;
  /** Elements matching a selector anywhere in the document. */
  qAll(selector: string): PanelEl[];
  /** The shared escape port (`escapeSvc.esc`), with the identity fallback of the old reader. */
  esc(value: unknown): string;
  /** `Date.now()`, injected so the relative-time rows stay testable. */
  now(): number;
  /** The 2s refresh timer; a harness answers a no-op handle. */
  every(fn: () => void, ms: number): unknown;
  /** `window.addEventListener` (storage/focus). */
  onWin(type: string, listener: () => void): void;
  /** `document.addEventListener` (visibilitychange, DOMContentLoaded). */
  onDoc(type: string, listener: () => void): void;
  /** The document's readyState, read at start. */
  readyState(): string;
  /** The one localStorage key this slice owns: read, write, clear. */
  ctxWindowRaw(): string | null;
  setCtxWindowRaw(value: string): void;
  clearCtxWindowRaw(): void;
  /** Keys the snapshot reads (presets / summary trigger / mode). */
  storageGet(key: string): string | null;
  /** The key-value store the snapshot reads through. */
  storage(): { getItem(key: string): string | null };
  /** `#modelSel`'s value, then the `cfw_model` storage fallback. */
  modelIdFromSelect(): string;
  modelIdFromStorage(): string;
  /** The worker's exact window map and hint table (injected into the page, never fetched). */
  ctxExact(): unknown;
  ctxHints(): unknown;
  /** The sibling services (getters: several mount after this script). */
  app(): AppFacade | null;
  lorebook(): unknown;
  skills(): unknown;
  character(): unknown;
  attach(): unknown;
  sync(): unknown;
  cost(): unknown;
  convSummary(): unknown;
  /** The container's own read-out; `missing`/`error` are the two failures the card prints. */
  runtimeProbe(): RuntimeProbe;
  /** Re-render on class/style/hidden flips of the host or its parent (tab switches). */
  observeAttributes(target: PanelEl, listener: () => void): void;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
  /** Run once the active catalog is ready; runs now when there is no engine. */
  copyReady(fn: () => void): void;
}

/** Read one `window.<service>` value without breaking boot when the page lacks it. */
function safeRead(read: () => unknown): unknown {
  try {
    return read();
  } catch (e) {
    return undefined;
  }
}

/**
 * Resolve the panel's dependency object from the browser globals.
 * @returns The dependency object `startStatusPanel` mounts the product with.
 */
export function resolveStatusPanelDeps(): StatusPanelDeps {
  const doc = window.document;
  const get = (key: string): string | null => {
    try {
      return window.localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  };
  const set = (key: string, value: string): void => {
    try {
      window.localStorage.setItem(key, value);
    } catch (e) {
      // private mode: the value simply does not persist
    }
  };
  const del = (key: string): void => {
    try {
      window.localStorage.removeItem(key);
    } catch (e) {
      // private mode
    }
  };
  return {
    get doc() {
      return window.document;
    },
    byId(id: string) {
      try {
        return panelElOf(window.document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    q(selector: string) {
      try {
        return panelElOf(window.document.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    qAll(selector: string) {
      const out: PanelEl[] = [];
      try {
        const nodes = window.document.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = panelElOf(nodes[i]);
          if (el) out.push(el);
        }
      } catch (e) {
        return [];
      }
      return out;
    },
    esc(value: unknown) {
      const svc: unknown = safeRead(() => window.hostApi.service("escapeSvc"));
      if (isRecord(svc) && typeof svc.esc === "function") return String(svc.esc(value));
      return String(value);
    },
    now() {
      return Date.now();
    },
    every(fn: () => void, ms: number) {
      return window.setInterval(fn, ms);
    },
    onWin(type: string, listener: () => void) {
      window.addEventListener(type, listener);
    },
    onDoc(type: string, listener: () => void) {
      window.document.addEventListener(type, listener);
    },
    readyState() {
      return window.document.readyState;
    },
    ctxWindowRaw() {
      return get(LS_CTX_WINDOW);
    },
    setCtxWindowRaw(value: string) {
      set(LS_CTX_WINDOW, value);
    },
    clearCtxWindowRaw() {
      del(LS_CTX_WINDOW);
    },
    storageGet(key: string) {
      return get(key);
    },
    storage() {
      return {
        getItem(key: string) {
          return get(key);
        },
      };
    },
    modelIdFromSelect() {
      const sel = panelElOf(safeRead(() => window.document.getElementById("modelSel")));
      return sel && sel.value ? String(sel.value) : "";
    },
    modelIdFromStorage() {
      return get("cfw_model") || "";
    },
    ctxExact() {
      return safeRead(() => window.hostApi.service("APP_CTX_EXACT")) || {};
    },
    ctxHints() {
      return safeRead(() => window.hostApi.service("APP_CTX_HINTS")) || [];
    },
    app() {
      const raw: unknown = safeRead(() => window.hostApi.service("appSvc"));
      return isRecord(raw) ? raw : null;
    },
    lorebook() {
      return safeRead(() => window.hostApi.service("lorebookSvc"));
    },
    skills() {
      return safeRead(() => window.hostApi.service("skillsSvc"));
    },
    character() {
      return safeRead(() => window.hostApi.service("characterSvc"));
    },
    attach() {
      return safeRead(() => window.hostApi.service("attachSvc"));
    },
    sync() {
      return safeRead(() => window.hostApi.service("syncSvc"));
    },
    cost() {
      const api = safeRead(() => window.hostApi);
      if (!isRecord(api)) return null;
      const cost: unknown = api.cost;
      return isRecord(cost) ? cost : null;
    },
    convSummary() {
      return safeRead(() => window.hostApi.service("convSummarySvc"));
    },
    runtimeProbe() {
      // The local keeps the global's name: the container read-out the panel prints is exactly
      // `runtimeCore.host.status()`, and test/runtime-wired.test.mjs anchors that read textually.
      const runtimeCore: unknown = safeRead(() => window.hostApi.service("runtimeCore"));
      if (!isRecord(runtimeCore)) return { kind: "missing" };
      const host: unknown = runtimeCore.host;
      if (!isRecord(host) || typeof host.status !== "function") return { kind: "missing" };
      try {
        return { kind: "ok", status: host.status() };
      } catch (e) {
        return { kind: "error" };
      }
    },
    observeAttributes(target: PanelEl, listener: () => void) {
      try {
        const Observer = window.MutationObserver;
        if (typeof Observer !== "function") return;
        new Observer(listener).observe(target, {
          attributes: true,
          attributeFilter: ["class", "style", "hidden"],
        });
      } catch (e) {
        // a hostile WebView without MutationObserver simply keeps the 2s tick
      }
    },
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) {
        // a page without the engine shows the key; the 2s tick retries once the catalog lands
      }
      return key;
    },
    copyReady(fn: () => void) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "whenReady" in api && typeof api.whenReady === "function") {
          api.whenReady.call(api, fn);
          return;
        }
      } catch (e) {
        // fall through to the immediate call
      }
      fn();
    },
  };
}
