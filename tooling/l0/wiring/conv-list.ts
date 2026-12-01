// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/conv-list.ts (relative-time
// labels, the content signature, both redraw gates, preview/title copy, menu placement, the rename
// commit rule) plus the typed factories under services/ui/conv-list/: styles.ts (the stylesheet and
// the two row icons), state.ts (the gate mirrors, the rename flag and the open menu), mount.ts (the
// sidebar insert) and rows.ts (render + the ⋯ menu / rename / delete DOM). deps.ts is the one file
// that reads the app facade, the escape port, the storage strings, the viewport and the document.
//
// Refresh strategy: 8s poll + signature comparison (unchanged content means no repaint, so hover and
// in-flight renames are never disturbed), plus immediate repaints on character:changed /
// multi-agent:changed / chat-merged / chat-conflict / cfw:conv-turns / focus / visibility.
(function () {
  "use strict";
  if (window.hostApi.has("convList")) return;

  window.hostApi.provide("convList", initConvList());
})();

import type * as ConvListProduct from "../../../services/ui/conv-list/product.ts";
declare const initConvList: () => ConvListProduct.ConvListApi;
export type {};
