// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/settings.ts (the page rules
// and the assembly) plus the typed card modules under services/ui/settings/; this file owns the
// frozen global names and the boot wiring.
//
// Why these globals stay here: __openSettingsCat is read by modules that load before the panel is
// ever opened, and the two refresh hooks are the panel's own outward contract after login/logout.
// They are the product's contact surface, so the adapter — the only file that sees the window
// globals — publishes them. byoProviderSvc moved to services/model-router/byo-provider.ts: the chat
// send path reads it before settings is opened, and keeping it here would pin this whole product
// into the critical boot layer. Everything else (nav, panel toggle, cards, sync/auth UI) is inside
// the emitted product and reads services through the resolved dependency object.
(function () {
  "use strict";
  var deps = resolveSettingsDeps();
  var product = initSettings(deps);

  // The three frozen names, published through the registry (the legacy globals still get written).
  window.hostApi.provide("openSettingsCat", product.openCat);
  window.hostApi.provide("settingsRefreshAuth", product.refreshAuth);
  window.hostApi.provide("settingsRefreshSync", product.refreshSync);

  // Cloud restore / another tab re-reads the stored values into the synced controls.
  window.addEventListener("cfw:external-settings", function () {
    product.syncControlsFromLS();
  });
})();

import type * as SettingsDeps from "../../../services/ui/settings/deps.ts";
import type * as UiSettings from "../../../services/ui/settings.ts";
declare const initSettings: (deps: SettingsDeps.SettingsDeps) => UiSettings.SettingsProduct;
declare const resolveSettingsDeps: typeof SettingsDeps.resolveSettingsDeps;
export type {};
