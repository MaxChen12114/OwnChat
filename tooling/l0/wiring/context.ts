// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the existing window contract.
// The bridges are getters rather than snapshotted fields, so a module that loads after this one is
// still reachable — the old file read them at call time for the same reason. Every bridge name is
// spelled out in full with the `window.` prefix: an alias makes the contract scan count drop to
// zero and look like the name was retired.
(function () {
  if (window.hostApi.has("context")) return;

  var env: import("../../../services/chat/context.ts").ContextEnv = {
    storage: {
      getItem: function (key) { return window.localStorage.getItem(key); },
      setItem: function (key, value) { window.localStorage.setItem(key, value); },
      removeItem: function (key) { window.localStorage.removeItem(key); },
    },
    // The `#modelSel` / `cfw_model` lookup for the compaction limit lives here; a throw becomes the
    // empty string and the service falls back to the 128K default.
    modelId: function () {
      try {
        var sel = document.getElementById("modelSel");
        return (sel && "value" in sel ? String(sel.value) : "") || window.localStorage.getItem("cfw_model") || "";
      } catch (e) { return ""; }
    },
  };
  Object.defineProperties(env, {
    multi: { get: function () { return window.hostApi.service("multiSvc"); }, enumerable: true },
    character: { get: function () { return window.hostApi.service("characterSvc"); }, enumerable: true },
    agentKernel: { get: function () { return window.hostApi.service("AgentKernel"); }, enumerable: true },
    ctxExact: { get: function () { return window.hostApi.service("APP_CTX_EXACT"); }, enumerable: true },
    ctxHints: { get: function () { return window.hostApi.service("APP_CTX_HINTS"); }, enumerable: true },
  });

  var factory = createContextFactory(env);
  window.hostApi.provide("context", { create: factory.create });
})();

import type * as ChatContext from "../../../services/chat/context.ts";
declare const createContextFactory: typeof ChatContext.createContextFactory;
export type {};
