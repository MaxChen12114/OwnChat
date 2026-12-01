// Browser wiring (injected by tooling/l0/emit.mjs): shell access, text sinks and the environment version
// mirror; no frozen contract of its own — the version goes to dataset.appVersion for env-context.
(function () {
  var api = createVersionPainter({
    getTauri: function () {
      try {
        return window.hostApi.service("tauriSvc") ? window.hostApi.service("tauriSvc").raw() : null;
      } catch (e) {
        return null;
      }
    },
    invoke: function (cmd) {
      try {
        var invoke = window.hostApi.service("tauriSvc") ? window.hostApi.service("tauriSvc").invokeOrNull() : null;
        if (invoke) return Promise.resolve(invoke(cmd));
      } catch (e) { swallow("wiring.version-painter", e); }
      return Promise.resolve("");
    },
    setText: function (id, text) {
      try {
        var el = document.getElementById(id);
        if (el) el.textContent = text;
      } catch (e) { swallow("wiring.version-painter", e); }
    },
    setEnvVersion: function (v) {
      try {
        // env-context reads dataset.appVersion; no window global anymore (G1).
        document.documentElement.dataset.appVersion = v;
      } catch (e) { swallow("wiring.version-painter", e); }
    },
  });
  api.run();
})();

import type * as UiVersionPainter from "../../../services/ui/version-painter.ts";
declare const createVersionPainter: typeof UiVersionPainter.createVersionPainter;
export type {};
