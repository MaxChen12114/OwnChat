// Browser wiring (injected by tooling/l0/emit.mjs): keeps both carriers — the CommonJS export that
// node:test loads directly, and the frozen window name the browser uses.
(function () {
  var G = (typeof window !== "undefined" ? window : globalThis);
  var api = { build: build, dayKey: dayKey };
  if (typeof module === "object" && module.exports) module.exports = api;
  G.__usageStats = api;
})();

import type * as UsageStats from "../../../services/usage/stats.ts";
declare const build: typeof UsageStats.build;
declare const dayKey: typeof UsageStats.dayKey;
export type {};
