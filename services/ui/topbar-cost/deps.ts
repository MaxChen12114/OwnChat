/**
 * Explicit dependency contract for the topbar-cost slice (`services/ui/topbar-cost.ts` plus the
 * button paint and the bill popover under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/topbar-cost.js` used to be the whole feature — the
 * `cfw_mode` storage read, the `hostApi.cost` figures, the two elements, their listeners, the
 * body re-parenting and the viewport math, all in one 118-line classic script. The bodies now live
 * behind {@link TopbarCostDeps}, and {@link resolveTopbarCostDeps} — called by
 * `tooling/l0/wiring/topbar-cost.js`, which is the adapter — is the slice's only page boundary.
 *
 * @module services/ui/topbar-cost/deps
 */
import type { TopbarCostFigures } from "../topbar-cost";

/** One element handle: the button and the popover are both plain elements. */
export interface TopbarCostEl extends HTMLElement {}

/** One dependency object for the topbar-cost product. */
export interface TopbarCostDeps {
  byId(id: string): TopbarCostEl | null;
  body(): TopbarCostEl | null;
  /** `document.addEventListener("click", …)`, target passed through untouched. */
  onDocClick(listener: (target: unknown) => void): void;
  /** `document.addEventListener("keydown", …)`, `key` read off the event. */
  onDocKeydown(listener: (key: string | undefined) => void): void;
  /** `el.contains(target)` with the target narrowed to a Node when the realm has one. */
  contains(el: TopbarCostEl, target: unknown): boolean;
  /** `window.addEventListener(type, listener)`. */
  onWin(type: string, listener: () => void): void;
  /** The mode flag from storage: true only for the literal `fast`. */
  modeIsFast(): boolean;
  /** True when `hostApi.cost.getCostStats` is callable; a missing facade leaves the button alone. */
  hasCost(): boolean;
  /** The figures the facade reports, or null when the answer is not an object. */
  costStats(): TopbarCostFigures | null;
  /** `window.innerWidth` for the placement clamp. */
  winWidth(): number;
  /** `setInterval`; the bill card follows the dataset while open. */
  setInterval(fn: () => void, ms: number): void;
  /** Run once the document is parsed (immediately when it already is). */
  whenReady(run: () => void): void;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** The document, or null in a realm without one. */
function docOf(): Document | null {
  return typeof document === "undefined" ? null : document;
}

/** The cost facade, or null when `hostApi` never loaded or has no stats reader. */
function costApiOf(): { getCostStats(): unknown } | null {
  const page = pageOf();
  const api = page && page.hostApi;
  const cost = api && api.cost ? api.cost : null;
  if (!cost || typeof cost.getCostStats !== "function") return null;
  return cost;
}

/** The four-decimal pair the button reads, or null when the answer is not an object. */
function figuresOf(value: unknown): TopbarCostFigures | null {
  if (!value || typeof value !== "object") return null;
  return { today: Reflect.get(value, "today"), total: Reflect.get(value, "total") };
}

/** The storage key the mode lives under — the same one `applyMode` writes. */
const LS_MODE = "cfw_mode";

/**
 * Resolve the page ports for one topbar-cost product.
 *
 * Every entry is a closure over the live page: app.js refreshes the button on its own timer, and a
 * facade that mounts after this artifact loads is still seen by the next refresh.
 */
export function resolveTopbarCostDeps(): TopbarCostDeps {
  return {
    byId: function (id: string): TopbarCostEl | null {
      const doc = docOf();
      return doc ? doc.getElementById(id) : null;
    },
    body: function (): TopbarCostEl | null {
      const doc = docOf();
      return doc ? doc.body : null;
    },
    onDocClick: function (listener: (target: unknown) => void): void {
      const doc = docOf();
      if (!doc) return;
      doc.addEventListener("click", function (event: Event) {
        listener(event.target);
      });
    },
    onDocKeydown: function (listener: (key: string | undefined) => void): void {
      const doc = docOf();
      if (!doc) return;
      doc.addEventListener("keydown", function (event: Event) {
        const key = Reflect.get(event, "key");
        listener(typeof key === "string" ? key : undefined);
      });
    },
    contains: function (el: TopbarCostEl, target: unknown): boolean {
      const node = typeof Node !== "undefined" && target instanceof Node ? target : null;
      return el.contains(node);
    },
    onWin: function (type: string, listener: () => void): void {
      const page = pageOf();
      if (page) page.addEventListener(type, listener);
    },
    modeIsFast: function (): boolean {
      try {
        // Bare `localStorage`, the spelling the old wiring used: the mode flag must not depend on
        // the window facade being the same object a harness hands in.
        return localStorage.getItem(LS_MODE) === "fast";
      } catch (e) {
        return false;
      }
    },
    hasCost: function (): boolean {
      return costApiOf() !== null;
    },
    costStats: function (): TopbarCostFigures | null {
      const cost = costApiOf();
      if (!cost) return null;
      return figuresOf(cost.getCostStats());
    },
    winWidth: function (): number {
      const page = pageOf();
      return page ? page.innerWidth : 0;
    },
    setInterval: function (fn: () => void, ms: number): void {
      setInterval(fn, ms);
    },
    whenReady: function (run: () => void): void {
      const doc = docOf();
      if (!doc) return;
      if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", run);
      else run();
    },
  };
}
