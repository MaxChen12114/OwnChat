// Browser wiring, appended by tooling/l0/emit.mjs. Engine: services/platform/db-node.ts.
//
// Registers the sidecar adapter. It is never boot-selected: a page cannot know whether a sidecar
// exists without probing, and a failed probe must not read as "this deployment has no storage".
// The host picker (or a test) calls dbSvc.use("node", { base, token }) explicitly.
(function (g) {
  "use strict";
  if (!g.hostApi.service("dbSvc") || typeof g.hostApi.service("dbSvc").register !== "function") {
    throw new Error("db-node: window.dbSvc is missing (load /services/platform/db.js first)");
  }
  g.hostApi.service("dbSvc").register("node", function (opts) { return createNodePort(opts); });
})(window);

import type * as PlatformDbNode from "../../../services/platform/db-node.ts";
declare const createNodePort: typeof PlatformDbNode.createNodePort;
export type {};
