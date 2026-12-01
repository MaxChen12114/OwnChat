// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/agent-mode-orchestrator.ts
// (mode flag, button state, console health, target container, external settings and startup
// decisions); the panel DOM and the boot wiring live in the typed factories under
// services/ui/agent-mode-orchestrator/ (deps.ts is the only window reader). This file only starts
// the orchestrator.
//
// Invariants: the console root must be connected and in the slot the shell moves into its console;
// a restored session mounts lazily. There is no separate mobile panel any more.
(function () {
  "use strict";
  startAgentModeOrchestrator(resolveAgentModeDeps(window));
})();

import type * as AgentModeOrchestratorDeps from "../../../services/ui/agent-mode-orchestrator/deps.ts";
declare const resolveAgentModeDeps: (platform: Window) => AgentModeOrchestratorDeps.AgentModeDeps;
declare const startAgentModeOrchestrator: (deps: AgentModeOrchestratorDeps.AgentModeDeps) => void;
export type {};
