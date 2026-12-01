// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// Both halves are TS now: services/panel/panel-frame.ts holds the mode/sandbox/envelope rules and the
// bootstrap text, services/panel/frame/*.ts holds the iframe host (mount, load/timeout heuristic,
// bootstrap injection, message relay) and frame/deps.ts is the one platform reader.
//
// `window.__stage` / `__stageCall` stay page globals on purpose: they are the cross-document IPC an
// iframe page and the parent share (PANEL_BOOTSTRAP), not main-document contracts. Do not route them
// through hostApi — the registry only exists in the parent document.
(function (global) {
  "use strict";

  if (global.hostApi.service("panelSvcFrame") && global.hostApi.service("panelSvcFrame").v === 1) return;

  global.panelSvcFrame = initPanelFrame().facade;
})(window);

import type * as FrameProduct from "../../../services/panel/frame/product.ts";
declare const initPanelFrame: () => FrameProduct.FrameProduct;
export type {};
