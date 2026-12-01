// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/quickgen.ts (the prompt
// rules) plus the typed port/state/scene/markup/action/mount modules under services/image/quickgen/;
// this file owns only the boot gate.
//
// The panel markup is duplicated into two hosts on purpose: the desktop right sidebar and the mobile
// tab render the same controls, and the binders are idempotent so a late re-injection is harmless.
// A build without image-common is not an error to crash on: the engine reports what is missing, and
// this adapter publishes nothing.
(function () {
  var deps = resolveQuickgenDeps();
  if (!deps) return;
  initQuickgen(deps);
})();

import type * as QuickgenDeps from "../../../services/image/quickgen/deps.ts";
import type * as QuickgenPanel from "../../../services/image/quickgen/panel.ts";
declare const initQuickgen: (deps: QuickgenDeps.QuickgenDeps) => QuickgenPanel.QuickgenPanel;
declare const resolveQuickgenDeps: typeof QuickgenDeps.resolveQuickgenDeps;
export type {};
