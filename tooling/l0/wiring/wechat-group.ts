// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/wechat-group.ts (the
// membership diff, the name rules, the active predicate and every HTML fragment) plus the typed
// factories under services/ui/wechat-group/: styles.ts (the builder + header stylesheet), group.ts
// (name, cards, membership diff, the enter sequence), builder.ts (the modal) and header.ts (the
// sticky header). deps.ts is the one file that reads the character registry, the multi-agent scene,
// the fishbowl, the reply-style setter, the storage key and the document.
//
// Invariants: all user-supplied names go through the injected esc port; the builder needs at least
// two members; a running fishbowl is stopped before the group takes over. G1 (2026-11-26): no frozen
// facade — the console button is bound inside the product, and every other entry point is internal.
(function () {
"use strict";

initWechatGroup();
})();


declare const initWechatGroup: () => void;
export type {};
