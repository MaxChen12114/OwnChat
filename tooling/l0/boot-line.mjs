#!/usr/bin/env node
// tooling/l0/boot-line.mjs — the boot-line renderer, shared by the dev generator (build.mjs) and the
// production index generator (prod-index.mjs).
//
// Why a shared module: `?v=` is the content hash of the file that will actually be served. The dev
// generator hashes public/**, the production generator hashes the minified overlay; if each kept its
// own copy of "manifest item → render item" they would eventually disagree on `w` stripping, route
// and CDN handling, or the loader body, and the deployed boot line would point at a stale hash with
// no gate noticing. One function, two hash roots.
//
// The loader body is extracted textually from tooling/boot.ts — the single definition. It is not
// imported because CI runs Node 20, which has no type stripping; a failed extraction is red on
// purpose, never a silent fallback to an inline copy.
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseScriptTags, contentHash } from "./manifest.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/** Marker that identifies the generated boot line inside index.html. */
export const BOOT_MARK = "l0-boot-v1";

/**
 * The boot-line loader body, extracted textually from tooling/boot.ts — the single definition.
 * Anchored one level above tooling/l0/ (the tooling/ folder) so it ignores --root: fixtures test
 * emission, and the loader always comes from the repo's tooling/boot.ts.
 */
export function bootLoader() {
  const src = fs.readFileSync(path.resolve(HERE, "..", "boot.ts"), "utf8");
  const m = /^export const BOOT_LOADER_BODY = "(.*)";$/m.exec(src);
  if (!m) throw new Error("tooling/boot.ts 缺 BOOT_LOADER_BODY（加载器真源被改形，同步锁会拦）");
  return JSON.parse('"' + m[1] + '"');
}

/** Render the boot line from manifest items (v = content hash; routes carry none; cdn keeps SRI). */
export function renderBootLine(items) {
  return "<script>/*" + BOOT_MARK + "*/(function(){var m=" + JSON.stringify(items) + ";" + bootLoader() + "})();</script>";
}

/**
 * Manifest item + on-disk content → render item. A missing file throws here: the fail-closed point.
 * `absOf` lets the production generator resolve an item's bytes from the minified overlay instead of
 * `public/`; the default path hashes `public/` exactly as before (no second code path).
 */
export function toRenderItems(manifest, root, absOf) {
  return manifest.map((it) => {
    if (it.c === "cdn") {
      const o = { s: it.s };
      if (it.x) o.x = it.x;
      if (it.o) o.o = it.o;
      return o;
    }
    if (it.c === "route") return { s: it.s };
    const abs = absOf ? absOf(it.s) : path.join(root, "public", ...it.s.split("/").filter(Boolean));
    // Hash over LF-normalised text (same fix as manifest.mjs): immune to the checkout's line endings.
    const v = contentHash(fs.readFileSync(abs).toString("utf8").replace(/\r\n/g, "\n"));
    return it.c === "module" ? { s: it.s, v, t: "module" } : { s: it.s, v };
  });
}

/** Locate the boot line's source span [open, closeEnd) in the html. */
export function bootSpan(html) {
  const { entries } = parseScriptTags(html);
  const boot = entries.find((e) => e.kind === "inline" && (() => {
    const openEnd = html.indexOf(">", e.offset) + 1;
    return html.slice(openEnd, html.indexOf("</script", openEnd)).includes(BOOT_MARK);
  })());
  if (!boot) return null;
  const close = html.indexOf("</script", boot.offset);
  return [boot.offset, close + "</script>".length];
}
