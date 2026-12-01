/**
 * tooling/l0/wiring/agent-console.js — browser adapter for the agent console.
 *
 * Engine and page: services/ui/agent-console.ts decides what an event means; the typed factory
 * pair beside it (deps.ts + console.ts + styles.ts) owns the DOM tree, the stylesheet, the elapsed
 * clock and the permission promises. deps.ts is the only file in the slice that names `document`
 * or `window`.
 *
 * The frozen entry stays `globalThis.mountAgentConsole`; the orchestrator calls it with a wrapper
 * element and keeps the returned instance as `agentConsoleSvc`.
 */
(function () {
  var mount = initAgentConsole();
  globalThis.mountAgentConsole = function (container, opts) {
    return mount(container, opts);
  };
})();

import type * as AgentConsoleConsole from "../../../services/ui/agent-console/console.ts";
declare const initAgentConsole: () => AgentConsoleConsole.AgentConsoleMounter;
export type {};
