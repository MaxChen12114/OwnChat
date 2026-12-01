// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the DOM primitives to the frozen page name ──
// The implementation lives in lib/dom.ts (explicit nodes + a template that escapes every
// interpolation). Two authorities arrive here and nowhere else:
//   · `document` decides the realm the nodes belong to;
//   · `window.escapeSvc.esc` stays the only HTML escaper in the project — dom.ts never re-implements it.
// Boot order: this row follows /shared/lib/escape.js (the escaper must already exist) and precedes
// every view module, which read `window.domSvc`.
(function (g) {
  "use strict";
  if (g.domSvc) return;
  var escapeSvc = g.hostApi && g.hostApi.service("escapeSvc");
  if (!escapeSvc || typeof escapeSvc.esc !== "function") {
    throw new Error("domSvc 需要先加载 /shared/lib/escape.js（唯一 HTML 转义器）");
  }
  var esc = escapeSvc.esc;
  g.domSvc = createDom(document, function (value) {
    return esc(value);
  });
})(window);

import type * as LibDom from "../../../lib/dom.ts";
declare const createDom: typeof LibDom.createDom;
export type {};
