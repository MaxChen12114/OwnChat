// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name.
//
// Mounted as a runtime plugin (`ctx.plugin`) so the ledger's provider has a lifecycle. The
// plugin injects `db` — the ledger writes through localStorage today, but the cost aggregates are
// the first thing a host wants to read from the unified store, and declaring the dependency now is
// what keeps that switch a provider change instead of a call-site sweep. The frozen
// `costLedger` contract stays a façade over the same object; `dispose` clears it unless someone
// replaced it (a remount owns the name, not this instance).
(function () {
  "use strict";
  var core = typeof window !== "undefined" ? window.hostApi.service("runtimeCore") : null;
  var HOST = (core && core.host) || null;

  function apply(ctx) {
    if (window.hostApi.has("costLedger")) return function () {};
    var db = ctx && typeof ctx.get === "function" ? ctx.get("db") : null;
    var ports = {
      storage: {
        getItem: function (key) { return window.localStorage.getItem(key); },
        setItem: function (key, value) { window.localStorage.setItem(key, value); },
      },
      builtinPricing: function () { return window.hostApi.service("DEEPSEEK_PRICING") || {}; },
      defaultPricing: function () { return window.hostApi.service("DEEPSEEK_PRICING_DEFAULT") || null; },
      onCostAdded: function () {
        var sync = window.hostApi.service("syncSvc");
        if (sync && sync.markCostDirty) { try { sync.markCostDirty(); } catch (e) { swallow("wiring.cost", e); } }
      },
    };
    var api = {
      v: 1,
      formatTurnStats: formatTurnStats,
      formatAgentRoundStats: formatAgentRoundStats,
      create: function (host) { return createLedger(ports, host); },
    };
    window.hostApi.provide("costLedger", api);
    // The service half: other plugins inject the factory, never the window name.
    if (ctx && typeof ctx.provide === "function") {
      ctx.provide("cost", {
        v: 1,
        db: db,
        create: api.create,
        formatTurnStats: formatTurnStats,
        formatAgentRoundStats: formatAgentRoundStats,
      });
    }
    return function dispose() {
      if (window.hostApi.get("costLedger") === api) {
        window.hostApi.provide("costLedger", undefined);
      }
    };
  }

  var mod = { name: "cost", inject: ["db"], apply: apply };
  if (HOST) {
    HOST.define("cost", mod);
    HOST.start("cost");
    return;
  }
  // No runtime host (a stripped build): mount exactly as before and keep the façade.
  apply({ get: function () { return null; }, provide: function () {} });
})();

import type * as CostLedger from "../../../services/cost/ledger.ts";
declare const createLedger: typeof CostLedger.createLedger;
declare const formatAgentRoundStats: typeof CostLedger.formatAgentRoundStats;
declare const formatTurnStats: typeof CostLedger.formatTurnStats;
export type {};
