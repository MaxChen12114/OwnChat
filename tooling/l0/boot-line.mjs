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

/** Marker that identifies the generated deferred-layer line (directly after the boot line). */
export const DEFERRED_MARK = "l0-deferred-v1";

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

/** The deferred-layer loader body, extracted from the same single source file. */
export function deferredLoader() {
  const src = fs.readFileSync(path.resolve(HERE, "..", "boot.ts"), "utf8");
  const m = /^export const DEFERRED_LOADER_BODY = "(.*)";$/m.exec(src);
  if (!m) throw new Error("tooling/boot.ts 缺 DEFERRED_LOADER_BODY（延迟层加载器真源被改形）");
  return JSON.parse('"' + m[1] + '"');
}

/** Render the boot line from manifest items (v = content hash; routes carry none; cdn keeps SRI). */
export function renderBootLine(items) {
  return "<script>/*" + BOOT_MARK + "*/(function(){var m=" + JSON.stringify(items) + ";" + bootLoader() + "})();</script>";
}

/** Render the deferred-layer line: its own manifest, its own loader, published as window.deferredBoot. */
export function renderDeferredLine(items) {
  return "<script>/*" + DEFERRED_MARK + "*/(function(){var d=" + JSON.stringify(items) + ";" + deferredLoader() + "})();</script>";
}

/**
 * Split the authoring manifest into the two layers. `"d": 1` is the only marker; every unmarked
 * entry stays critical and keeps its original relative order. Deferred entries are also rendered in
 * manifest order (their array index becomes the loader's `i`, so a caller cannot invert deps).
 */
export function splitManifest(manifest) {
  const critical = [];
  const deferred = [];
  for (const it of manifest) (it.d ? deferred : critical).push(it);
  return { critical, deferred };
}

/**
 * Deferred items plus their manifest index (the loader sorts by it) and group name (`g`, the only
 * handle a click site uses). Group membership lives in scripts.json, not in the gate, so adding a
 * module to the settings group is one edit in one file.
 */
export function toDeferredItems(deferredEntries, root, absOf) {
  return toRenderItems(deferredEntries, root, absOf).map((it, i) => {
    const o = { i, ...it };
    const g = deferredEntries[i].g;
    if (g) o.g = g;
    return o;
  });
}

/**
 * The one entry both index generators call: manifest → both rendered lines plus the item arrays the
 * drift reports compare. Rendering stays here (not in build.mjs) so the dev and production
 * generators cannot fork `?v=`/order semantics, and build.mjs stays inside its 300-line cap.
 */
export function renderIndexScripts(manifest, root, absOf) {
  const { critical, deferred } = splitManifest(manifest);
  const bootItems = toRenderItems(critical, root, absOf);
  const deferredItems = toDeferredItems(deferred, root, absOf);
  return {
    criticalCount: critical.length,
    deferredCount: deferred.length,
    bootItems,
    deferredItems,
    bootLine: renderBootLine(bootItems),
    deferredLine: renderDeferredLine(deferredItems),
  };
}

/**
 * Manifest item + on-disk content → render item. A missing file throws here: the fail-closed point.
 * `absOf` lets the production generator resolve an item's bytes from the minified overlay instead of
 * `public/`; the default path hashes `public/` exactly as before (no second code path).
 *
 * WHITELIST, NOT SPREAD — this is the contract that keeps authoring metadata out of the product.
 * A manifest entry may carry `role` / `provide` / `inject` (the runtime plugin graph, added
 * 2026-12-04) and `w` (the load-order archaeology note). None of them is a boot-line concern: every
 * branch below builds a fresh object naming exactly the fields a loader needs, so a new metadata
 * field is inert by construction — adding one cannot change a single byte of the rendered line, and
 * no future field can leak by being "in the object already". Do not rewrite these returns as
 * `{ ...it }` or `Object.assign({}, it, {...})`; that would silently publish every note into the
 * page. test/l0-manifest.test.mjs asserts the rendered field set equals this whitelist.
 */
export function toRenderItems(manifest, root, absOf) {
  return manifest.map((it) => {
    if (it.c === "cdn") {
      // 2026-12-06：CDN 条目不再排进 defer 队列。defer 保证「解析完成后、按文档顺序」执行，
      // 这对本地文件是对的，但第三方 CDN 一旦慢就拖住 load 事件 —— 实测本机访问 jsdelivr
      // 每个约 13s，四个把 load 拖到 18.5s，手机上只会更糟（国内访问 jsdelivr 常态超时）。
      // 这四个库（marked / highlight / dompurify / marked-highlight）的消费方
      // services/chat/markdown.js 本来就是「每次调用现查、查不到就降级渲染器」，
      // 缺失只会让富文本暂时走 legacy，不会白屏也不会报错。所以改成 async：
      // 下载完就跑，不阻塞任何东西；晚到时候 markdown 自己会升到富文本路径。
      const o = { s: it.s };
      if (it.x) o.x = it.x;
      if (it.o) o.o = it.o;
      o.a = 1;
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

/** Locate the deferred-layer line's source span [open, closeEnd) in the html (null when absent). */
export function deferredSpan(html) {
  const { entries } = parseScriptTags(html);
  const line = entries.find((e) => e.kind === "inline" && (() => {
    const openEnd = html.indexOf(">", e.offset) + 1;
    return html.slice(openEnd, html.indexOf("</script", openEnd)).includes(DEFERRED_MARK);
  })());
  if (!line) return null;
  const close = html.indexOf("</script", line.offset);
  return [line.offset, close + "</script>".length];
}

/**
 * Print per-item drift for one layer (the drift report `--check` owes the operator). Returns true
 * when the two lists differ; the verdict itself is the byte-level comparison in build.mjs.
 */
export function reportLayerDrift(label, currentItems, freshItems) {
  let bad = false;
  for (let i = 0; i < Math.max(currentItems.length, freshItems.length); i++) {
    if (JSON.stringify(currentItems[i]) !== JSON.stringify(freshItems[i])) {
      bad = true;
      console.log(`  ✗ ${label}第 ${i} 项：html=${JSON.stringify(currentItems[i])} 应为 ${JSON.stringify(freshItems[i])}`);
    }
  }
  return bad;
}

/**
 * Replace both generated inline lines. Boot first, then deferred: the deferred line always sits
 * immediately after the boot line, so a page generated before the deferred layer gets one inserted
 * there (and a page with no deferred entries still carries an empty manifest + loader, which keeps
 * the next run byte-idempotent instead of "insert/remove and a blank line").
 */
export function applyIndexScripts(html, bootLine, deferredLine) {
  const span = bootSpan(html);
  if (!span) throw new Error("index.html 里没有 boot 行（缺 " + BOOT_MARK + "）");
  let out = html.slice(0, span[0]) + bootLine + html.slice(span[1]);
  const dspan = deferredSpan(out);
  if (dspan) return out.slice(0, dspan[0]) + deferredLine + out.slice(dspan[1]);
  const at = span[0] + bootLine.length;
  return out.slice(0, at) + "\n" + deferredLine + out.slice(at);
}
