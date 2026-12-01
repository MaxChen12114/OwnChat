// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/sync/chat-events.ts.
//
// The engine is pure and knows nothing about globals; this file only publishes it under the frozen
// name that the realtime channel and the session tests read. Keep the object shape exact — callers
// destructure members (`MESSAGE_ID_RE`, `applyReplace`, …) instead of holding the object.
(function () {
  "use strict";

  window.hostApi.provide("chatEvents", {
    MAX_EVENT_BYTES: MAX_EVENT_BYTES,
    MAX_BATCH: MAX_BATCH,
    MESSAGE_ID_RE: MESSAGE_ID_RE,
    EVENT_ID_RE: EVENT_ID_RE,
    CONV_ID_RE: CONV_ID_RE,
    hash32: hash32,
    newMessageId: newMessageId,
    newEventId: newEventId,
    isMessageId: isMessageId,
    isValidMessage: isValidMessage,
    isValidConvId: isValidConvId,
    isValidEventType: isValidEventType,
    ensureMessageIds: ensureMessageIds,
    diffMessages: diffMessages,
    applyAppend: applyAppend,
    applyReplace: applyReplace,
    eventBytes: eventBytes,
    eventFitsLimit: eventFitsLimit,
  });
})();

import type * as SyncChatEvents from "../../../services/sync/chat-events.ts";
declare const CONV_ID_RE: RegExp;
declare const EVENT_ID_RE: RegExp;
declare const MAX_BATCH: number;
declare const MAX_EVENT_BYTES: number;
declare const MESSAGE_ID_RE: RegExp;
declare const applyAppend: typeof SyncChatEvents.applyAppend;
declare const applyReplace: typeof SyncChatEvents.applyReplace;
declare const diffMessages: typeof SyncChatEvents.diffMessages;
declare const ensureMessageIds: typeof SyncChatEvents.ensureMessageIds;
declare const eventBytes: typeof SyncChatEvents.eventBytes;
declare const eventFitsLimit: typeof SyncChatEvents.eventFitsLimit;
declare const hash32: (input: unknown) => string;
declare const isMessageId: typeof SyncChatEvents.isMessageId;
declare const isValidConvId: typeof SyncChatEvents.isValidConvId;
declare const isValidEventType: typeof SyncChatEvents.isValidEventType;
declare const isValidMessage: typeof SyncChatEvents.isValidMessage;
declare const newEventId: typeof SyncChatEvents.newEventId;
declare const newMessageId: typeof SyncChatEvents.newMessageId;
export type {};
