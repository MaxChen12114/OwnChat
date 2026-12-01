// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/data/sync.ts (the five
// channels and their merge/lifecycle fragments) plus the typed factories under services/data/sync/.
//
// Public API (unchanged): the 44-member `window.syncSvc` built by services/data/sync/product.ts.
//
// This file only registers the runtime plugin (injecting `transport` and `db`) and publishes the
// facade on the plain-script path. The five platform ports (localStorage, IndexedDB, tracked timers,
// HTTP, the port bundle) live in platform.ts, the same-tab storage patch + `storage` listener +
// desktop flush hook in patch.ts, and deps.ts is the slice's only page reader.
(function (g) {
  "use strict";
  var host = g.hostApi.service("runtimeCore") && g.hostApi.service("runtimeCore").host ? g.hostApi.service("runtimeCore").host : null;

  function apply(ctx) {
    if (g.hostApi.service("syncSvc")) return function () {};
    var product = initSync(resolveSyncDeps(ctx));
    g.syncSvc = product.api;
    var disposeProduct = product.start();
    return function dispose() {
      disposeProduct();
      if (g.hostApi.service("syncSvc") === product.api) {
        try { delete g.syncSvc; } catch (e) { g.syncSvc = undefined; }
      }
    };
  }

  var mod = { name: "sync", inject: ["transport", "db"], apply: apply };
  if (host) {
    host.define("sync", mod);
    host.start("sync");
    return;
  }
  apply({ get: function () { return null; } });
})(typeof window !== "undefined" ? window : globalThis);

import type * as SyncDeps from "../../../services/data/sync/deps.ts";
import type * as SyncProduct from "../../../services/data/sync/product.ts";
declare const initSync: (deps: SyncDeps.SyncDeps) => SyncProduct.SyncProduct;
declare const resolveSyncDeps: typeof SyncDeps.resolveSyncDeps;
export type {};
