/**
 * The checkpoint product assembly: build the flow (`createCheckpointUi` in the host) with the toast
 * and list presenters, wire the row decorator, and hand the page the same five-member object the old
 * wiring published as `window.roleplayCheckpointUi`.
 *
 * Returns null when the `__checkpoints` store is absent, which is the old adapter's early return —
 * the page then keeps running without checkpoint affordances instead of half-mounting them.
 * @module services/ui/roleplay-checkpoint-ui/product
 */
import { createCheckpointUi } from "../roleplay-checkpoint-ui";
import type { CheckpointUiApi } from "../roleplay-checkpoint-ui";
import { presentCheckpointList, showCheckpointToast } from "./dialog";
import { createCheckpointRows } from "./rows";
import type { CheckpointUiDeps } from "./deps";

/** The public object; mirrors the old `window.roleplayCheckpointUi` methods plus the row pass. */
export interface CheckpointProduct extends CheckpointUiApi {
  decorateAll(): void;
}

/**
 * Build the product, or null when the checkpoint store is missing.
 * @param deps - platform handles resolved by the adapter.
 */
export function createRoleplayCheckpointUi(deps: CheckpointUiDeps): CheckpointProduct | null {
  const cp = deps.checkpoints();
  if (!cp) return null;

  const ui = createCheckpointUi({
    cp: cp,
    conversationId: function () { return deps.conversationId(); },
    now: function () { return deps.now(); },
    timeText: function () { return deps.timeText(); },
    toast: function (msg: string, ms?: number) { showCheckpointToast(deps, msg, ms); },
    presentList: function (rows, actions) { presentCheckpointList(deps, rows, actions); },
  });

  const rows = createCheckpointRows(deps, ui);
  if (deps.doc.readyState === "loading") deps.doc.addEventListener("DOMContentLoaded", rows.start);
  else rows.start();

  return {
    decorateAll: rows.decorateAll,
    saveHere: ui.saveHere,
    restoreTo: ui.restoreTo,
    openList: ui.openList,
    refusal: ui.refusal,
  };
}
