/**
 * The roleplay checkpoint UI's dependency surface: the checkpoint store (through `hostApi`), the
 * active conversation, the clock, the document and the one childList observer, plus the resolver
 * allowed to read them.
 *
 * Why this file exists: `tooling/l0/wiring/roleplay-checkpoint-ui.js` used to own the row decoration,
 * the list dialog, the toast and every platform read in one classic script. The surfaces are typed
 * factories now (`dialog.ts` / `rows.ts` / `product.ts`), and this resolver is the only place that
 * names `hostApi`, `appSvc`, `document`, `Date` or `MutationObserver`.
 *
 * `checkpoints()` is a method, not a snapshot: the store is published by a sibling script and the
 * old adapter read it at load, but a missing store must return before anything else is built.
 * @module services/ui/roleplay-checkpoint-ui/deps
 */
import type { HostServiceReader } from "../../../core/host-api";
import type { CheckpointStore } from "../roleplay-checkpoint-ui";

/** The platform global as this slice reads it. */
export interface CheckpointUiPlatformGlobal {
  document: Document;
  /** The registry view this slice needs: the checkpoint store and the catalog arrive as reads. */
  hostApi?: HostServiceReader & {
    get(name: "checkpoints"): CheckpointStore | null | undefined;
    get(name: string): unknown;
  };
  setTimeout?: (handler: () => void, ms?: number) => unknown;
  MutationObserver?: new (callback: () => void) => MutationObserver;
}

/** Everything the checkpoint product needs from the platform. */
export interface CheckpointUiDeps {
  readonly doc: Document;
  /** The `__checkpoints` store, or null when the sibling script has not published it. */
  checkpoints(): CheckpointStore | null;
  /** Active conversation id, or an empty string when no chat is open. */
  conversationId(): string;
  now(): number;
  timeText(): string;
  setTimeout(handler: () => void, ms: number): unknown;
  /** Observe `childList` (with the caller's flags) and answer the observer, or null. */
  observe(target: Node, options: MutationObserverInit, callback: () => void): MutationObserver | null;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
}

/**
 * Resolve the slice's dependency object from the platform global the adapter passed in.
 * @param global - `globalThis` (or the old IIFE's `window`) as the adapter saw it.
 */
export function resolveCheckpointUiDeps(global: CheckpointUiPlatformGlobal): CheckpointUiDeps {
  return {
    get doc() {
      return global.document;
    },
    checkpoints() {
      if (!global.hostApi) return null;
      return global.hostApi.get("checkpoints") || null;
    },
    conversationId() {
      const a = global.hostApi.service("appSvc") || null;
      try {
        return a && a.getActiveConvId ? String(a.getActiveConvId() || "") : "";
      } catch (e) {
        return "";
      }
    },
    now() {
      return Date.now();
    },
    timeText() {
      return new Date().toLocaleTimeString();
    },
    setTimeout(handler: () => void, ms: number) {
      return global.setTimeout(handler, ms);
    },
    observe(target: Node, options: MutationObserverInit, callback: () => void) {
      const Ctor = global.MutationObserver;
      if (typeof Ctor !== "function") return null;
      try {
        const mo = new Ctor(callback);
        mo.observe(target, options);
        return mo;
      } catch (e) {
        return null;
      }
    },
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api = global.hostApi && global.hostApi.get ? global.hostApi.get("i18n") : null;
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) {
        // no catalog: the key stays visible rather than blanking the dialog
      }
      return key;
    },
  };
}
