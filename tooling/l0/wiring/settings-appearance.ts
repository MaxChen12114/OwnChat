// Browser wiring for services/ui/settings-appearance.ts: a pure bridge, no DOM and no storage of
// its own. The settings cards read localStorage and call these decisions, so the polarities cannot
// drift between the card and the runtime reader.
(function (global) {
  "use strict";
  if (global.hostApi.service("settingsAppearance")) return;
  global.settingsAppearance = {
    APP_FX_KEY: APP_FX_KEY,
    MEM_IDLE_KEY: MEM_IDLE_KEY,
    UI_LANG_KEY: UI_LANG_KEY,
    appFxOn: appFxOn,
    memIdleOn: memIdleOn,
    langIsEn: langIsEn,
    flagValue: flagValue,
    langValue: langValue,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as UiSettingsAppearance from "../../../services/ui/settings-appearance.ts";
declare const APP_FX_KEY: typeof UiSettingsAppearance.APP_FX_KEY;
declare const MEM_IDLE_KEY: typeof UiSettingsAppearance.MEM_IDLE_KEY;
declare const UI_LANG_KEY: typeof UiSettingsAppearance.UI_LANG_KEY;
declare const appFxOn: typeof UiSettingsAppearance.appFxOn;
declare const flagValue: typeof UiSettingsAppearance.flagValue;
declare const langIsEn: typeof UiSettingsAppearance.langIsEn;
declare const langValue: typeof UiSettingsAppearance.langValue;
declare const memIdleOn: typeof UiSettingsAppearance.memIdleOn;
export type {};
