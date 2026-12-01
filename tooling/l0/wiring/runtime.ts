// Browser wiring, appended by tooling/l0/emit.mjs. Engine: core/runtime.ts (the Cordis subset: provide / get /
// inject / effect / fork). The page host — the plugin registry, the private root with its loud `db`
// stub, the dispose ledger and the two default ports — lives in the typed factories under
// core/runtime/ (deps / defaults / host / product); deps.ts is the one platform reader.
//
// Public API: window.runtimeCore = { v, createContext, RuntimeContext, host }. The kernel used to be
// P0-only (tests as its sole consumer); the DbPort facade is its first boot consumer, so the artifact
// is now on the boot manifest. T4-A mounts its plugins on `dbSvc.context`, which is a context from
// here — publishing the constructor too keeps that code independent of this file's wiring.
//
// The host is deliberately thin: it owns the plugin *registry* (define / start / unmount / status),
// not the plugins. Each leaf wiring declares its module and the host decides whether the dependency
// graph lets it apply. Two consequences worth knowing:
//   · PENDING is visible, never silent. A plugin whose `inject` names are missing stays pending and
//     `status()` reports the missing names; the status panel renders that list.
//   · `unmount(name, reason)` is the only teardown entry, so "why did it go away" is recorded.
//     That record is what the status panel shows as the last dispose reason.
(function (g) {
  "use strict";
  if (g.hostApi.service("runtimeCore")) return;
  g.runtimeCore = initRuntimeCore();
})(window);

import type * as RuntimeProduct from "../../../core/runtime/product.ts";
declare const initRuntimeCore: () => RuntimeProduct.RuntimeCoreProduct;
export type {};
