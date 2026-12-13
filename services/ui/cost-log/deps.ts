/**
 * Explicit dependency contract for the cost-log slice (`services/ui/cost-log.ts` plus the card and
 * the three button actions under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/cost-log.js` used to be the whole feature — the slot
 * mount, the render pass into `#costSummary`/`#costDailyList`, the clipboard/confirm dialogs, the
 * `cfw_cost_log_v1` removal and every cost/sync facade read, all in one 134-line classic script.
 * The bodies now live in typed factories under this directory, and {@link resolveCostLogDeps} —
 * called by `tooling/l0/wiring/cost-log.js`, which is the adapter — is the slice's only page
 * boundary.
 *
 * The cost facade is reached through `hostApi.cost` (the frozen door the ledger publishes), and the
 * `refreshSettings` hook the sync engine calls after pulling remote buckets is exposed here too:
 * that assignment is a page write, and the card's `render` is the only function it may carry.
 *
 * @module services/ui/cost-log/deps
 */

/** One document handle as the card and buttons use it. */
export interface CostLogEl extends HTMLElement {
  disabled?: boolean;
}

/** The sync facade members this slice calls; everything else on `syncSvc` is out of scope. */
export interface CostLogSync {
  pushCostNow?(): Promise<unknown>;
  pullCostOnStartup?(): Promise<unknown>;
  getStatus?(): { hasToken?: boolean } | null;
}

/** The `hostApi.cost` members the slice reads. */
export interface CostLogCostApi {
  loadCostLog?: () => Record<string, unknown>;
  getDeviceId?: () => string | null;
  sumCostDay?: (dayEntry: unknown) => unknown;
  refreshTopbar?: () => void;
  /** The panel installs its render pass here; the sync engine calls it after a pull. */
  refreshSettings?: () => void;
}

