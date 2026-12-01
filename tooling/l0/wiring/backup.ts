// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/data/backup.ts (ZIP export /
// import over the unified SQLite store) plus the typed factories under services/data/backup/.
//
// Public API (non-`__` on purpose; contracts.json tracks `__*` only):
//   window.backupSvc = { v, exportAll, importAll, snapshot }
//   window.backupCard = { mount }
//
// This file only publishes what the product factory built. exportAll() still saves the archive
// (Tauri `export_binary_file`, or a Blob download in the browser) and resolves with a receipt — a
// programmatic caller such as the first-connect backup gets a file on disk, not bytes it has to
// know how to persist. The service itself stays DOM-free; the bytes come back on `archive`.
//
// ZIP cores are loaded on demand by the factory (`/shared/lib/zip-read.js` / `zip-write.js`), same
// posture as the skill-pack importer: a user who never opens the backup card pays nothing at boot.
(function (g) {
  "use strict";
  if (g.hostApi.service("backupSvc")) return;
  var product = initBackup();
  g.backupSvc = product.svc;
  g.backupCard = product.card;
})(typeof window !== "undefined" ? window : globalThis);

import type * as BackupProduct from "../../../services/data/backup/product.ts";
declare const initBackup: () => BackupProduct.BackupProduct;
export type {};
