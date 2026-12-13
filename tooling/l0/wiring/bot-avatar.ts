// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/bot-avatar.ts (assembly)
// plus services/ui/bot-avatar/{deps,markup,rules,product}.ts.
//
// Why a service: the row factory, the typing row and the image bubbles each create a `.avatar.bot`.
// A single published instance means one rAF ticker and one writer for the blob no matter which
// module created the row. The engine boots immediately: the chat container exists by the time the
// boot line runs, and refresh() also re-scans on every mutation.
//
// Public API: paint(avatar) / refresh(root?) / stop() / _debug().
(function (g) {
  "use strict";
  if (g.hostApi.hasService("botAvatar")) return;
  g.hostApi.provideService("botAvatar", initBotAvatar());
})(typeof window !== "undefined" ? window : this);

import type * as UiBotAvatar from "../../../services/ui/bot-avatar.ts";
declare const initBotAvatar: () => UiBotAvatar.BotAvatarApi;
export type {};
