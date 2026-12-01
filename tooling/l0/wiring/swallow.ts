// Browser wiring for services/ui/swallow.ts: publishes the diagnostics probe under the name the dev
// panel and the console use. `swallow` / `swallowStats` / `swallowReset` are also bridged to
// globalThis by tooling/l0/emit.mjs, which is what the migrated catch sites call; the explicit
// `window.swallowStats` assignment keeps the documented probe working even if the bridge list is
// ever narrowed. Load order (tooling/l0/scripts.json): this product sits before every business
// module — the oldest consumer is the dev console, whose fetch patch catches parse failures before
// app.js exists.
(function () {
  window.swallowStats = swallowStats;
})();

import type * as UiSwallow from "../../../services/ui/swallow.ts";
declare const swallowStats: typeof UiSwallow.swallowStats;
export type {};
