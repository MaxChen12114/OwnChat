// Browser wiring (injected by tooling/l0/emit.mjs): localStorage + the two live pools.
// Every rule — parse, unique id, capability whitelist, stale model — lives in the emitted TS
// product. This file only supplies the raw string, persists it, and answers the two validation
// questions from the page's own authorities:
//   · tool names  ← hostApi.tools.manifest (the generated tool manifest)
//   · model ids   ← the `modelPool` frozen contract (the top bar's list)
// A missing authority returns null ("cannot validate"), never an empty array ("no valid tools").
(function () {
  "use strict";

  var KEY = "cfw_agent_cards_v1";
  if (window.hostApi.hasService("agentCardsSvc")) return;

  function readRaw() {
    try {
      return window.localStorage.getItem(KEY);
    } catch (e) {
      return null;
    }
  }

  function writeRaw(text) {
    try {
      window.localStorage.setItem(KEY, text);
    } catch (e) {
      /* quota: the caller still gets the in-memory result of this call */
    }
  }

  function recOf(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    return value;
  }

  function toolIds() {
    try {
      var tools = recOf(window.hostApi.tools);
      var manifest = tools ? recOf(tools.manifest) : null;
      var entries = manifest && Array.isArray(manifest.entries) ? manifest.entries : null;
      if (!entries) return null;
      var ids = [];
      for (var i = 0; i < entries.length; i++) {
        var entry = recOf(entries[i]);
        var id = entry && typeof entry.id === "string" ? entry.id : "";
        if (id && ids.indexOf(id) < 0) ids.push(id);
      }
      return ids;
    } catch (e) {
      return null;
    }
  }

  function modelIds() {
    try {
      var pool = recOf(window.hostApi.get("modelPool"));
      if (!pool || !Array.isArray(pool.ids)) return null;
      return pool.ids.slice();
    } catch (e) {
      return null;
    }
  }

  window.hostApi.provideService("agentCardsSvc", createAgentCards({
    read: readRaw,
    write: writeRaw,
    toolIds: toolIds,
    modelIds: modelIds,
  }));
})();

declare const createAgentCards: typeof import("../../../services/agent/agent-cards.ts")["createAgentCards"];
export type {};
