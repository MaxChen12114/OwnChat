// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/chat-text.ts (the three
// marker generations, the display strip, the settings arithmetic, the prompt expansion and the
// timeout table) plus the typed factories under services/image/chat-text/: settings.ts (the switch,
// cooldown, cap, counters, base-image map and the provider call), bubble.ts (the four photo-bubble
// variants), send.ts (the gate and the resolve/expand/send chain) and card.ts (the settings card).
// deps.ts is the one file that reads the five storage keys, the sibling services and the card shell.
//
// The red line from the original stands: this never touches the image side's own files, and it
// never edits the core persona prompt — the capability text is appended as a separate segment.
(function () {
  "use strict";

  window.chatImageTextSvc = initChatImageText();
})();

import type * as ChatTextProduct from "../../../services/image/chat-text/product.ts";
declare const initChatImageText: () => ChatTextProduct.ChatImageTextApi;
export type {};
