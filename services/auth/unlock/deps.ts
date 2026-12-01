/**
 * The private-mode gate's dependency surface: the document, localStorage, the reload exit, the
 * fetch install point, the toast channel and the clock, plus the one resolver allowed to read them.
 *
 * Why this file exists: `tooling/l0/wiring/unlock.js` used to own the modal, the version-tag taps,
 * the html class, the fetch patch and every storage write in one classic script. The gate is a
 * typed factory now (`gate.ts` + `modal.ts`), and this resolver is the only place that names
 * `document`, `localStorage`, `location`, `fetch` or `feedbackSvc`.
 *
 * The fetch patch keeps its exact shape: the old code bound `window.fetch` once and installed a
 * wrapper around that binding. {@link UnlockDeps.patchFetch} does the same — the wrapper receives
 * the already-bound original, so a call inside it cannot re-enter the wrapper.
 * @module services/auth/unlock/deps
 */

import type { HostServiceReader } from "../../../core/host-api";

/** The one response member the passphrase POST touches. */
export interface UnlockFetchResponse {
  json?(): Promise<{ ok?: boolean } | null>;
}

/** A request target as the unlock wrapper reads it: a URL string or an object carrying `.url`. */
export type UnlockFetchInput = string | { url?: string } | null | undefined;

/** The init fields the wrapper reads; everything else passes through untouched. */
export interface UnlockFetchInit {
  body?: unknown;
  [key: string]: unknown;
}

/** The fetch shape this slice installs and calls. */
export type UnlockFetch = (input: UnlockFetchInput, init?: UnlockFetchInit) => Promise<UnlockFetchResponse>;

/** The platform global as this slice reads it. Only the document and storage are required. */
export interface UnlockPlatformGlobal {
  document: Document;
  localStorage: Storage;
  location?: { reload(): void };
  fetch?: UnlockFetch;
  /** The registry view this slice needs: the toast channel arrives as a service read. */
  hostApi?: HostServiceReader;
  setTimeout?: (handler: () => void, ms?: number) => unknown;
}

/** Everything the gate and modal factories need from the platform. */
export interface UnlockDeps {
  readonly doc: Document;
  lsGet(key: string): string | null;
  lsSet(key: string, value: string): void;
  lsRemove(key: string): void;
  reload(): void;
  /** Epoch milliseconds for the version-tag tap window. */
  now(): number;
  setTimeout(handler: () => void, ms: number): unknown;
  /** Hand a toast to the shared surface; false means the caller draws its own fallback. */
  feedbackToast(message: string): boolean;
  /** Whether the page has a fetch to wrap at all. */
  hasFetch(): boolean;
  /** Replace `fetch` with `build(original)`; the original is already bound to the global. */
  patchFetch(build: (original: UnlockFetch) => UnlockFetch): void;
  /** The entry point as it looks at call time (the modal posts through it, patch included). */
  fetch: UnlockFetch;
}

/**
 * Resolve the slice's dependency object from the platform global the adapter passed in.
 * @param global - `globalThis` (or the old IIFE's `this`) as the adapter saw it.
 */
export function resolveUnlockDeps(global: UnlockPlatformGlobal): UnlockDeps {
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
        global.localStorage.setItem(key, String(value));
      } catch (e) { swallow("auth.unlock.deps", e); }
    },
    lsRemove(key: string) {
      try {
        global.localStorage.removeItem(key);
      } catch (e) { swallow("auth.unlock.deps", e); }
    },
    reload() {
      global.location.reload();
    },
    now() {
      return Date.now();
    },
    setTimeout(handler: () => void, ms: number) {
      return global.setTimeout(handler, ms);
    },
    feedbackToast(message: string) {
      const svc = global.hostApi.service("feedbackSvc");
      if (svc && svc.toast) {
        svc.toast(message, { ms: 1400 });
        return true;
      }
      return false;
    },
    hasFetch() {
      return !!global.fetch;
    },
    patchFetch(build: (original: UnlockFetch) => UnlockFetch) {
      if (!global.fetch) return;
      const orig = global.fetch.bind(global);
      global.fetch = build(orig);
    },
    fetch(input: UnlockFetchInput, init?: UnlockFetchInit) {
      return global.fetch(input, init);
    },
  };
}
