// Browser wiring (injected by tooling/l0/emit.mjs): storage, classes and the three rebind events;
// no frozen contract, the old inline script was an anonymous IIFE with no window surface.
(function () {
  var api = createAndroidMark({
    shellParam: function () {
      try {
        var sp = new URLSearchParams(location.search || "");
        return sp.get("shell");
      } catch (e) {
        return null;
      }
    },
    lsGet: function (key) {
      try {
        return localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    lsSet: function (key, value) {
      try {
        localStorage.setItem(key, value);
      } catch (e) { swallow("wiring.android-mark", e); }
    },
    rootAdd: function (cls) {
      try {
        document.documentElement.classList.add(cls);
      } catch (e) { swallow("wiring.android-mark", e); }
    },
    onRebind: function (cb) {
      try {
        window.addEventListener("pageshow", cb);
        window.addEventListener("focus", cb);
        document.addEventListener("visibilitychange", cb);
      } catch (e) { swallow("wiring.android-mark", e); }
    },
  });
  api.auto();
})();

import type * as UiAndroidMark from "../../../services/ui/android-mark.ts";
declare const createAndroidMark: typeof UiAndroidMark.createAndroidMark;
export type {};
