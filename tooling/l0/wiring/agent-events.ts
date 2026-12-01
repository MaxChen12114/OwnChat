// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation moved to services/agent/events.ts. That module has no environment of its own (all
// nine capabilities come in through create(host)), so here we only bind the frozen name and guard
// against a double install — no ports to inject.
(function () {
  var existing = window.hostApi.get("agentEvents");
  if (existing && existing.v === 1) return;
  window.hostApi.provide("agentEvents", createAgentEvents());
})();

import type * as AgentEvents from "../../../services/agent/events.ts";
declare const createAgentEvents: typeof AgentEvents.createAgentEvents;
export type {};
