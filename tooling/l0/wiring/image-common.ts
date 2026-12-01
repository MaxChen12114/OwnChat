// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/common.ts (the request
// rules) plus the credential/transport/generator/base-image modules under services/image/common/;
// this file owns the frozen global name.
//
// Load order matters: this must run before image-chat / image-quickgen / image-embed, because all
// three read it once at load time and give up if it is missing. The dependency object is built here
// (services/image/common/deps.ts is the only window reader) and the engine assembles the product.
(function () {
  if (window.hostApi.service("imageCommonSvc")) return;
  window.imageCommonSvc = initImageCommon(resolveCommonDeps());
})();

import type * as CommonDeps from "../../../services/image/common/deps.ts";
declare const initImageCommon: (deps: unknown) => Window['imageCommonSvc'];
declare const resolveCommonDeps: typeof CommonDeps.resolveCommonDeps;
export type {};