/** One dependency object for the cost-log product. */
export interface CostLogDeps {
  /** `Date.now()`; the caller owns the clock so a test can pin it. */
  now(): number;
  /** The stored log through `hostApi.cost.loadCostLog`, `{}` when the facade is absent. */
  loadLog(): Record<string, unknown>;
  /** `hostApi.cost.getDeviceId` when present, else null. */
  deviceId(): string | null;
  /** `hostApi.cost.sumCostDay` when present (the ledger's richer fold). */
  sumDay(): ((dayEntry: unknown) => unknown) | undefined;
  /** `hostApi.cost.refreshTopbar`, a no-op when absent. */
  refreshTopbar(): void;
  /** `api.refreshSettings = render`, only when the cost facade is mounted. */
  exposeRefresh(render: () => void): void;
  /** `document.getElementById`. */
  byId(id: string): CostLogEl | null;
  /** Narrow a loose handle (slot node, shell card) to an element; a non-element reads as null. */
  of(value: unknown): CostLogEl | null;
  /** `window.addEventListener("load", …)`. */
  onWinLoad(listener: () => void): void;
  /** `el.addEventListener(type, listener)`. */
  onEl(el: CostLogEl, type: string, listener: (event: unknown) => void): void;
  /** `localStorage.removeItem` in a try/catch (private mode). */
  storageRemove(key: string): void;
  /** `navigator.clipboard.writeText`, or null when the platform has no clipboard. */
  clipboardWrite(text: string): Promise<void> | null;
  alert(message: string): void;
  confirm(message: string): boolean;
  prompt(message: string, value: string): void;
  /** `setTimeout`; the sync button's label restore. */
  setTimer(fn: () => void, ms: number): void;
  /** Catalog lookup (`i18n.t`); a missing engine or key falls back to the key itself. */
  t(key: string, params?: Record<string, unknown>): string;
  /** `window.syncSvc`, or null. */
  syncFacade(): CostLogSync | null;
  /** `slotRegistry.declareCard`; read lazily so a page without it behaves as before. */
  slotRegistry(): import("../../../core/slot-registry").SlotRegistryRuntime | null;
  /** `cardShell.createCardShell`. */
  cardShell(): import("../settings-card").CardShellApi | null;
  /** Run once the active catalog is ready; runs immediately when there is no engine. */
  copyReady(fn: () => void): void;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** The document, or null in a realm without one. */
function docOf(): Document | null {
  return typeof document === "undefined" ? null : document;
}

/** A plain record view of a JS facade. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The `hostApi.cost` members, or null when host-api.compat.js was never loaded. */
function costBagOf(): Record<string, unknown> | null {
  const page = pageOf();
  if (!page || !page.hostApi) return null;
  const cost: unknown = Reflect.get(page.hostApi, "cost");
  return isRecord(cost) ? cost : null;
}

/** The bilingual engine facade (`hostApi.get("i18n")`), or null before/without it. */
function i18nOf(): Record<string, unknown> | null {
  const page = pageOf();
  if (!page || !page.hostApi) return null;
  try {
    const api: unknown = page.hostApi.get("i18n");
    return isRecord(api) ? api : null;
  } catch (e) {
    return null;
  }
}

/** Call one optional facade member, returning `undefined` when it is absent. */
function callCost(name: string, args?: unknown[]): unknown {
  const bag = costBagOf();
  if (!bag) return undefined;
  const fn = bag[name];
  if (typeof fn !== "function") return undefined;
  return args ? fn.apply(bag, args) : fn.apply(bag, []);
}

/**
 * Resolve the page ports for one cost-log product.
 *
 * Every entry is a closure over the live page: the panel may mount before the ledger finishes
 * publishing `hostApi.cost`, and the first settings open then still renders.
 */
export function resolveCostLogDeps(): CostLogDeps {
  return {
    now: function (): number {
      return Date.now();
    },
    loadLog: function (): Record<string, unknown> {
      const log = callCost("loadCostLog");
      return isRecord(log) ? log : {};
    },
    deviceId: function (): string | null {
      const value = callCost("getDeviceId");
      if (value === null || value === undefined) return null;
      return typeof value === "string" ? value : String(value);
    },
    sumDay: function (): ((dayEntry: unknown) => unknown) | undefined {
      const bag = costBagOf();
      if (!bag || typeof bag["sumCostDay"] !== "function") return undefined;
      return function (dayEntry: unknown): unknown {
        return callCost("sumCostDay", [dayEntry]);
      };
    },
    refreshTopbar: function (): void {
      callCost("refreshTopbar");
    },
    exposeRefresh: function (render: () => void): void {
      const bag = costBagOf();
      if (bag) bag["refreshSettings"] = render;
    },
    byId: function (id: string): CostLogEl | null {
      const doc = docOf();
      return doc ? doc.getElementById(id) : null;
    },
    of: function (value: unknown): CostLogEl | null {
      return typeof HTMLElement !== "undefined" && value instanceof HTMLElement ? value : null;
    },
    onWinLoad: function (listener: () => void): void {
      const page = pageOf();
      if (page) page.addEventListener("load", listener);
    },
    onEl: function (el: CostLogEl, type: string, listener: (event: unknown) => void): void {
      el.addEventListener(type, listener);
    },
    storageRemove: function (key: string): void {
      try {
        // Bare `localStorage`, the spelling the old wiring used: the key must be removed in every
        // realm where the page has storage at all.
        localStorage.removeItem(key);
      } catch (e) {
        /* private mode: the button still repaints */
      }
    },
    clipboardWrite: function (text: string): Promise<void> | null {
      const nav = typeof navigator === "undefined" ? null : navigator;
      if (nav && nav.clipboard && nav.clipboard.writeText) return nav.clipboard.writeText(text);
      return null;
    },
    alert: function (message: string): void {
      alert(message);
    },
    confirm: function (message: string): boolean {
      return confirm(message);
    },
    prompt: function (message: string, value: string): void {
      prompt(message, value);
    },
    setTimer: function (fn: () => void, ms: number): void {
      setTimeout(fn, ms);
    },
    syncFacade: function (): CostLogSync | null {
      const page = pageOf();
      return (page && page.hostApi.service("syncSvc")) || null;
    },
    slotRegistry: function (): import("../../../core/slot-registry").SlotRegistryRuntime | null {
      const page = pageOf();
      return (page && page.hostApi.service("slotRegistry")) || null;
    },
    cardShell: function (): import("../settings-card").CardShellApi | null {
      const page = pageOf();
      return (page && page.hostApi.service("cardShell")) || null;
    },
    t: function (key: string, params?: Record<string, unknown>): string {
      const api = i18nOf();
      const fn = api ? api["t"] : null;
      if (typeof fn !== "function") return key;
      try {
        return String(Reflect.apply(fn, api, [key, params]));
      } catch (e) {
        return key;
      }
    },
    copyReady: function (fn: () => void): void {
      const api = i18nOf();
      const whenReady = api ? api["whenReady"] : null;
      if (typeof whenReady === "function") {
        try {
          Reflect.apply(whenReady, api, [fn]);
          return;
        } catch (e) {
          /* paint with whatever the engine has */
        }
      }
      fn();
    },
  };
}
