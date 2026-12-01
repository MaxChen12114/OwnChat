// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/local/local-exec-tools.ts; this file
// owns localStorage, fetch, the desktop probe and the published tool-group object. The desktop
// build registers the same four tool names through the invoke-based module, so registration is
// skipped whenever that bridge is present — never both.
(function () {
  "use strict";
  if (window.hostApi.has("localExecTools")) return;

  var ports = {
    storage: { getItem: function (k) { return localStorage.getItem(k); } },
    fetchImpl: function (url, init) { return fetch(url, init); },
    desktop: function () { return !!(window.hostApi.service("tauriSvc") && window.hostApi.service("tauriSvc").has()); },
    endpoints: function () {
      var svc = window.hostApi.service("endpointsSvc");
      if (!svc) throw new Error("local-exec-tools: endpointsSvc is not mounted");
      return svc;
    },
  };

  window.hostApi.provide("localExecTools", {
    defineTools: function (registry) { lexDefineTools(ports, registry); },
    ready: function () { return lexReady(lexConfig(ports.storage)); },
    __v: 1,
  });
})();

import type * as LocalLocalExecTools from "../../../services/local/local-exec-tools.ts";
declare const lexConfig: typeof LocalLocalExecTools.lexConfig;
declare const lexDefineTools: typeof LocalLocalExecTools.lexDefineTools;
declare const lexReady: typeof LocalLocalExecTools.lexReady;
export type {};
