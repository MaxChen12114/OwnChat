// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the ZIP writer to a plain global ──
// The implementation lives in lib/zip-write.ts (pure bytes in, bytes out; mirror of lib/zip-read.ts).
// No ports: the writer uses only platform globals
// (TextEncoder / CompressionStream / Blob / Response), and a host missing the compressor fails with
// `NO_COMPRESSION_STREAM` rather than writing an archive later readers cannot open. The global is
// `ZipWrite`, mirroring `ZipRead` (both are loaded on demand by the backup card, not at boot).
(function (global) {
  if (global.hostApi.service("ZipWrite")) return;
  global.ZipWrite = createZipWrite();
})(typeof globalThis !== "undefined" ? globalThis : window);

import type * as LibZipWrite from "../../../lib/zip-write.ts";
declare const createZipWrite: typeof LibZipWrite.createZipWrite;
export type {};
