// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/data/agent-workspace.ts (the data
// layer) plus the typed storage modules under services/data/agent-workspace/; this file owns the
// frozen global contract and nothing else.
//
// Agent file workspace: `workspace` for current files, `workspace_versions` for history and
// `workspace_blobs` for content-addressed snapshot texts come from the unified SQLite trio reached
// through the resolved dependency object; the legacy IndexedDB database is the one-time import
// source and the fallback for a page whose DbPort or 0003 tables are missing. The two "export to
// real disk" channels and the six file tools are inside the product.
(function () {
  window.hostApi.provide("agentWorkspace", initAgentWorkspace(resolveWorkspaceDeps()));
})();

import type * as AgentWorkspaceDeps from "../../../services/data/agent-workspace/deps.ts";
import type * as DataAgentWorkspace from "../../../services/data/agent-workspace.ts";
declare const initAgentWorkspace: (deps: AgentWorkspaceDeps.WorkspaceDeps) => DataAgentWorkspace.AgentWorkspaceProduct;
declare const resolveWorkspaceDeps: typeof AgentWorkspaceDeps.resolveWorkspaceDeps;
export type {};
