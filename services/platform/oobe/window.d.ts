/**
 * The wizard's two page globals, declared once so `deps.ts`'s resolver can name them without an
 * assertion.
 *
 * Neither is a frozen `window.__*` contract: `storageSvc` and `hostSvc` are ordinary product globals
 * published by tooling/l0/wiring/storage.js and tooling/l0/wiring/host.js, and the wizard is the
 * only reader that needs their shapes declared. `tauriSvc`, `authSvc`, `themeSvc`, `providersSvc`
 * and `__i18n` already have declarations (settings / chat-app / tools slices and lib/i18n) and are
 * narrowed in deps.ts instead of redeclared here.
 * @module services/platform/oobe/window
 */
import type { OobeHostPort, OobeStoragePort } from "./deps.ts";

declare global {
  interface Window {
    /** tooling/l0/wiring/storage.js → services/platform/storage.ts: the hot-window KV + namespaces. */
    storageSvc?: OobeStoragePort;
    /** tooling/l0/wiring/host.js → services/platform/host.ts: base, pre-router fetch, refresh. */
    hostSvc?: OobeHostPort;
  }
}

export {};
