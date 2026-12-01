// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation moved to services/agent/registry.ts; this file only binds the name and injects
// ports. Eleven optional capabilities are fetched by name (the old code did global[s.key]), hence
// shell(key); coreTools returns the tools bundle directly — when it is missing the service call throws
// a TypeError on purpose, because that dependency is hard and must not degrade silently.
(function () {
  var existing = window.hostApi.get("agentRegistry");
  if (existing && existing.v === 1) return;
  window.hostApi.provide("agentRegistry", createAgentRegistry({
    shell: function (key) { return window[key]; },
    envContext: function () { return window.hostApi.get("envContext"); },
    coreTools: function () { return window.hostApi.service("OwnChatTools"); },
    storage: {
      getItem: function (key) { return window.localStorage.getItem(key); },
    },
  }));
})();


declare const createAgentRegistry: (ports: unknown) => ReturnType<typeof import("../../../services/agent/registry.ts")["createAgentRegistry"]>;
export type {};
