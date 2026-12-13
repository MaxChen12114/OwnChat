// tooling/l0/wiring/plugin-tools.ts — publish the DSH plugin tool bridge as a page global.
//
// Like every wiring in this directory: the body is a thin publisher, the real logic lives in
// services/. The agent turn reads `window.pluginTools` instead of importing a path, which is the
// convention that keeps wiring-to-wiring load order out of the module graph.
//
// Why this is its own artifact rather than a fragment of services/chat/app.ts: the bridge is ~480
// lines of transport and shape adaptation, and app.js sits a few lines under its own line ratchet
// (test/app-ratchet.test.mjs). Folding it in would have forced raising that ceiling for code that is
// not chat-domain glue — exactly what the ratchet exists to prevent. A separate artifact also means
// a plugin-tool fix ships without re-emitting the chat slice.
//
// `install(registry)` is the only member the chat root uses; the facade binds it so the turn is one
// line. It handles every failure itself and never throws.
(function (g) {
  "use strict";
  if (g.pluginTools) return;
  const facade = createPluginToolsFacade();
  Reflect.set(g, "pluginTools", {
    v: facade.v,
    install: facade.install,
    // Exported too: a future status panel and the e2e may want the raw bridge without a rebuild.
    narrowRegistry: facade.narrowRegistry,
    createPluginToolBridge: facade.createPluginToolBridge,
    createFetchTransport: facade.createFetchTransport,
  });
})(window);

import type * as Bridge from "../../../services/plugin/plugin-tools.ts";
declare const createPluginToolsFacade: typeof Bridge.createPluginToolsFacade;
export type {};
