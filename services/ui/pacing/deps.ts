/**
 * Explicit dependency contract for the reply-pacing slice (`services/ui/pacing.ts` plus the typing
 * row and the debounce queue under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/pacing.js` used to be the whole feature — the three
 * settings reads, the scene-cast lookup on `window.multiSvc`, the `window.setTimeout` pair and the
 * typing row's `createElement`/`insertBefore` calls, all in one 145-line classic script. The bodies
 * now live in typed factories under this directory, and {@link resolvePacingDeps} — called by
 * `tooling/l0/wiring/pacing.js`, which is the adapter — is the slice's only page boundary.
 *
 * The host ports (`getInput`, `pushUser`, `sendOne`, `getChat`, …) are *not* here: they arrive per
 * conversation through `create(host)` and are typed by the host module. This object only carries
 * the page half: storage, the scene cast, timers and element construction.
 *
 * @module services/ui/pacing/deps
 */

/** One character card as the pacing rules read it; only `id` (call key) and `name` (typing label)
 * are ever touched, and the runtime shapes are plain JSON. */
export type PacingCard = Record<string, unknown>;

/** The input box the queue reads; a textarea-shaped object, nothing more is touched. */
export interface PacingInput {
  value: string;
}

/** The page ports the pacing timers need. */
export interface PacingDeps {
  /** `localStorage.getItem`; a storage failure reads as "unset" (private mode). */
  storageGet(key: string): string | null;
  /** `window.multiSvc.getSceneCards()`; a missing facade or a throwing call reads as an empty cast. */
  sceneCards(): PacingCard[];
  /** `window.setTimeout`, injected so the debounce can be driven by a virtual clock under test. */
  setTimeout(fn: () => void, ms: number): number;
  /** `window.clearTimeout`. */
  clearTimeout(id: number): void;
  /** `document.createElement` for the typing row. */
  make(tag: string): HTMLElement;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** The document, or null in a realm without one. */
function docOf(): Document | null {
  return typeof document === "undefined" ? null : document;
}

/**
 * Resolve the page ports for one pacing product.
 *
 * Every entry is a closure over the live page, so a service that installs `multiSvc` after this
 * artifact loads is still seen by the first `fireReply`.
 */
export function resolvePacingDeps(): PacingDeps {
  return {
    storageGet: function (key: string): string | null {
      const page = pageOf();
      if (!page) return null;
      try {
        return page.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    sceneCards: function (): PacingCard[] {
      const page = pageOf();
      if (!page) return [];
      try {
        const multi = page.hostApi.service("multiSvc");
        const read = multi && multi.getSceneCards;
        return typeof read === "function" ? read() || [] : [];
      } catch (e) {
        return [];
      }
    },
    setTimeout: function (fn: () => void, ms: number): number {
      const page = pageOf();
      return page ? page.setTimeout(fn, ms) : 0;
    },
    clearTimeout: function (id: number): void {
      const page = pageOf();
      if (page) page.clearTimeout(id);
    },
    make: function (tag: string): HTMLElement {
      const doc = docOf();
      return doc!.createElement(tag);
    },
  };
}
