/**
 * The runtime manifest's browser-host dependency surface: the one file allowed to read `dbSvc`,
 * `tauriSvc`, `location`, `localStorage`, the page's `fetch` and the `document` ready state.
 *
 * Why this file exists: `tooling/l0/wiring/runtime-manifest.js` used to build the provider set, fetch
 * `/api/runtime`, own the boot subscription and publish the facade in one IIFE, reading each platform
 * object where it was used. The parser/kernel/first-connect rules stay in core/runtime-manifest.ts;
 * the web providers, the fetch, the apply/boot flow and the facade live one directory down behind
 * {@link ManifestDeps}, and `test/runtime-manifest-deps-gate.test.mjs` keeps this resolver the only
 * reader.
 *
 * `document` is absent in the Node test realm: the old wiring booted nothing there and the locks drove
 * the exported functions directly, so `scheduleStart` is a no-op without a document rather than a
 * throw.
 * @module core/runtime-manifest/deps
 */
import type { RuntimeContext } from "../runtime";

/** The request subset the manifest fetch and the transport provider use. */
export interface ManifestFetchInit {
  method?: string;
  headers?: Record<string, string>;
  /** `"no-store"` on both call sites; typed as the DOM union so `fetch` accepts the init. */
  cache?: RequestCache;
  body?: string;
}

/** The response subset both read. */
export interface ManifestFetchResponse {
  readonly ok: boolean;
  readonly status: number;
  text(): Promise<string>;
}

/** The DbPort facade, as this slice drives it (services/platform/db.ts). */
export interface ManifestDbPort {
  context: RuntimeContext;
  /** Selects the concrete adapter (the name is stable afterwards). */
  get(): unknown;
  adapter(): string;
}

/** The `runtimeCore` global, as this slice calls it. */
export interface ManifestRuntimeCorePort {
  createContext(): RuntimeContext;
}

export interface ManifestDeps {
  fetch(url: string, init: ManifestFetchInit): Promise<ManifestFetchResponse>;
  storageGet(key: string): string | null;
  storageSet(key: string, value: string): void;
  storageRemove(key: string): void;
  /** The DbPort facade, or null before it mounts. */
  db(): ManifestDbPort | null;
  /** The kernel host (`runtimeCore`), or null when runtime.js did not load. */
  runtimeCore(): ManifestRuntimeCorePort | null;
  /** `tauriSvc.available()`: the desktop fallback profile. */
  shellAvailable(): boolean;
  /** The page origin for the host key. */
  origin(): string;
  /** `window.dispatchEvent(new CustomEvent(type, { detail }))`, guarded. */
  dispatch(type: string, detail: unknown): void;
  /** Boot now when the document is ready, else on DOMContentLoaded; nothing without a document. */
  scheduleStart(start: () => void): void;
}

/** A record value; used to read facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** The db facade is claimed once it is an object; its members are re-probed at each use. */
function isManifestDb(value: unknown): value is ManifestDbPort {
  return isRecord(value);
}

/** The kernel host needs a callable `createContext` (the old probe checked exactly this). */
function isRuntimeCorePort(value: unknown): value is ManifestRuntimeCorePort {
  return isRecord(value) && typeof value["createContext"] === "function";
}

/**
 * Resolve the manifest host dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the manifest product factory.
 */
export function resolveManifestDeps(): ManifestDeps {
  return {
    fetch(url: string, init: ManifestFetchInit): Promise<ManifestFetchResponse> {
      return window.fetch(url, init);
    },
    storageGet(key: string): string | null {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    storageSet(key: string, value: string): void {
      try {
        window.localStorage.setItem(key, value);
      } catch (e) {
        /* quota/private mode: hot window only */
      }
    },
    storageRemove(key: string): void {
      try {
        window.localStorage.removeItem(key);
      } catch (e) {
        /* nothing to undo */
      }
    },
    db(): ManifestDbPort | null {
      try {
        const raw: unknown = window.hostApi.service("dbSvc");
        return isManifestDb(raw) ? raw : null;
      } catch (e) {
        return null;
      }
    },
    runtimeCore(): ManifestRuntimeCorePort | null {
      try {
        const raw: unknown = window.hostApi.service("runtimeCore");
        return isRuntimeCorePort(raw) ? raw : null;
      } catch (e) {
        return null;
      }
    },
    shellAvailable(): boolean {
      try {
        const shell: unknown = window.hostApi.service("tauriSvc");
        if (!isRecord(shell) || typeof shell["available"] !== "function") return false;
        return !!Reflect.apply(shell["available"], shell, []);
      } catch (e) {
        return false;
      }
    },
    origin(): string {
      try {
        return window.location && window.location.origin ? String(window.location.origin) : "";
      } catch (e) {
        return "";
      }
    },
    dispatch(type: string, detail: unknown): void {
      try {
        if (typeof CustomEvent === "function") window.dispatchEvent(new CustomEvent(type, { detail: detail }));
      } catch (e) {
        /* Older shells without CustomEvent simply do not get the broadcast. */
      }
    },
    scheduleStart(start: () => void): void {
      // Node test realm: no boot. The exports are driven directly by the locks.
      if (typeof document === "undefined") return;
      if (document.readyState === "loading") {
        document.addEventListener("DOMContentLoaded", function () {
          start();
        });
        return;
      }
      start();
    },
  };
}
