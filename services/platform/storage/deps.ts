/**
 * The hot-window KV service's dependency surface: the page's localStorage, the optional Tauri shell,
 * the document and the window listener targets, plus the one resolver allowed to read them.
 *
 * Why this file exists: `tooling/l0/wiring/storage.js` used to detect the shell, build the native IO,
 * choose an adapter, register the flush listeners and publish `storageSvc` in one classic script.
 * `mount.ts` is a typed factory now; this resolver is the only place that names `tauriSvc`,
 * `localStorage` or `document`.
 *
 * The shell probe stays lazy and swallowed: a hostile or absent shell means the localStorage
 * sibling, never a boot-time crash — the old `try { ... } catch { shell = null }` contract.
 * @module services/platform/storage/deps
 */

import type { HostServiceReader } from "../../../core/host-api";

/** The shell members the KV transport uses; `invoke` is required by the old code path. */
export interface StorageShell {
  available?(): boolean;
  invoke(cmd: string, args?: unknown): Promise<unknown>;
  listen?(event: string, handler: () => void): unknown;
}

/** The listener target shape the flush subscriptions need. */
export interface ListenerTarget {
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

/** The platform global as this slice reads it. */
export interface StoragePlatformGlobal {
  localStorage: Storage;
  document?: Document | null;
  /** The registry view this slice needs: the shell probe arrives as a service read. */
  hostApi?: HostServiceReader;
  addEventListener?(type: string, listener: () => void): void;
  removeEventListener?(type: string, listener: () => void): void;
}

/** Everything the mount factory needs from the platform. */
export interface StorageDeps {
  readonly localStorage: Storage;
  readonly document: Document | null;
  /** The window target for `pagehide` / `beforeunload`. */
  readonly page: ListenerTarget;
  /** `tauriSvc` when `available()` answers true; null otherwise (including when it throws). */
  shell(): StorageShell | null;
}

/**
 * Resolve the slice's dependency object from the platform global the adapter passed in.
 * @param global - `globalThis` (or the old IIFE's `window`) as the adapter saw it.
 */
export function resolveStorageDeps(global: StoragePlatformGlobal): StorageDeps {
  return {
    get localStorage() {
      return global.localStorage;
    },
    get document() {
      return global.document || null;
    },
    get page() {
      return global;
    },
    shell(): StorageShell | null {
      try {
        const shell = global.hostApi.service("tauriSvc");
        if (shell && typeof shell.available === "function" && shell.available()) return shell;
      } catch (e) {
        // A hostile or absent shell means the localStorage sibling, never a boot-time crash.
      }
      return null;
    },
  };
}
