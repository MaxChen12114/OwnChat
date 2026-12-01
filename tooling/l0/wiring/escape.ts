// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation lives in lib/escape.ts (pure string work; it moved out of core/ in the
// boundary split). No ports: the escaper is pure string work.
(function (g) {
  "use strict";
  if (window.hostApi.service("escapeSvc")) return;
  window.escapeSvc = createEscape();
})(window);

import type * as LibEscape from "../../../lib/escape.ts";
declare const createEscape: typeof LibEscape.createEscape;
export type {};
