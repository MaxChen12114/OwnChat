// Browser wiring for services/ui/settings-autoname.ts: localStorage side plus the non-`__` global.
(function () {
  window.settingsAutoname = createAutoname({
    getItem: function (key) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    setItem: function (key, value) {
      try {
        window.localStorage.setItem(key, value);
      } catch (e) { swallow("wiring.settings-autoname", e); }
    },
  });
})();

import type * as UiSettingsAutoname from "../../../services/ui/settings-autoname.ts";
declare const createAutoname: typeof UiSettingsAutoname.createAutoname;
export type {};
