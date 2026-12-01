/**
 * tooling/l0/wiring/dev.js — the developer console's single browser adapter.
 *
 * The console (services/dev/console.ts plus the factories under services/dev/console/) touches no
 * `window` service and no `document` root itself; `resolveDevDeps` is the only reader. This file
 * does the other half of the seam: resolve the dependencies, mount the product, publish the frozen
 * global app.js spreads, and register the boot sequence on DOMContentLoaded.
 *
 * Why DOMContentLoaded and not an immediate call: the script loads in <head> (boot row 118), before
 * the topbar, the settings slot and the composer exist. Every boot step looks nodes up, so it must
 * run after the document is parsed — the same timing the old single-IIFE adapter had.
 */
(function () {
  "use strict";

  var dev = initDevConsole(resolveDevDeps());

  // Frozen global: app.js later spreads this object and overrides its own members on top, so the
  // member names and count inside the handle are an external contract (see console/handle.ts).
  window.devSvc = dev.api;

  document.addEventListener("DOMContentLoaded", dev.boot);
})();

import type * as ConsoleDeps from "../../../services/dev/console/deps.ts";
declare const initDevConsole: (deps: ConsoleDeps.DevDeps) => { api: Window['devSvc']; boot(): void };
declare const resolveDevDeps: typeof ConsoleDeps.resolveDevDeps;
export type {};
