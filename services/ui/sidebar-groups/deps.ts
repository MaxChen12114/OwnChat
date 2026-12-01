/**
 * The left-rail fold groups' dependency surface: the document, the fold-state storage and the
 * childList observer, plus the one resolver allowed to read them.
 *
 * Why this file exists: `tooling/l0/wiring/sidebar-groups.js` used to scan the nav, build the
 * wrapper nodes, inject the stylesheet, delegate clicks/keys and watch for headings added later in
 * one classic script. The planner stays in `services/ui/sidebar-groups.ts`; the DOM half is the
 * typed factories `styles.ts` + `groups.ts`, and this resolver is the only place that names
 * `document`, `localStorage` or `MutationObserver`.
 *
 * The nav lookup lives on the resolver because it is a two-selector fallback the old script spelled
 * at the call site; keeping it here leaves the factory with one `nav()` call.
 * @module services/ui/sidebar-groups/deps
 */

/** The platform global as this slice reads it. */
export interface SidebarGroupsPlatformGlobal {
  document: Document;
  localStorage: Storage;
  MutationObserver?: new (callback: (muts: MutationRecord[]) => void) => MutationObserver;
}

/** Everything the sidebar group factories need from the platform. */
export interface SidebarGroupsDeps {
  readonly doc: Document;
  lsGet(key: string): string | null;
  lsSet(key: string, value: string): void;
  /** `#leftSidebar .sidebar-nav`, falling back to any `.sidebar-nav`. */
  nav(): HTMLElement | null;
  /** Observe `childList` on `target`; null when the host has no MutationObserver. */
  observe(target: Node, callback: (muts: MutationRecord[]) => void): MutationObserver | null;
}

/**
 * Resolve the slice's dependency object from the platform global.
 * @param global - `globalThis` (or the old IIFE's `window`) as the adapter saw it.
 */
export function resolveSidebarGroupsDeps(global: SidebarGroupsPlatformGlobal): SidebarGroupsDeps {
  return {
    get doc() {
      return global.document;
    },
    lsGet(key: string) {
      try {
        return global.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    lsSet(key: string, value: string) {
      try {
        global.localStorage.setItem(key, value);
      } catch (e) { swallow("ui.sidebar-groups.deps", e); }
    },
    nav() {
      return global.document.querySelector("#leftSidebar .sidebar-nav") || global.document.querySelector(".sidebar-nav");
    },
    observe(target: Node, callback: (muts: MutationRecord[]) => void) {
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
