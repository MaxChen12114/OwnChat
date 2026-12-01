// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/agent/steps.ts (brief line, step
// and panel states, the summary text, the replay dispatch) plus the typed DOM modules under
// services/agent/steps/; this file owns the frozen global contract and the boot guard.
//
// One reply = one collapsible panel containing one continuous timeline: round 1 (thinking, preamble,
// tool cards), round 2, ...; when it finishes the panel collapses into a one-line summary and the
// actual answer lives below it. Shaped after ZCode.
//
// Three entries share the DOM: renderTurn (history, collapsed), mountLive (live, auto-collapses when
// done) and replay (switching back to a background conversation feeds the recorded rounds through the
// same live handle). Loading twice must not replace a live panel's controller, which is what the
// `has` guard is for.
(function () {
  "use strict";
  if (window.hostApi.has("agentSteps")) return;
  window.hostApi.provide("agentSteps", initAgentSteps(resolveStepsDeps()));
})();

import type * as StepsDeps from "../../../services/agent/steps/deps.ts";
import type * as AgentSteps from "../../../services/agent/steps.ts";
declare const initAgentSteps: (deps: StepsDeps.StepsDeps) => AgentSteps.AgentStepsProduct;
declare const resolveStepsDeps: typeof StepsDeps.resolveStepsDeps;
export type {};
