// Browser wiring for services/ui/settings-personalize.ts: localStorage, TextEncoder and the
// non-`__` global. The byte budget, trim rule and storage shape live in the emitted TS product.
(function () {
  window.settingsPersonalize = createPersonalize({
    getItem: function (key) {
      try { return window.localStorage.getItem(key); } catch (e) { return null; }
    },
    setItem: function (key, value) {
      try { window.localStorage.setItem(key, value); } catch (e) { swallow("wiring.settings-personalize", e); }
    },
    removeItem: function (key) {
      try { window.localStorage.removeItem(key); } catch (e) { swallow("wiring.settings-personalize", e); }
    },
    encode: function (text) {
      return new TextEncoder().encode(text);
    },
  });
})();

import type * as UiSettingsPersonalize from "../../../services/ui/settings-personalize.ts";
declare const createPersonalize: typeof UiSettingsPersonalize.createPersonalize;
export type {};
