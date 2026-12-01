// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/think-control.ts; the
// toggle button, the popup menu and every platform read live in the typed factory pair under
// services/ui/think-control/ (deps.ts is the only window reader). This file owns the frozen
// `thinkControl` contract only: `create(host)` plus the 13 plan/format names bridged by the host.
//
// `create()` must work even when `#thinkToggle` is absent (sandboxed hosts and tests build the
// instance without one), and the level table is read at create time, not at load, because the
// emitted `__modelThink` global may be published later.
(function (global) {
  "use strict";
  if (global.hostApi.has("thinkControl")) return;
  global.hostApi.provide("thinkControl", {
    create(host) {
      return createThinkToggle(resolveThinkControlDeps(global), host);
    },
  });
})(window);

import type * as ThinkControlToggle from "../../../services/ui/think-control/toggle.ts";
import type * as ThinkControlDeps from "../../../services/ui/think-control/deps.ts";
declare const createThinkToggle: typeof ThinkControlToggle.createThinkToggle;
declare const resolveThinkControlDeps: (platform: Window) => ThinkControlDeps.ThinkControlDeps;
export type {};
