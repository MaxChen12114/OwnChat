// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/mobile-shell.ts (the
// scroll/menu decisions) plus the scroll listener, the comment anchors and the matchMedia listener
// under services/ui/mobile-shell/; this file owns the frozen name and nothing else.
//
// Why the provide stays here: `mobileShell` is the contract app.js reads through
// `hostApi.get("mobileShell").create({ getHistory })`, and `navHideReset` is what history restore /
// character switch / session switch call after a programmatic jump. The adapter is the only file
// that sees the window, so it publishes; the engine's dependency resolver
// (services/ui/mobile-shell/deps.ts) is the slice's only reader of the document, rAF and matchMedia.
//
// Public API (unchanged): create({ getHistory }) → setupScrollHide()/setupTopbarOverflow().
(function (global) {
  "use strict";

  if (window.hostApi.has("mobileShell")) return;

  window.hostApi.provide("mobileShell", {
    create(host) {
      return initMobileShell(host, resolveMobileShellDeps());
    },
  });
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as MobileShellDeps from "../../../services/ui/mobile-shell/deps.ts";
import type * as AppDeps from "../../../services/chat/app/deps.ts";
declare const initMobileShell: (host: { getHistory?(): unknown } | null | undefined, deps: MobileShellDeps.MobileShellDeps) => AppDeps.MobileShellSvc;
declare const resolveMobileShellDeps: typeof MobileShellDeps.resolveMobileShellDeps;
export type {};
