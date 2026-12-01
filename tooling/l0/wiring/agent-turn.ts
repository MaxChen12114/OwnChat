// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name.
// Every module bridge is resolved per call, never captured: the kernel, events, console and
// character memory are globals assembled earlier in boot and can still be missing here. The
// `__context` instance (which closes over the app) and the permission-card policy arrive through
// `host` instead — they are page state, not platform surface.
(function () {
  if (window.hostApi.has("agentTurn")) return;
  var ports = {
    kernel: function () { return window.hostApi.service("AgentKernel") || null; },
    callLoop: function () { return window.hostApi.get("callLoop") || null; },
    events: function () { return window.hostApi.get("agentEvents") || null; },
    console: function () { return window.hostApi.service("agentConsoleSvc") || null; },
    charMemory: function () { return window.hostApi.get("charMemory") || null; },
    // L1/L2 memory facade: the turn-end auto writer reads cfw_mem_auto_v1 and calls remember().
    memory: function () { return window.hostApi.get("memCore") || null; },
    feedback: function () { return window.hostApi.service("feedbackSvc") || null; },
    // The tool-mode runtime (policy domain). Absent product → null → full mode, no tool_search.
    toolMode: function () { try { return window.hostApi.service("toolModeSvc") || null; } catch (e) { return null; } },
    // The scoped tool pipeline. Absent product → the kernel gets the app-built registry as-is.
    toolRuntime: function () { try { return window.hostApi.service("toolRuntimeSvc") || null; } catch (e) { return null; } },
    visionOn: function () {
      try { return !!window.hostApi.get("agentVisionOn"); } catch (e) { return false; }
    },
  };
  window.hostApi.provide("agentTurn", {
    create: function (o) { return createAgentTurn(ports, o); },
  });
})();


declare const createAgentTurn: (ports: unknown, args: unknown) => ReturnType<typeof import("../../../services/agent/turn.ts")["createAgentTurn"]>;
export type {};
