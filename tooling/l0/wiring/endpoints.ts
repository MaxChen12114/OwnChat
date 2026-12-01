// Browser wiring, appended by tooling/l0/emit.mjs. Engine: services/platform/endpoints.ts (the one
// table of local service defaults and their localStorage override keys). This adapter only publishes
// the table through the service registry; the table itself reads no platform global.
//
// Load order: after /shared/core/host-api.compat.js (the registry must exist) and before every
// consumer (settings dev-tools, source/job/council tools, local-exec, PC tools, panel, channels).
(function (g) {
  "use strict";
  if (g.hostApi.hasService("endpointsSvc")) return;
  g.hostApi.provideService("endpointsSvc", createEndpoints());
})(window);

import type * as PlatformEndpoints from "../../../services/platform/endpoints.ts";
declare const createEndpoints: typeof PlatformEndpoints.createEndpoints;
export type {};
