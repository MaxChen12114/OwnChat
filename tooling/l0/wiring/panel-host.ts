// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/panel/panel-host.ts (the
// mode/view rules and the assembly) plus the typed DOM factories under services/panel/host/; this
// file owns the frozen `panelSvc` global and the kernel registration.
//
// Why the global stays here: `window.panelSvc` is the product's contact surface (launchers, the
// desktop shell, the right-sidebar tabs module), and it is the panel's own double-mount guard. The
// engine returns the object; publishing it — and deleting it on dispose when it is still ours — is
// the adapter's half of the seam. `PANEL_VIEWS` stays a read-only bridge for the equivalence lock.
(function (global) {
  "use strict";

  // Read-only bridge for the equivalence lock (and for debugging): the fixed view table is the
  // single source, so the test reads the emitted artifact instead of re-declaring the list.
  try { global.PANEL_VIEWS = PANEL_VIEWS; } catch (e) { swallow("wiring.panel-host", e); }

  var engine = initPanelHost(resolvePanelHostDeps());

  function apply() {
    var session = engine.mount();
    if (!session) return function () {};
    global.panelSvc = session.api;
    return function () {
      session.dispose();
      if (global.hostApi.service("panelSvc") === session.api) {
        try { delete global.panelSvc; } catch (e) { global.panelSvc = undefined; }
      }
    };
  }

  var mod = { name: "panel-host", inject: ["db", "transport"], apply: apply };
  var HOST = (global.hostApi.service("runtimeCore") && global.hostApi.service("runtimeCore").host) || null;
  if (HOST) {
    HOST.define("panel-host", mod);
    HOST.start("panel-host");
    return;
  }
  apply();
})(window);

import type * as PanelPanelHost from "../../../services/panel/panel-host.ts";
import type * as HostDeps from "../../../services/panel/host/deps.ts";
declare const PANEL_VIEWS: typeof PanelPanelHost.PANEL_VIEWS;
declare const initPanelHost: (deps: HostDeps.PanelHostDeps) => PanelPanelHost.PanelEngine;
declare const resolvePanelHostDeps: typeof HostDeps.resolvePanelHostDeps;
export type {};
