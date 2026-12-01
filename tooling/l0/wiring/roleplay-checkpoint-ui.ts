// Browser wiring for services/ui/roleplay-checkpoint-ui.ts. The flow (save -> put, pre-restore ->
// get -> apply) and every outcome string live in the host service; the message-row entry, the list
// dialog and the toast surface live in the typed factories under services/ui/roleplay-checkpoint-ui/
// (deps.ts is the only window reader). This file only publishes the frozen global.
// Global name: window.roleplayCheckpointUi — deliberately not on the frozen window.__* surface.
(function () {
  "use strict";
  if (typeof window === "undefined") return;
  var product = createRoleplayCheckpointUi(resolveCheckpointUiDeps(window));
  if (!product) return;
  window.roleplayCheckpointUi = product;
})();

import type * as RoleplayCheckpointUiProduct from "../../../services/ui/roleplay-checkpoint-ui/product.ts";
import type * as RoleplayCheckpointUiDeps from "../../../services/ui/roleplay-checkpoint-ui/deps.ts";
declare const createRoleplayCheckpointUi: typeof RoleplayCheckpointUiProduct.createRoleplayCheckpointUi;
declare const resolveCheckpointUiDeps: (platform: Window) => RoleplayCheckpointUiDeps.CheckpointUiDeps;
export type {};
