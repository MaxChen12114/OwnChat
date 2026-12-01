// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/agent/autopilot.ts
// (mode gate, director prompt, exclusivity snapshot, caps and pacing). The storage reads, the send
// loop, the TTS gate, the choice chips and the two page globals live in the typed factories under
// services/agent/autopilot/ (deps / state / settings / loop / product); deps.ts is the one platform
// reader.
//
// Invariants: exactly one driver (fishbowl / agent loop / autopilot) may send at a time;
// a streaming bubble is our own output and must not yield the wheel; half-auto resumes
// through the choice panel, which must not auto-send the picked value.
(function () {
  "use strict";

  const product = initAutopilot();

  // Settings-card bridge (non-frozen): the six keys and every default/clamp stay in the engine,
  // so the card cannot disagree with the loop about what "unset" means.
  window.autopilotCfg = product.cfg;
  window.autopilotSvc = product.facade;
})();

import type * as AutopilotProduct from "../../../services/agent/autopilot/product.ts";
declare const initAutopilot: () => AutopilotProduct.AutopilotProduct;
export type {};
