// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/local/pc-tools.ts. The gate
// storage, the Web/desktop split, both timeout layers and the four image hooks live in the typed
// factories under services/local/pc-tools/ (deps / gate / transport / image / product); deps.ts is
// the one platform reader.
//
// The desktop path is not an optimisation: the request runs in Rust, so it never meets CORS, and it
// keeps working when the tunnel is down. Shell detection is re-run per call instead of snapshotted
// at load, because the shell injects late on some hosts and a snapshot would pin the Web path.
(function () {
  "use strict";
  if (window.hostApi.has("pcTools")) return;
  window.hostApi.provide("pcTools", initPcTools().facade);
})();

import type * as PcToolsProduct from "../../../services/local/pc-tools/product.ts";
declare const initPcTools: () => PcToolsProduct.PcToolsProduct;
export type {};
