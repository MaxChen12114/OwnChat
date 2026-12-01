// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation moved to services/agent/council-tools.ts. Ports are storage (the address override),
// fetch, and the content panel (used to mirror a thread into the discussion view).
(function (g) {
  "use strict";
  if (window.hostApi.has("councilTools")) return;
  var api = createCouncilTools({
    storage: { getItem: function (key) { return g.localStorage.getItem(key); } },
    fetch: function (url, init) { return g.fetch(url, init); },
    panel: function () { return window.hostApi.service("panelSvc") || null; },
    endpoints: function () {
      var svc = window.hostApi.service("endpointsSvc");
      if (!svc) throw new Error("council-tools: endpointsSvc is not mounted");
      return svc;
    },
  });
  window.hostApi.provide("councilTools", { defineTools: api.defineTools, __v: 1 });
})(window);


declare const createCouncilTools: (ports: unknown) => ReturnType<typeof import("../../../services/agent/council-tools.ts")["createCouncilTools"]>;
export type {};
