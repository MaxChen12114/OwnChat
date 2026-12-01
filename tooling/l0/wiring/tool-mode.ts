// Browser wiring (injected by tooling/l0/emit.mjs): publishes the per-turn tool-mode runtime with the
// policy modules injected from the policy products' emit bridges. An absent module degrades to a
// null dep — the runtime then behaves like full with no tool_search (the fallback lock), so a
// half-installed policy domain can never take the turn down.
(function () {
  if (window.hostApi.service("toolModeSvc") && window.hostApi.service("toolModeSvc").v === 1) return;
  var fnOrNull = function (name) {
    try { return typeof globalThis[name] === "function" ? globalThis[name] : null; } catch (e) { return null; }
  };
  window.toolModeSvc = {
    v: 1,
    readToolMode: readToolMode,
    createToolModeRuntime: function (input) {
      var o = input || {};
      o.deps = {
        applyToolPolicy: fnOrNull("applyToolPolicy"),
        registryToPolicyEntries: fnOrNull("registryToPolicyEntries"),
        toolSearchSchema: fnOrNull("toolSearchSchema"),
        TOOL_SEARCH_ID: (typeof globalThis.hostApi.service("TOOL_SEARCH_ID") === "string" && globalThis.hostApi.service("TOOL_SEARCH_ID") !== "")
          ? globalThis.hostApi.service("TOOL_SEARCH_ID") : null,
        matchEntries: fnOrNull("matchEntries"),
        createDiscovered: fnOrNull("createDiscovered"),
      };
      return createToolModeRuntime(o);
    },
  };
})();

import type * as PolicyToolMode from "../../../services/policy/tool-mode.ts";
declare const createToolModeRuntime: typeof PolicyToolMode.createToolModeRuntime;
declare const readToolMode: typeof PolicyToolMode.readToolMode;
export type {};
