// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the checkpoint store to the "checkpoints" contract ──
// Generic checkpoint storage in its own IndexedDB (`cfw_checkpoints_v1`: checkpoints + blobs), the
// SHA-256 digest, and the live roleplay host — all in the typed factories under
// services/data/checkpoints/ (deps / idb / host / product); deps.ts is the one platform reader.
// `work` and `sandbox` adapters land separately; they share the same store and blob table, not their
// domain tables.
(function () {
  "use strict";
  if (window.hostApi.has("checkpoints")) return;
  window.hostApi.provide("checkpoints", initCheckpoints().facade);
})();

import type * as CheckpointsProduct from "../../../services/data/checkpoints/product.ts";
declare const initCheckpoints: () => CheckpointsProduct.CheckpointsProduct;
export type {};
