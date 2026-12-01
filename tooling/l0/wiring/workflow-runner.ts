// Classic binding for services/agent/workflow-runner.ts. The executor reads no global: the schema
// port resolves the workflowSchema contract on every call, so a schema loaded after this product is
// still visible to the next run. This file only publishes the workflowRunner contract.
(function () {
  "use strict";
  if (window.hostApi.has("workflowRunner")) return;
  window.hostApi.provide("workflowRunner", createWorkflowRunner(function () {
    return window.hostApi.get("workflowSchema") || null;
  }));
})();


declare const createWorkflowRunner: (schema: () => unknown) => ReturnType<typeof import("../../../services/agent/workflow-runner.ts")["createWorkflowRunner"]>;
export type {};
