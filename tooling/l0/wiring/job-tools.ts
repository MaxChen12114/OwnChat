// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation moved to services/agent/job-tools.ts. Ports are storage (the config, which holds
// the shared secret), fetch, the toast host, the `cfw:job` event and the content panel.
(function (g) {
  "use strict";
  var api = createJobTools({
    storage: { getItem: function (key) { return g.localStorage.getItem(key); } },
    fetch: function (url, init) { return g.fetch(url, init); },
    toast: function (msg, ms) {
      try { if (window.hostApi.service("feedbackSvc") && typeof window.hostApi.service("feedbackSvc").toast === "function") window.hostApi.service("feedbackSvc").toast(msg, { ms: ms }); } catch (e) { swallow("wiring.job-tools", e); }
    },
    notify: function (detail) {
      try { g.dispatchEvent(new CustomEvent("cfw:job", { detail: detail })); } catch (e) { swallow("wiring.job-tools", e); }
    },
    panel: function () { return window.hostApi.service("panelSvc") || null; },
    endpoints: function () {
      var svc = window.hostApi.service("endpointsSvc");
      if (!svc) throw new Error("job-tools: endpointsSvc is not mounted");
      return svc;
    },
  });
  window.hostApi.provide("jobTools", {
    defineTools: api.defineTools,
    readConfig: api.readConfig,
    configured: api.configured,
    submit: api.submit,
    test: api.test,
    pollJob: api.pollJob,
    _consumeView: api.consumeView,
    _resolveArtifactsUrl: api.resolveArtifactsUrl,
    __v: 1,
  });
})(window);


declare const createJobTools: (ports: unknown) => ReturnType<typeof import("../../../services/agent/job-tools.ts")["createJobTools"]>;
export type {};
