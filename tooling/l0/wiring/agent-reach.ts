// Browser wiring for services/agent/reach.ts: the six-tool internet layer.
//
// The product owns the tool bodies, their schemas and descriptions, the three fetch paths and the
// deadline wrappers; this file is its only browser exit. It resolves the page ports once (that
// resolver, in services/agent/reach/deps.ts, is the slice's single global reader), builds one
// product and publishes the frozen name the rest of the page already uses.
//
// Why exactly this shape: `AgentReach` is read by name from the load self-check
// (services/agent/env-context.ts reads `defineTools` and `diagnose`), by the tools bundle's
// registry fallback and by manual console self-checks, so the adapter keeps the same three members
// and adds nothing else to the page. `SKILL` stays a string member for the same reason.
;(function (global) {
  "use strict"

  var product = initReach(resolveReachDeps())

  global.AgentReach = {
    defineTools: product.defineTools,
    SKILL: product.SKILL,
    // Manual self-check from the console: AgentReach.diagnose().then(console.log).
    diagnose: function (url) { return product.diagnose(url) },
  }
})(typeof globalThis !== "undefined" ? globalThis : window)

import type * as ReachDeps from "../../../services/agent/reach/deps.ts";
declare const initReach: (deps: ReachDeps.ReachDeps) => { defineTools: unknown; SKILL: unknown; diagnose(url: string): unknown };
declare const resolveReachDeps: typeof ReachDeps.resolveReachDeps;
export type {};
