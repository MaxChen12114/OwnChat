// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/auth/unlock.ts; the modal, the
// version-tag trigger, the html class, the fetch patch and the reload live in the typed factories
// under services/auth/unlock/ (deps.ts is the only window reader). This file only starts the gate.
//
// Default state is locked: everything marked [data-nsfw] stays hidden until the passphrase is proven.
// Unlocking sets `html.unlocked` and adds an unlock token to every /api/chat body; the real guard is
// in the worker, this is the visible half of it.
//
// Loaded after dev.js so its fetch patch sits outermost: the token has to be on the body before dev.js
// records the payload.
(function () {
  "use strict";
  startUnlockGate(resolveUnlockDeps(window));
})();

import type * as UnlockDeps from "../../../services/auth/unlock/deps.ts";
declare const resolveUnlockDeps: (platform: Window) => UnlockDeps.UnlockDeps;
declare const startUnlockGate: (deps: UnlockDeps.UnlockDeps) => void;
export type {};
