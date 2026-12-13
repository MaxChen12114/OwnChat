// Browser wiring (injected by tooling/l0/emit.mjs): localStorage only.
// Every rule — sanitize, dedupe, the empty-graph-deletes-the-entry contract, the chain fallback
// projection — lives in the emitted TS product. This file supplies the raw string and persists it,
// so the console's slice modules never touch `window.localStorage` themselves.
(function () {
  "use strict";

  var KEY = "cfw_agent_graph_v1";
  if (window.hostApi.hasService("agentGraphSvc")) return;

  function readRaw() {
    try {
      return window.localStorage.getItem(KEY);
    } catch (e) {
      return null;
    }
  }

  function writeRaw(text) {
    try {
      window.localStorage.setItem(KEY, text);
    } catch (e) {
      /* quota: the caller still gets the in-memory result of this call */
    }
  }

  window.hostApi.provideService("agentGraphSvc", createAgentGraph({
    read: readRaw,
    write: writeRaw,
  }));
})();

declare const createAgentGraph: typeof import("../../../services/agent/agent-graph.ts")["createAgentGraph"];
export type {};
