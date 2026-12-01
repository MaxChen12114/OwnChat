// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/pacing.ts (the settings
// parsing, the debounce timing, who answers in a group) plus the typing-row and queue factories
// under services/ui/pacing/; this file owns one frozen name and nothing else.
//
// Why the provide stays here: `pacing` is the contract app.js reads through
// `hostApi.get("pacing").create(host)`, and the host object it passes is the engine's whole surface.
// The adapter is the only file that sees the window, so it publishes; the engine's dependency
// resolver (services/ui/pacing/deps.ts) is the slice's only reader of storage and the scene cast.
//
// Public API (unchanged): create(host) → pacingEnabled()/pacingBaseDelay()/groupOnlineMode()/
// showTyping()/hideTyping()/dedupeCards()/pickRandomOnlineCard()/queueSend()/fireReply()/
// clearPendingTimers().
(function () {
  "use strict";
  if (window.hostApi.has("pacing")) return;

  window.hostApi.provide("pacing", {
    create(host) {
      return initPacing(host, resolvePacingDeps());
    },
  });
})();

import type * as UiPacing from "../../../services/ui/pacing.ts";
import type * as PacingDeps from "../../../services/ui/pacing/deps.ts";
import type * as AppDeps from "../../../services/chat/app/deps.ts";
declare const initPacing: (host: UiPacing.PacingHost | null | undefined, deps: PacingDeps.PacingDeps) => AppDeps.PacingSvc;
declare const resolvePacingDeps: typeof PacingDeps.resolvePacingDeps;
export type {};
