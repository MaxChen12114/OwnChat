// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name.
(function () {
  var G = (typeof window !== "undefined" ? window : globalThis);
  if (G.__convAutoname) return;
  var ports = {
    storage: { getItem: function (k) { return G.localStorage.getItem(k); }, setItem: function (k, v) { G.localStorage.setItem(k, v); } },
    getApp: function () { return G.hostApi.service("appSvc") || null; },
    getConvList: function () { return G.hostApi.get("convList") || null; },
  };
  G.__convAutoname = createAutoname(ports);
})();

import type * as ConvAutoname from "../../../services/conv/autoname.ts";
declare const createAutoname: typeof ConvAutoname.createAutoname;
export type {};
