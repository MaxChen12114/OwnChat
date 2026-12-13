// Browser wiring for core/capability.ts: the capability-id universe the trust gate checks against.
//
// The tables themselves are generated from the TS source; this file only publishes them, so a
// second hand-written copy of the ids can never drift from the one the gate reads at build time.
(function (g) {
  "use strict";
  if (g.capabilityCore) return;
  g.capabilityCore = {
    v: 1,
    CAPABILITY_IDS: CAPABILITY_IDS,
    CAPABILITY_SPECS: CAPABILITY_SPECS,
  };
})(window);

import type * as Capability from "../../../core/capability.ts";
declare const CAPABILITY_IDS: typeof Capability.CAPABILITY_IDS;
declare const CAPABILITY_SPECS: typeof Capability.CAPABILITY_SPECS;
export type {};
