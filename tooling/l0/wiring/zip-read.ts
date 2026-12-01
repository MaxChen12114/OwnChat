// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation lives in lib/zip-read.ts (pure bytes in, bytes out; it moved out of core/ in
// the boundary split). No ports: the reader uses only platform
// globals (TextDecoder / DecompressionStream / Blob / Response), and a host missing the decompressor
// fails with a named code rather than degrading silently. The global is `ZipRead`, not `__zipRead` —
// both consumers (doc-extract, skills-import) already read that name and it is not a frozen contract.
(function (global) {
  if (global.hostApi.service("ZipRead")) return;
  global.ZipRead = createZipRead();
})(typeof globalThis !== "undefined" ? globalThis : window);

import type * as LibZipRead from "../../../lib/zip-read.ts";
declare const createZipRead: typeof LibZipRead.createZipRead;
export type {};
