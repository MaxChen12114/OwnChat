/**
 * The frozen `devSvc` handle: the seven methods the rest of the page calls, assembled from the
 * slice's factories.
 *
 * Why it is not the adapter's literal: app.js later spreads this object and overrides its own
 * members on top, so the member names and count are an external contract. Keeping the literal here
 * (with the type beside it) puts that contract next to the code that feeds it, and leaves the
 * browser adapter with nothing but `window.devSvc = product.api`.
 * @module services/dev/console/handle
 */
import type { DevDeps } from "./deps";
import type { DevLate } from "./state";
import type { CaptureEntry } from "../console";
import { DEV_CONSOLE_MODE_KEY, DEV_DEBUG_KEY, recordPayload } from "../console";

/** The frozen handle; app.js spreads it, the Dev Panel reads `debug` back. */
export interface DevHandle {
  isOn(): boolean;
  debug: boolean;
  log(...args: unknown[]): void;
  enable(): void;
  disable(): void;
  toggle(): void;
  exportLS(): Record<string, string>;
  setLastPayload(payload: unknown): CaptureEntry;
  openPanel(): void;
}

/**
 * Build the handle.
 * @param deps - resolved platform ports.
 * @param late - cross-factory calls; only the three published methods read it.
 * @returns The object the adapter assigns to `window.devSvc`.
 */
export function createDevHandle(deps: DevDeps, late: DevLate): DevHandle {
  function isOn(): boolean {
    return deps.storage.get(DEV_CONSOLE_MODE_KEY) === "1";
  }

  function setLastPayload(payload: unknown): CaptureEntry {
    let requestBytes = 0;
    try {
      requestBytes = new Blob([JSON.stringify(payload || {})]).size;
    } catch (e) {
      try {
        requestBytes = JSON.stringify(payload || {}).length;
      } catch (_) {
        /* an unserialisable payload is captured with requestBytes 0, exactly as before */
      }
    }
    return recordPayload(payload, deps.win.now(), requestBytes, isOn());
  }

  const api: DevHandle = {
    isOn: isOn,
    debug: deps.storage.get(DEV_DEBUG_KEY) === "1",
    log: function (...a: unknown[]) {
      if (api.debug) console.log("[dev]", ...a);
    },
    enable: function () {
      deps.storage.set(DEV_CONSOLE_MODE_KEY, "1");
      deps.win.reload();
    },
    disable: function () {
      deps.storage.remove(DEV_CONSOLE_MODE_KEY);
      deps.win.reload();
    },
    toggle: function () {
      if (late.toggleDev) late.toggleDev();
    },
    exportLS: function () {
      return late.exportCfwLs ? late.exportCfwLs() : {};
    },
    setLastPayload: setLastPayload,
    openPanel: function () {
      if (late.openPanel) late.openPanel();
    },
  };
  return api;
}
