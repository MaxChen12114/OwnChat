/**
 * tooling/l0/wiring/agent-control.ts — the agent control console's single browser adapter.
 *
 * The console (services/ui/agent-control.ts plus the factories under services/ui/agent-control/)
 * touches no `window` service, no `localStorage` and no document root itself;
 * `resolveAgentControlDeps` is the only reader. This file does the other half of the seam: resolve
 * the dependencies, mount the product, and publish the frozen facade the rest of the page opens.
 *
 * The `hostApi.has("agentControl")` guard is the idempotence rule: a second copy of this script (a
 * lazy re-include in the shell) must not mount a second modal over the live one.
 */
(function () {
  "use strict";

  if (window.hostApi.has("agentControl")) return;

  var product = initAgentControl(resolveAgentControlDeps());

  window.hostApi.provide("agentControl", {
    open: product.open,
    close: product.close,
    switchTab: product.switchTab,
    refresh: product.refresh,
  });
})();

import type * as AgentControlDeps from "../../../services/ui/agent-control/deps.ts";
import type * as UiAgentControl from "../../../services/ui/agent-control.ts";
declare const initAgentControl: (deps: AgentControlDeps.AgentControlDeps) => UiAgentControl.AgentControlProduct;
declare const resolveAgentControlDeps: typeof AgentControlDeps.resolveAgentControlDeps;
export type {};
