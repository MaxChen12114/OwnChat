// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/memory/char-memory.ts (the
// scratchpad + knowledge base) plus the typed factories under services/memory/char-memory/.
//
// The contract:
//   hostApi.provide("charMemory", { defineTools, importText, listDocs, removeDoc, removeCard,
//                                  search, searchMany, scopesFor, getDocText, buildInjection, ui,
//                                  extractEntities, listEntities, _db })
// The folder-library host mounts itself later as `facade.lib` (scopesFor / detachCard).
//
// This file only resolves the page ports and provides the facade. The one-time IndexedDB move into
// char_kv / kb_docs / kb_chunks / entities lives in services/memory/char-memory/migrate.ts, the v1
// import picker in import-ui.ts, and deps.ts is the slice's only page reader.
(function (g) {
  "use strict";
  g.hostApi.provide("charMemory", initCharMemory());
})(typeof window !== "undefined" ? window : globalThis);

import type * as CharMemoryProduct from "../../../services/memory/char-memory/product.ts";
declare const initCharMemory: () => CharMemoryProduct.CharMemoryFacade;
export type {};
