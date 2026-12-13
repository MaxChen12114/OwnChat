/**
 * The agent-mode orchestrator's dependency surface: localStorage, the document, the console global
 * and its mount entry, the theme/sync followers, the window listeners, the dispatch and timers, plus
 * the one resolver allowed to read them.
 *
 * Why this file exists: `tooling/l0/wiring/agent-mode-orchestrator.js` used to look up the DOM,
 * mount the console, subscribe to `storage` / `visibilitychange` / `syncSvc`, dispatch the
 * multi-agent events and own the mode flag in one classic script. The panel is a typed factory
 * (`panel.ts`) and the boot wiring another (`orchestrator.ts`); this resolver is the only place that
 * names `document`, `localStorage`, `agentConsoleSvc`, `mountAgentConsole`, `themeSvc` or `syncSvc`.
 *
 * `setConsoleSvc` exists because the old code owned the mutable `window.agentConsoleSvc` slot:
 * `mountAgentPanel` clears it, writes the new instance, and both the health predicate and the
 * unmount path read it back.
 * @module services/ui/agent-mode-orchestrator/deps
 */

import type { HostServiceReader } from "../../../core/host-api";

/** What one `mountAgentConsole` call answered: whether it was called, and what it returned. */
export interface ConsoleMountResult {
  called: boolean;
  result: unknown;
}

/** The platform global as this slice reads it. */
export interface AgentModePlatformGlobal {
  document: Document;
  localStorage: Storage;
  /** The registry view this slice needs: console, theme, sync and the catalog arrive as reads. */
  hostApi?: HostServiceReader & { get?(name: string): unknown };
  /** The mutable console slot this orchestrator owns: `setConsoleSvc` writes it back (publish point). */
  agentConsoleSvc?: unknown;
  addEventListener?(type: string, listener: (event?: unknown) => void): void;
  dispatchEvent?(event: unknown): boolean;
  CustomEvent?: new (type: string, init?: unknown) => unknown;
  setTimeout?(handler: () => void, ms?: number): unknown;
  clearTimeout?(handle: unknown): void;
}

/** Everything the panel and boot factories need from the platform. */
export interface AgentModeDeps {
  readonly doc: Document;
  lsGet(key: string): string | null;
  lsSet(key: string, value: string): void;
  /** The current `agentConsoleSvc` slot, raw — `contains` needs the real root. */
  consoleRoot(): unknown;
  /** `!!(agentConsoleSvc.root.isConnected)`, with the same missing-field tolerance. */
  consoleConnected(): boolean;
  setConsoleSvc(value: unknown): void;
  /** Call `mountAgentConsole` when it exists; `called` distinguishes a missing entry from a
   * function that returned undefined (the old fallback HTML only fires in the first case). */
  mountConsole(wrapper: HTMLElement, opts: { autoApprove: boolean }): ConsoleMountResult;
  /** `themeSvc.applyFromLS()` when the service and the member exist. */
  applyThemeFromLS(): void;
  /** Subscribe to `syncSvc.onStatus`; false when the service is not mounted yet. */
  syncOnStatus(listener: () => void): boolean;
  /** `dispatchEvent(new CustomEvent(name))`; may throw like the DOM does. */
  dispatch(name: string): void;
  onResize(listener: () => void): void;
  onStorage(listener: (event: unknown) => void): void;
  onVisibilityChange(listener: () => void): void;
  /** `document.hidden`. */
  isHidden(): boolean;
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
}

/**
 * Resolve the slice's dependency object from the platform global.
 * @param global - `globalThis` (or the old IIFE's `window`) as the adapter saw it.
 */
export function resolveAgentModeDeps(global: AgentModePlatformGlobal): AgentModeDeps {
  return {
    get doc() {
      return global.document;
    },
    lsGet(key: string) {
      return global.localStorage.getItem(key);
    },
    lsSet(key: string, value: string) {
      global.localStorage.setItem(key, value);
    },
    consoleRoot() {
      const api = global.hostApi.service("agentConsoleSvc");
      if (!api || typeof api !== "object") return null;
      return Reflect.get(api, "root");
    },
    consoleConnected() {
      const api = global.hostApi.service("agentConsoleSvc");
      if (!api || typeof api !== "object") return false;
      const root = Reflect.get(api, "root");
      return !!(root && Reflect.get(root, "isConnected"));
    },
    setConsoleSvc(value: unknown) {
      global.agentConsoleSvc = value;
    },
    mountConsole(wrapper: HTMLElement, opts: { autoApprove: boolean }) {
      const fn = global.hostApi.service("mountAgentConsole");
      if (typeof fn !== "function") return { called: false, result: null };
      return { called: true, result: fn(wrapper, opts) };
    },
    applyThemeFromLS() {
      const svc = global.hostApi.service("themeSvc");
      if (svc && typeof svc.applyFromLS === "function") svc.applyFromLS();
    },
    syncOnStatus(listener: () => void) {
      const svc = global.hostApi.service("syncSvc");
      if (svc && typeof svc.onStatus === "function") {
        svc.onStatus(listener);
        return true;
      }
      return false;
    },
    dispatch(name: string) {
      const Ctor = global.CustomEvent;
      global.dispatchEvent(new Ctor(name));
    },
    onResize(listener: () => void) {
      if (typeof global.addEventListener === "function") global.addEventListener("resize", listener);
    },
    onStorage(listener: (event: unknown) => void) {
      if (typeof global.addEventListener === "function") global.addEventListener("storage", listener);
    },
    onVisibilityChange(listener: () => void) {
      if (typeof global.addEventListener === "function") global.addEventListener("visibilitychange", listener);
    },
    isHidden() {
      return !!global.document.hidden;
    },
    setTimeout(handler: () => void, ms: number) {
      return global.setTimeout(handler, ms);
    },
    clearTimeout(handle: unknown) {
      global.clearTimeout(handle);
    },
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api = global.hostApi && global.hostApi.get ? global.hostApi.get("i18n") : null;
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) {
        // no catalog: the placeholder keeps the key visible instead of blank
      }
      return key;
    },
  };
}
