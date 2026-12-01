// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the modelThink contract.
// Written against `globalThis`, verbatim as the old file was: the think-control vm test runs with
// the window object as the global context, where `window` need not exist. In a browser
// `globalThis === window`, so behaviour is identical.
(function (g) {
  if (g.hostApi.has("modelThink")) return;
  g.hostApi.provide("modelThink", {
    version: 1,
    levels: LEVELS,
    values: LEVELS.map(function (l) { return l.v; }),
    rules: RULES,
    label: label,
    levelsFor: levelsFor,
  });
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as ModelRouterModelThink from "../../../services/model-router/model-think.ts";
declare const LEVELS: typeof ModelRouterModelThink.LEVELS;
declare const RULES: typeof ModelRouterModelThink.RULES;
declare const label: typeof ModelRouterModelThink.label;
declare const levelsFor: typeof ModelRouterModelThink.levelsFor;
export type {};
