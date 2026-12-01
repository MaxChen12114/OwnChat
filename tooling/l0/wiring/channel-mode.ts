// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/channel-mode.ts (the pill
// plans and the next-mode rules) plus the channel reader and the pill controller under
// services/ui/channel-mode/; this file owns the frozen name and nothing else.
//
// Why the provide stays here: `channelMode` is the contract app.js reads through
// `hostApi.get("channelMode").create(host)` at init, and the pill paints from that object. The
// adapter is the only file that sees the window, so it publishes; the engine's dependency resolver
// (services/ui/channel-mode/deps.ts) is the slice's only reader of providersSvc, authSvc, the
// storage write and the providers-changed subscription.
//
// Must load before app.js: that module calls `create(host)` at init and paints the pill from it.
//
// Public API (unchanged): create(host) → activeChannelInfo()/paintModeToggle()/applyMode()/
// toggleMode()/followActiveChannel()/bind().
(function () {
  "use strict";
  if (window.hostApi.has("channelMode")) return;

  window.hostApi.provide("channelMode", {
    create(host) {
      return initChannelMode(host, resolveChannelModeDeps());
    },
  });
})();

import type * as UiChannelMode from "../../../services/ui/channel-mode.ts";
import type * as ChannelModeDeps from "../../../services/ui/channel-mode/deps.ts";
import type * as AppDeps from "../../../services/chat/app/deps.ts";
declare const initChannelMode: (host: UiChannelMode.ChannelModeHost | null | undefined, deps: ChannelModeDeps.ChannelModeDeps) => AppDeps.ChannelModeSvc;
declare const resolveChannelModeDeps: typeof ChannelModeDeps.resolveChannelModeDeps;
export type {};
