// Browser wiring for services/agent/agent-flow.ts — the `__agentFlow` tool shell.
//
// Every rule (chain → steps, supervisor last, prompt composition, summary formatting) lives in the
// emitted TS product. This file only supplies live ports, each read per call because the card
// store, the chain map, the settings product and the workflow runner all mount after this script:
//   · cards        ← agentCardsSvc (the parsed card list)
//   · chain        ← settingsAgentTools.readAgentChain(convId)
//   · readGraph    ← agentGraphSvc.readAgentGraph(convId); null when the graph store is absent
//   · activeConvId ← appSvc.getActiveConvId()
//   · resolveModel ← the bridged resolveAgentModel + the conversation map + the top-bar model
//   · runner       ← the workflowRunner contract (hostApi.get)
(function () {
  "use strict";

  if (window.hostApi.has("agentFlow")) return;

  function recOf(value) {
    if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
    return value;
  }

  function methodOf(value, key) {
    var rec = recOf(value);
    var fn = rec ? rec[key] : null;
    return typeof fn === "function" ? fn : null;
  }

  function textOf(value) {
    return typeof value === "string" ? value.trim() : "";
  }

  function readCards() {
    var svc = window.hostApi.service("agentCardsSvc");
    var read = methodOf(svc, "readAgentCards");
    if (!read) return [];
    try {
      var out = Reflect.apply(read, svc, []);
      return Array.isArray(out) ? out : [];
    } catch (e) {
      return [];
    }
  }

  function readChain(convId) {
    var svc = window.hostApi.service("settingsAgentTools");
    var read = methodOf(svc, "readAgentChain");
    if (!read) return [];
    try {
      var out = Reflect.apply(read, svc, [convId]);
      return Array.isArray(out) ? out : [];
    } catch (e) {
      return [];
    }
  }

  /**
   * One conversation's stored graph, or null so the compiler falls back to the reporting chain.
   * Read per call: agent-graph.js is a later script in the boot list, and a missing service must
   * mean "no graph", never a frozen snapshot taken before it mounted.
   */
  function readGraph(convId) {
    var svc = window.hostApi.service("agentGraphSvc");
    var read = methodOf(svc, "readAgentGraph");
    if (!read) return null;
    try {
      var out = Reflect.apply(read, svc, [convId]);
      return out && typeof out === "object" ? out : null;
    } catch (e) {
      return null;
    }
  }

  function activeConvId() {
    var svc = window.hostApi.service("appSvc");
    var get = methodOf(svc, "getActiveConvId");
    if (!get) return "";
    try {
      return textOf(Reflect.apply(get, svc, []));
    } catch (e) {
      return "";
    }
  }

  /** The top-bar selection, with the legacy cfw_model fallback. */
  function pageModel() {
    try {
      var sel = document.getElementById("modelSel");
      var picked = sel && "value" in sel ? String(sel.value) : "";
      return picked || window.localStorage.getItem("cfw_model") || "";
    } catch (e) {
      return "";
    }
  }

  /**
   * The per-agent chain for a card with no own model: this agent's binding → the conversation
   * default → the page selection. The precedence lives in resolveAgentModel; this function only
   * supplies the two maps, so a second copy of the order cannot appear here.
   */
  function resolveModel(agentId, convId) {
    var page = pageModel();
    var resolver = window.resolveAgentModel;
    if (typeof resolver !== "function") return page;
    var svc = window.hostApi.service("settingsAgentTools");
    var readModels = methodOf(svc, "readConvAgentModels");
    var convModels: Record<string, unknown> = {};
    if (readModels && convId) {
      try {
        var row = Reflect.apply(readModels, svc, [convId]);
        if (recOf(row)) convModels[convId] = row;
      } catch (e) {
        /* an unreadable map means "no binding", exactly like an empty one */
      }
    }
    try {
      return textOf(Reflect.apply(resolver, undefined, [{
        scope: "work",
        agentKey: agentId,
        convId: convId,
        convModels: convModels,
        fallback: page,
      }])) || page;
    } catch (e) {
      return page;
    }
  }

  var product = createAgentFlow({
    cards: readCards,
    chain: readChain,
    readGraph: readGraph,
    activeConvId: activeConvId,
    resolveModel: resolveModel,
    runner: function () { return window.hostApi.get("workflowRunner"); },
  });

  window.hostApi.provide("agentFlow", {
    v: 1,
    defineTools: product.defineTools,
  });
})();


declare const createAgentFlow: typeof import("../../../services/agent/agent-flow.ts")["createAgentFlow"];
export type {};
