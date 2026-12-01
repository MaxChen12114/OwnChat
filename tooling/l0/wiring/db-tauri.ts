// Browser wiring, appended by tooling/l0/emit.mjs. Engine: services/platform/db-tauri.ts.
//
// The invocation is resolved per call, not captured: the shell may inject `__TAURI__` after this
// script runs, and `tauriSvc.invoke` already rejects with a readable error when the shell is absent.
// Callers may also hand in their own `opts.invoke` (tests, a future native bridge) and that wins.
(function (g) {
  "use strict";
  if (!g.hostApi.service("dbSvc") || typeof g.hostApi.service("dbSvc").register !== "function") {
    throw new Error("db-tauri: window.dbSvc is missing (load /services/platform/db.js first)");
  }
  g.hostApi.service("dbSvc").register("tauri", function (opts) {
    var rec = opts && typeof opts === "object" ? opts : {};
    var chosen = "invoke" in rec && typeof rec.invoke === "function" ? rec.invoke : null;
    var invoke = chosen || function (cmd, args) {
      var t = g.hostApi.service("tauriSvc");
      if (!t || typeof t.invoke !== "function") {
        return Promise.reject(new Error("db-tauri: window.tauriSvc.invoke is unavailable"));
      }
      return t.invoke(cmd, args);
    };
    return createTauriPort({ invoke: invoke });
  });
})(window);

import type * as PlatformDbTauri from "../../../services/platform/db-tauri.ts";
declare const createTauriPort: typeof PlatformDbTauri.createTauriPort;
export type {};
