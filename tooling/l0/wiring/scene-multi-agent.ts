/**
 * tooling/l0/wiring/scene-multi-agent.js — the scene product's browser adapter.
 *
 * Engine and page: services/scene/multi-agent.ts (membership / mode / name matching) plus the
 * typed factories beside it. deps.ts is the only reader of `window.characterSvc`,
 * `window.fishbowlSvc`, `window.escapeSvc`, the slot registry and localStorage; panel.ts owns the
 * topbar toggle, the group-chat console and the peer roster. This file only resolves the ports,
 * publishes the frozen `multiSvc` instance and starts the panel.
 *
 * Guard stays first: a second copy of the artifact must be a no-op, exactly like the old IIFE.
 */
(function () {
  if (window.hostApi.service("multiSvc")) return;
  var product = initScene();
  window.multiSvc = product.api;
  product.start();
})();

import type * as MultiAgentProduct from "../../../services/scene/multi-agent/product.ts";
declare const initScene: () => MultiAgentProduct.SceneProduct;
export type {};
