// Browser wiring for services/agent/tool-runtime.ts: the per-turn compiled tool set and its
// pre/execute/post pipeline. The registry, the scope and the hooks all arrive from the caller
// (services/agent/turn.ts), so this file only publishes the factory and the pure selection rule.
(function () {
  if (window.hostApi.service("toolRuntimeSvc") && window.hostApi.service("toolRuntimeSvc").v === 1) return;
  window.toolRuntimeSvc = {
    v: 1,
    create: createToolRuntime,
    compileToolSet: compileToolSet,
  };
})();

import type * as AgentToolRuntime from "../../../services/agent/tool-runtime.ts";
declare const compileToolSet: typeof AgentToolRuntime.compileToolSet;
declare const createToolRuntime: typeof AgentToolRuntime.createToolRuntime;
export type {};
