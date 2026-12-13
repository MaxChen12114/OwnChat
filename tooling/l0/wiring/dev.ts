/**
 * tooling/l0/wiring/dev.js — the developer console's single browser adapter.
 *
 * The console (services/dev/console.ts plus the factories under services/dev/console/) touches no
 * `window` service and no `document` root itself; `resolveDevDeps` is the only reader. This file
 * does the other half of the seam: resolve the dependencies, mount the product, publish the frozen
 * global app.js spreads, and register the boot sequence on DOMContentLoaded.
 *
 * Why DOMContentLoaded and not an immediate call: the boot scripts are appended dynamically, so
 * this file can finish loading after the document is already parsed. Every boot step looks nodes up
 * and must run once every node exists — either later than DOMContentLoaded (immediate call) or
 * before it (listener). Registering the listener unconditionally meant a slow mobile load silently
 * skipped the whole boot: the developer tab stayed empty forever (2026-12-08 phone report).
 */
(function () {
  "use strict";

  var dev = initDevConsole(resolveDevDeps());

  // Frozen global: app.js later spreads this object and overrides its own members on top, so the
  // member names and count inside the handle are an external contract (see console/handle.ts).
  window.devSvc = dev.api;

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", dev.boot);
  else dev.boot();
})();

import type * as ConsoleDeps from "../../../services/dev/console/deps.ts";
declare const initDevConsole: (deps: ConsoleDeps.DevDeps) => { api: Window['devSvc']; boot(): void };
declare const resolveDevDeps: typeof ConsoleDeps.resolveDevDeps;
export type {};
