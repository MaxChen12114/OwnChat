/**
 * Explicit dependency contract for the mobile-shell slice (`services/ui/mobile-shell.ts` plus the
 * scroll listener and the topbar overflow under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/mobile-shell.js` used to be the whole feature — the
 * scroll listener with its rAF throttle, the two comment anchors that let the topbar entries move
 * into a menu and back, the matchMedia listener and the `navHideReset` publication, all in one
 * 122-line classic script. The bodies now live in typed factories under this directory, and
 * {@link resolveMobileShellDeps} — called by `tooling/l0/wiring/mobile-shell.js`, which is the
 * adapter — is the slice's only page boundary.
 *
 * `navHideReset` is the one frozen contract this slice publishes; the port keeps it going through
 * `hostApi.provide` so the contract gate still sees the one allowed write path.
 *
 * @module services/ui/mobile-shell/deps
 */

/** The media-query handle: modern `addEventListener`, older `addListener`, or neither. */
export interface MsMediaQuery {
  readonly matches: boolean;
  addEventListener?(type: string, listener: () => void): void;
  addListener?(listener: () => void): void;
}

/** One document handle as the shell moves it: the menu and topbar entries are plain elements. */
export interface MsEl extends HTMLElement {
  /** Read by the click-outside guard; `contains` is part of HTMLElement but the stub hands in plain objects. */
  contains(node: unknown): boolean;
}

/** One dependency object for the mobile-shell product. */
export interface MobileShellDeps {
  body(): MsEl | null;
  byId(id: string): MsEl | null;
  make(tag: string): MsEl;
  /** `document.createComment(text)` — the anchor that keeps a moved node's original position. */
  comment(text: string): Node | null;
  /** `document.addEventListener(type, listener)`; `target` is whatever the event carried. */
  onDoc(type: string, listener: (event: { target?: unknown }) => void): void;
  /** `requestAnimationFrame`. */
  raf(callback: () => void): void;
  /** `matchMedia(query)`, or null in a realm without it. */
  matchMedia(query: string): MsMediaQuery | null;
  /** `window.scrollX` / `window.scrollY` for the viewport-coordinate math. */
  scrollX(): number;
  scrollY(): number;
  /** `hostApi.provide("navHideReset", reset)` — the baseline reset other modules call. */
  publishReset(reset: () => void): void;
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
 * Resolve the page ports for one mobile-shell product.
 *
 * Every entry is a closure over the live page: the topbar entries may be re-rendered after this
 * artifact loads, and each `setupTopbarOverflow` call re-reads them by id.
 */
export function resolveMobileShellDeps(): MobileShellDeps {
  return {
    body: function (): MsEl | null {
      const doc = docOf();
      return doc ? doc.body : null;
    },
    byId: function (id: string): MsEl | null {
      const doc = docOf();
      return doc ? doc.getElementById(id) : null;
    },
    make: function (tag: string): MsEl {
      const doc = docOf();
      return doc!.createElement(tag);
    },
    comment: function (text: string): Node | null {
      const doc = docOf();
      return doc ? doc.createComment(text) : null;
    },
    onDoc: function (type: string, listener: (event: { target?: unknown }) => void): void {
      const doc = docOf();
      if (!doc) return;
      doc.addEventListener(type, function (event: Event) {
        listener({ target: event.target });
      });
    },
    raf: function (callback: () => void): void {
      const page = pageOf();
      if (page) page.requestAnimationFrame(callback);
    },
    matchMedia: function (query: string): MsMediaQuery | null {
      const page = pageOf();
      return page && typeof page.matchMedia === "function" ? page.matchMedia(query) : null;
    },
    scrollX: function (): number {
      const page = pageOf();
      return page ? page.scrollX : 0;
    },
    scrollY: function (): number {
      const page = pageOf();
      return page ? page.scrollY : 0;
    },
    publishReset: function (reset: () => void): void {
      const page = pageOf();
      if (page && page.hostApi) page.hostApi.provide("navHideReset", reset);
    },
  };
}
