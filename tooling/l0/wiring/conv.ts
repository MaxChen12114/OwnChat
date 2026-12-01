// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name.
(function () {
  var G = (typeof window !== "undefined" ? window : globalThis);
  if (G.hostApi.has("convStore")) return;
  var LS = G.localStorage;
  var ports = { storage: { getItem: function (k) { return LS.getItem(k); }, setItem: function (k, v) { LS.setItem(k, v); }, removeItem: function (k) { LS.removeItem(k); } } };
  G.hostApi.provide("convStore", { create: function (host) { return createConvStore(ports, host); } });
})();

import type * as ConvStore from "../../../services/conv/store.ts";
declare const createConvStore: typeof ConvStore.createConvStore;
export type {};
