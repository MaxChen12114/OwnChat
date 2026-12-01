// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/theme.ts (the style/scheme
// rules) plus the mixer / style / settings factories under services/ui/theme/; this file owns the
// two frozen exits and nothing else.
//
// Why the provides stay here: `themeSvc` is the product's public API (the ambient card, oobe, the
// composer and think-control read it), and `__ambient` is the frozen contract the agent's ambient
// tools and the shell read. The adapter is the only file that sees the window globals, so it
// publishes both; the engine's dependency resolver (services/ui/theme/deps.ts) is the slice's only
// reader of the platform audio constructors.
//
// Public API (unchanged): themeSvc.get()/set()/is()/styles()/subscribe()/panic()/audio/applyBg()/
// applyFromLS()/wireAmbientCard(); __ambient.get()/set()/tag()/stopAll()/setEnabled()/setVolume()/
// unlock()/tracks/findTrack/trackLabel.
(function () {
  "use strict";

  var product = initTheme(resolveThemeDeps());

  window.themeSvc = product.themeSvc;
  window.hostApi.provide("ambient", product.ambient);
})();

import type * as ThemeDeps from "../../../services/ui/theme/deps.ts";
declare const initTheme: (deps: ThemeDeps.ThemeDeps) => { themeSvc: NonNullable<Window["themeSvc"]>; ambient: unknown };
declare const resolveThemeDeps: typeof ThemeDeps.resolveThemeDeps;
export type {};
