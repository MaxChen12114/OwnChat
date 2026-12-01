// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/message-list.ts (spacer
// math, the near-bottom threshold, the tool-turn collector, empty-shell detection, bubble
// hide/remove, stats lines, speaker cards) plus the typed factories under services/ui/message-list/:
// scroll.ts (spacer height, near-bottom test, RAF-throttled jump), rows.ts (the row factory and the
// synthetic-row settle), render.ts (the clear whitelist and the session restore loop) and product.ts
// (the `create(host)` assembly). deps.ts is the one file that reads the document, the layout, the
// animation frame, the two frozen contracts and the character decorator.
//
// Frozen global name: app.js calls `__messageList.create(host)` at load time with four DOM handles
// (getComposer / getSpacer / getHistory / getChat) plus the render helpers; every helper soft-
// degrades so a missing one never kills a whole session restore. The "already mounted" guard stays
// first so a double load is a no-op, exactly like the old file.
(function (global) {
  "use strict";
  if (global.hostApi.has("messageList")) return;

  global.hostApi.provide("messageList", initMessageList());
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as MessageListProduct from "../../../services/ui/message-list/product.ts";
declare const initMessageList: () => MessageListProduct.MessageListProduct;
export type {};
