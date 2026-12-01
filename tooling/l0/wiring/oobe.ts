// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/platform/oobe.ts (the first-run
// decisions and the assembly) plus the typed dialog under services/platform/oobe/ — the overlay and
// its pages in dialog.ts, the wizard record and the state reads in state.ts, the stylesheet in
// styles.ts, and the one dependency resolver in deps.ts.
//
// This file owns the frozen `oobeSvc` global and the two subscriptions (tray entry, first-run
// timer). A web build (no storageSvc/hostSvc) and every non-shell page return before the global is
// published — the wizard is the local host's setup, not a web login.
(function (g) {
  "use strict";
  if (g.hostApi.service("oobeSvc")) return;
  var product = initOobe(resolveOobeDeps());
  if (!product) return;
  g.oobeSvc = product.api;
  product.start();
})(window);

import type * as OobeDeps from "../../../services/platform/oobe/deps.ts";
import type * as PlatformOobe from "../../../services/platform/oobe.ts";
declare const initOobe: (deps: OobeDeps.OobeDeps) => PlatformOobe.OobeHost | null;
declare const resolveOobeDeps: typeof OobeDeps.resolveOobeDeps;
export type {};
