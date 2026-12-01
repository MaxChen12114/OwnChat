// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/cost-log.ts (the folding
// rules and the card fragments) plus the card render pass and the three button actions under
// services/ui/cost-log/; this file owns the start trigger and nothing else.
//
// The card is mounted on `load` rather than at parse time because the settings drawer may not have
// built its slots yet; the slot lookup claims occupancy before checking the DOM so a page that still
// ships a static #costSummary keeps the claim without mounting a second copy. The adapter is the
// only file that sees the window; the engine's dependency resolver (services/ui/cost-log/deps.ts)
// is the slice's only reader of storage, the cost facade and the dialogs.
//
// Public API (unchanged): the twelve rule/fragment names test/cost-log-engine.test.mjs drives.
(function () {
  "use strict";

  initCostLog(resolveCostLogDeps());
})();

import type * as CostLogDeps from "../../../services/ui/cost-log/deps.ts";
declare const initCostLog: (deps: CostLogDeps.CostLogDeps) => void;
declare const resolveCostLogDeps: typeof CostLogDeps.resolveCostLogDeps;
export type {};
