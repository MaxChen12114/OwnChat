// Browser wiring for services/conv/group-chat.ts: a pure bridge. app.js reads localStorage and the
// scene cards, then calls these decisions; no DOM or storage lives here.
(function (global) {
  "use strict";
  if (global.hostApi.service("groupChatSvc")) return;
  global.groupChatSvc = {
    LS_AUTO_RELAY: LS_AUTO_RELAY,
    LS_RANDOM_BARGE: LS_RANDOM_BARGE,
    MAX_AUTO_STREAK: MAX_AUTO_STREAK,
    autoRelayOn: autoRelayOn,
    randomBargeChance: randomBargeChance,
    normNameForMatch: normNameForMatch,
    matchCardByName: matchCardByName,
    parseMentions: parseMentions,
    isGroupChatActive: isGroupChatActive,
    groupChatInjection: groupChatInjection,
  };
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as ConvGroupChat from "../../../services/conv/group-chat.ts";
declare const LS_AUTO_RELAY: typeof ConvGroupChat.LS_AUTO_RELAY;
declare const LS_RANDOM_BARGE: typeof ConvGroupChat.LS_RANDOM_BARGE;
declare const MAX_AUTO_STREAK: typeof ConvGroupChat.MAX_AUTO_STREAK;
declare const autoRelayOn: typeof ConvGroupChat.autoRelayOn;
declare const groupChatInjection: typeof ConvGroupChat.groupChatInjection;
declare const isGroupChatActive: typeof ConvGroupChat.isGroupChatActive;
declare const matchCardByName: typeof ConvGroupChat.matchCardByName;
declare const normNameForMatch: typeof ConvGroupChat.normNameForMatch;
declare const parseMentions: typeof ConvGroupChat.parseMentions;
declare const randomBargeChance: typeof ConvGroupChat.randomBargeChance;
export type {};
