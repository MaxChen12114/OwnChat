// Browser wiring for core/runtime-manifest.ts: the non-`__` facade `window.runtimeManifest`. The web
// provider set, the `/api/runtime` fetch and the apply/boot flow live in the typed factories under
// core/runtime-manifest/ (deps / state / providers / net / apply / product); deps.ts is the one
// platform reader.
//
// Why the fetch waits for DOMContentLoaded: auth.js patches window.fetch to attach the access
// token, and it loads after this file. Fetching at parse time would ask /api/runtime without the
// token and read a guest manifest on an account host. All classic scripts have run by
// DOMContentLoaded, so that is the first moment the answer is trustworthy.
//
// Failure posture: an unreachable or 401 manifest applies the local fallback (desktop when the shell
// can invoke, otherwise guest) and records the reason in `manifest().issues`; boot never waits for
// the network. The guest fallback keeps chat on.
(function (g) {
  "use strict";
  if (g.hostApi.service("runtimeManifest")) return;

  const product = initRuntimeManifest();
  g.runtimeManifest = product.facade;
  product.start();
})(window);

import type * as RuntimeManifestProduct from "../../../core/runtime-manifest/product.ts";
declare const initRuntimeManifest: () => RuntimeManifestProduct.RuntimeManifestProduct;
export type {};
