// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/memory/core.ts (L1 episodes,
// L2 conclusions, recall) plus the typed factories under services/memory/core/.
//
// The contract (unchanged): hostApi.provide("memCore", <facade>); when the runtime host is present
// the whole block is a plugin injecting `db`, and `ctx.provide("memory", { v, core, ready })` is the
// cross-plugin surface. `dispose` flips the dependency object's disposed flag and clears `memCore`
// only when it still points at this instance.
//
// This file only chooses the path and registers the plugin. The one-time IndexedDB migration, the
// deferred SQL port, the transformers loader and every page read live in
// services/memory/core/{migrate,vector,deps,product}.ts.
(function () {
  "use strict";
  var HOST = (typeof window !== "undefined" && window.hostApi.service("runtimeCore") && window.hostApi.service("runtimeCore").host) || null;

  function apply(ctx) {
    var product = initMemory(resolveMemoryDeps(ctx));
    return function dispose() {
      product.dispose();
    };
  }

  var mod = { name: "memory", inject: ["db"], apply: apply };
  if (HOST) {
    HOST.define("memory", mod);
    HOST.start("memory");
    return;
  }
  apply({ get: function () { return null; }, provide: function () {} });
})();

import type * as CoreDeps from "../../../services/memory/core/deps.ts";
import type * as CoreProduct from "../../../services/memory/core/product.ts";
declare const initMemory: (deps: CoreDeps.MemoryDeps) => CoreProduct.MemoryProduct;
declare const resolveMemoryDeps: typeof CoreDeps.resolveMemoryDeps;
export type {};
