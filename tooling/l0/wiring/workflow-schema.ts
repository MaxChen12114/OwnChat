// Classic binding for services/agent/workflow-schema.ts. Every validation and interpolation rule
// lives in the service; this file only publishes the workflowSchema contract so pack authors and
// the runner's per-call port both see the same object.
(function () {
  "use strict";
  if (window.hostApi.has("workflowSchema")) return;
  window.hostApi.provide("workflowSchema", createWorkflowSchema());
})();

import type * as AgentWorkflowSchema from "../../../services/agent/workflow-schema.ts";
declare const createWorkflowSchema: typeof AgentWorkflowSchema.createWorkflowSchema;
export type {};
