// Browser wiring for services/ui/settings-background.ts: localStorage, the theme re-apply hook and
// the non-`__` global. Slider parsing, labels and key-deletion rules live in the emitted TS product.
(function () {
  window.settingsBackground = createBackground({
    getItem: function (key) {
      try { return window.localStorage.getItem(key); } catch (e) { return null; }
    },
    setItem: function (key, value) {
      try { window.localStorage.setItem(key, value); } catch (e) { swallow("wiring.settings-background", e); }
    },
    removeItem: function (key) {
      try { window.localStorage.removeItem(key); } catch (e) { swallow("wiring.settings-background", e); }
    },
    applyBg: function () {
      try { if (window.hostApi.service("themeSvc") && typeof window.hostApi.service("themeSvc").applyBg === "function") window.hostApi.service("themeSvc").applyBg(); } catch (e) { swallow("wiring.settings-background", e); }
    },
  });
})();

import type * as UiSettingsBackground from "../../../services/ui/settings-background.ts";
declare const createBackground: typeof UiSettingsBackground.createBackground;
export type {};
