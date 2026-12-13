/**
 * The bot avatar slice's platform surface: the document, the one rAF pair, the observers and the
 * two user-preference signals.
 *
 * Keep this the only window reader: product.ts must stay a DOM algorithm that a vm harness can run
 * with plain objects, exactly like the composer voice session. Every member is answered lazily so
 * a host without IntersectionObserver / MutationObserver degrades to "static frame" rather than
 * throwing during load.
 * @module services/ui/bot-avatar/deps
 */

/** The IntersectionObserver subset the ticker uses. */
export interface BotAvatarIo {
  observe(target: Element): void;
  disconnect(): void;
}

/** One IntersectionObserver entry's shape. */
export interface BotAvatarIoEntry {
  target: Element;
  isIntersecting: boolean;
}

/** The MutationObserver subset used to notice rows inserted after boot. */
export interface BotAvatarMutationObserver {
  observe(target: Element, options: { childList: boolean; subtree: boolean }): void;
  disconnect(): void;
}

/** The MediaQueryList subset for prefers-reduced-motion. */
export interface BotAvatarMediaQuery {
  matches: boolean;
  addEventListener?(type: string, listener: () => void): void;
  addListener?(listener: () => void): void;
}

/** The platform global as this slice reads it. */
export interface BotAvatarGlobal {
  document?: Document;
  requestAnimationFrame?(callback: (time: number) => void): number;
  cancelAnimationFrame?(handle: number): void;
  IntersectionObserver?: new (callback: (entries: BotAvatarIoEntry[]) => void) => BotAvatarIo;
  MutationObserver?: new (callback: () => void) => BotAvatarMutationObserver;
  matchMedia?(query: string): BotAvatarMediaQuery;
  performance?: { now(): number };
  addEventListener?(type: string, listener: () => void): void;
  Math?: Math;
}

/** Everything product.ts reads off the platform. */
export interface BotAvatarDeps {
  readonly doc: Document;
  now(): number;
  raf(callback: (time: number) => void): number;
  cancelRaf(handle: number): void;
  random(): number;
  makeIo(callback: (entries: BotAvatarIoEntry[]) => void): BotAvatarIo | null;
  makeMutationObserver(callback: () => void): BotAvatarMutationObserver | null;
  reduceMotion(): boolean;
  onReduceChange(listener: () => void): void;
  onVisibility(listener: () => void): void;
  visibilityHidden(): boolean;
  chatRoot(): Element | null;
}

/**
 * Resolve the slice's platform surface from the global the adapter passed in.
 * @param global - `window` (or `globalThis` in a harness).
 */
export function resolveBotAvatarDeps(global: BotAvatarGlobal): BotAvatarDeps {
  return {
    get doc() {
      return global.document;
    },
    now() {
      const perf = global.performance;
      if (perf && typeof perf.now === "function") return perf.now();
      return Date.now();
    },
    raf(callback: (time: number) => void) {
      if (typeof global.requestAnimationFrame === "function") return global.requestAnimationFrame(callback);
      // A host without rAF still gets a working (static) avatar; one macrotask advance is harmless.
      return 0;
    },
    cancelRaf(handle: number) {
      if (typeof global.cancelAnimationFrame === "function") global.cancelAnimationFrame(handle);
    },
    random() {
      return Math.random();
    },
    makeIo(callback: (entries: BotAvatarIoEntry[]) => void) {
      const Ctor = global.IntersectionObserver;
      if (typeof Ctor !== "function") return null;
      return new Ctor(callback);
    },
    makeMutationObserver(callback: () => void) {
      const Ctor = global.MutationObserver;
      if (typeof Ctor !== "function") return null;
      return new Ctor(callback);
    },
    reduceMotion() {
      if (typeof global.matchMedia !== "function") return false;
      const mql = global.matchMedia("(prefers-reduced-motion: reduce)");
      return !!(mql && mql.matches);
    },
    onReduceChange(listener: () => void) {
      if (typeof global.matchMedia !== "function") return;
      const mql = global.matchMedia("(prefers-reduced-motion: reduce)");
      if (!mql) return;
      if (typeof mql.addEventListener === "function") mql.addEventListener("change", listener);
      else if (typeof mql.addListener === "function") mql.addListener(listener);
    },
    onVisibility(listener: () => void) {
      if (typeof global.document === "object" && global.document && typeof global.document.addEventListener === "function") {
        global.document.addEventListener("visibilitychange", listener);
      }
    },
    visibilityHidden() {
      const doc = global.document;
      return !!doc && doc.visibilityState === "hidden";
    },
    chatRoot() {
      const doc = global.document;
      return doc ? doc.getElementById("chat") : null;
    },
  };
}
