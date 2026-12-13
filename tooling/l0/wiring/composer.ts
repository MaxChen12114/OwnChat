// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/composer.ts (send-button
// shape, `@` query and insertion, candidate filtering and stepping, keyboard inset, popup placement)
// plus the typed DOM modules under services/ui/composer/ (the button, the keyboard inset, the popup
// and the voice session). This file owns the frozen global contract only.
//
// Public API (host-provided ports in parentheses):
//   __composer.create(host) → { updateSendBtnState, noteSendCommitted, wireInput,
//     setupResizeObserver, setupViewportListener, setupWindowResize, syncKbVar, updateAtMenu,
//     closeAtMenu, mentionKeydown, insertMention, wireMention, setupVoiceInput, _mentionDebug, _debugKb }
//   host: getInput / getComposer / getSendBtn / sendIconHtml / stopIconHtml / isAgentRunning /
//         onLayoutChange / isGroupChatActive / getSceneCards
//
// Three invariants the modules keep:
//   · `mentionKeydown` returns true only when the popup consumed the key — the host must still send
//     on Enter otherwise. Enter/Tab insert the highlighted card, not the first one.
//   · Resetting the send icon goes through innerHTML; `textContent = "发送"` would drop the SVG.
//   · The voice button is born in the product, not in index.html: Web Speech exists in a minority of
//     desktop browsers, so the mount is gated on the API and the 1024px breakpoint. Dictation only
//     ever writes into the textarea; it never presses send.
(function (global) {
  "use strict";
  if (global.hostApi.has("composer")) return;
  global.hostApi.provide("composer", createComposer(resolveComposerDeps(global)));
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as ComposerDeps from "../../../services/ui/composer/deps.ts";
import type * as UiComposer from "../../../services/ui/composer.ts";
declare const createComposer: (deps: ComposerDeps.ComposerDeps) => UiComposer.ComposerProduct;
declare const resolveComposerDeps: typeof ComposerDeps.resolveComposerDeps;
export type {};
