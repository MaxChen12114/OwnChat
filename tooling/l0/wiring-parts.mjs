// tooling/l0/wiring-parts.mjs — single source for split wiring bundles.
//
// Big classic wirings are kept as ordered source fragments but emitted as one product. The map is
// imported by tooling/l0/emit.mjs (assembly) and by tests that need to read a wiring as a whole; a second
// copy of the order would drift, so it lives here only.
//
// Rule: every fragment list must include the host file registered in WIRINGS; the first fragment
// may open the shared IIFE and the host closes it. The emitted product is still syntax/type checked
// as a whole; fragments carrying the `l0-wiring-part:` marker are skipped by the per-file parsers.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

// 2026-11-30: the three big slices (chat/app, ui/settings, tools/agent/tools) moved to TS
// SOURCE_PARTS. This map stays the extension point for classic wiring splits; the folder knowledge
// base (2026-12-08) is the current user: its four wiring halves share one IIFE and are joined before
// type stripping, because each half is not a parseable file on its own.
export const WIRING_PARTS = {
  // 文件夹知识库：存储端口 / 文件夹源 / 界面 / 宿主，共享一个 IIFE。
  "services/memory/kb-library.ts": [
    "tooling/l0/wiring/kb/00-core.ts",
    "tooling/l0/wiring/kb/10-sources.ts",
    "tooling/l0/wiring/kb/20-ui.ts",
    "tooling/l0/wiring/kb-library.ts",
  ],
};

/** Fragments for a host file (repo-relative), or the host itself when it was never split. */
export function wiringPartsFor(hostRel) {
  for (const parts of Object.values(WIRING_PARTS)) {
    if (parts.includes(hostRel)) return parts;
  }
  return [hostRel];
}

/** Read a wiring as emit sees it: fragments joined in order, trailing whitespace trimmed. */
export function readWiring(hostRel) {
  return wiringPartsFor(hostRel)
    .map((rel) => fs.readFileSync(path.join(ROOT, rel), "utf8"))
    .join("\n");
}
