// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/topbar-cost.ts (the mode
// gate, both amount spellings, the card markup and the placement arithmetic) plus the button paint
// and the popover under services/ui/topbar-cost/; this file owns the frozen name and nothing else.
//
// Why the provide stays here: `topbarCost.refresh` is what app.js calls on its own timer, and the
// `__v: 1` marker is part of the published shape. The adapter is the only file that sees the
// window, so it publishes; the engine's dependency resolver (services/ui/topbar-cost/deps.ts) is
// the slice's only reader of storage, the cost facade and the viewport.
//
// `refresh` is also called from app.js on a timer, so it must survive a page that never received the
// cost facade: it returns silently instead of throwing into the caller's tick.
//
// Public API (unchanged): { __v: 1, refresh() }.
(function () {
  "use strict";
  if (window.hostApi.has("topbarCost")) return;

  var product = initTopbarCost(resolveTopbarCostDeps());

  window.hostApi.provide("topbarCost", { __v: 1, refresh: product.refresh });
})();

import type * as TopbarCostDeps from "../../../services/ui/topbar-cost/deps.ts";
declare const initTopbarCost: (deps: TopbarCostDeps.TopbarCostDeps) => { refresh: unknown };
declare const resolveTopbarCostDeps: typeof TopbarCostDeps.resolveTopbarCostDeps;
export type {};
