/**
 * The right-sidebar strip's dependency surface: the document, the panel service seam, the timer and
 * the childList observer, plus the one resolver allowed to read them.
 *
 * Why this file exists: `tooling/l0/wiring/right-sidebar-tabs.js` used to own the DOM scan, the
 * three automatic switches, the delegated listener and the observers in one classic script.
 * `strip.ts` is a typed factory now and this resolver is the only place that names `document`,
 * `panelSvc`, `setTimeout` or `MutationObserver`.
 *
 * `panelChoice` is a method, not a snapshot: the panel service is mounted by a sibling script that
 * may finish after this one, and the old `activate()` re-read `window.panelSvc` on every move.
 * @module services/ui/right-sidebar-tabs/deps
 */

import type { HostServiceReader } from "../../../core/host-api";

/** The platform global as this slice reads it. */
export interface RightSidebarTabsPlatformGlobal {
  document: Document;
  /** The registry view this slice needs: the panel service arrives as a service read. */
  hostApi?: HostServiceReader;
  setTimeout?: (handler: () => void, ms?: number) => unknown;
  MutationObserver?: new (callback: () => void) => MutationObserver;
}

/** Everything the strip factory needs from the platform. */
export interface RightSidebarTabsDeps {
  readonly doc: Document;
  byId(id: string): HTMLElement | null;
  /** Hand the selection to `panelSvc.chooseTab`; false when no panel service answered. */
  panelChoice(name: string): boolean;
  setTimeout(handler: () => void, ms: number): unknown;
  /** Observe `childList` on `target`; null when the host has no MutationObserver. */
  observe(target: Node, callback: () => void): MutationObserver | null;
}

/**
 * Resolve the slice's dependency object from the platform global the adapter passed in.
 * @param global - `globalThis` as the adapter saw it.
 */
export function resolveRightSidebarTabsDeps(global: RightSidebarTabsPlatformGlobal): RightSidebarTabsDeps {
  return {
    get doc() {
      return global.document;
    },
    byId(id: string) {
      return global.document.getElementById(id);
    },
    panelChoice(name: string) {
      const svc = global.hostApi.service("panelSvc");
      if (svc && typeof svc.chooseTab === "function") {
        svc.chooseTab(name);
        return true;
      }
      return false;
    },
    setTimeout(handler: () => void, ms: number) {
      return global.setTimeout(handler, ms);
    },
    observe(target: Node, callback: () => void) {
      const Ctor = global.MutationObserver;
      if (typeof Ctor !== "function") return null;
      try {
        const mo = new Ctor(callback);
        mo.observe(target, { childList: true });
        return mo;
      } catch (e) {
        return null;
      }
    },
  };
}
