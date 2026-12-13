#!/usr/bin/env node
// tooling/scripts/check-css-orphans.mjs — 找出没人引用的样式表，以及指向不存在文件的死链接
//
// 为什么需要它：样式收敛会搬动、合并、删除 CSS，很容易留下「没人 <link>、也没人动态注入」的
// 孤儿文件——它静静躺在 public/ 里，改动它不生效，删掉它又怕误伤。这个门禁把「哪些 CSS 是活的」
// 变成可判定的事实：扫 public/**/*.css（排除 public/shared/**、public/tools/** 这两块工具页共用
// 的子树），只要没有被任何 HTML 的 <link> 或任何 .js/.ts 的字符串引用，就是孤儿，判红。
//
// 规则：
//   1) 孤儿检测：public 下（排除 shared/、tools/）的 .css 若既无 <link> 引用、也无 JS/TS 字符串
//      引用 → 失败；
//   2) 反向死链：任何 HTML 里本地 <link rel=stylesheet> 指向的 CSS 不存在 → 失败。
//   外部 URL（http(s)://、//cdn）一律跳过。
//
// 用法：
//   node tooling/scripts/check-css-orphans.mjs          # 有孤儿或死链即失败，退出 1
//   node tooling/scripts/check-css-orphans.mjs --list   # 只列孤儿清单，退出 0（信息用）
// 退出码：0 = 无孤儿且无死链 / --list；1 = 存在孤儿或死链。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PUBLIC = path.join(ROOT, "public");
const LIST_ONLY = process.argv.includes("--list");

const EXCLUDE_PREFIXES = ["shared/", "tools/"]; // 工具页共用子树，不纳入孤儿判定

const norm = (p) => p.replace(/\\/g, "/");
const relOf = (abs) => norm(path.relative(ROOT, abs));

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

const allFiles = walk(PUBLIC);
const htmlFiles = allFiles.filter((f) => f.toLowerCase().endsWith(".html"));
const jsFiles = allFiles.filter((f) => /\.(?:js|ts|mjs)$/i.test(f));
const cssFiles = allFiles.filter((f) => f.toLowerCase().endsWith(".css"));

/** 解析 HTML 里的 <link rel=stylesheet href>，返回 [{href, pathname, abs|null}]。 */
function linksOf(htmlAbs) {
  const html = fs.readFileSync(htmlAbs, "utf8");
  const out = [];
  for (const m of html.matchAll(/<link\b[^>]*>/gi)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?stylesheet["']?/i.test(tag)) continue;
    const hrefM = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (!hrefM) continue;
    const href = hrefM[1];
    const pathname = href.split("#")[0].split("?")[0];
    let abs = null;
    if (!/^[a-z]+:/i.test(pathname) && !pathname.startsWith("//")) {
      abs = pathname.startsWith("/")
        ? path.join(PUBLIC, pathname.slice(1))
        : path.resolve(path.dirname(htmlAbs), pathname);
    }
    out.push({ href, pathname, abs });
  }
  return out;
}

// ── 收集「被引用」的 CSS（repo 相对路径集合） ──
const referenced = new Set();
const deadLinks = [];

for (const htmlAbs of htmlFiles) {
  for (const l of linksOf(htmlAbs)) {
    if (l.abs === null) continue; // 外部
    if (!fs.existsSync(l.abs)) {
      deadLinks.push({ page: relOf(htmlAbs), href: l.href, target: relOf(l.abs) });
      continue;
    }
    referenced.add(relOf(l.abs));
  }
}

// JS/TS 里以引号包裹的 .css 字符串（含模板串）：静态链接之外唯一的合法注入途径。
const JS_CSS_RE = /["'`]([^"'`\n]*?\.css)(?:\?[^"'`\n]*)?["'`]/g;
for (const jsAbs of jsFiles) {
  const src = fs.readFileSync(jsAbs, "utf8");
  for (const m of src.matchAll(JS_CSS_RE)) {
    const raw = m[1];
    const candidates = [];
    if (raw.startsWith("/")) {
      candidates.push(path.join(PUBLIC, raw.slice(1)));
    } else {
      candidates.push(path.resolve(path.dirname(jsAbs), raw)); // 相对 js 文件
      candidates.push(path.join(PUBLIC, raw)); // 相对 public 根
    }
    for (const c of candidates) if (fs.existsSync(c)) referenced.add(relOf(c));
  }
}

// ── 孤儿判定：排除 shared/、tools/ 后仍未被引用的 CSS ──
const inScope = cssFiles.filter((f) => {
  const r = norm(path.relative(PUBLIC, f));
  return !EXCLUDE_PREFIXES.some((pre) => r.startsWith(pre));
});
const orphans = inScope.filter((f) => !referenced.has(relOf(f)));

if (LIST_ONLY) {
  console.log(`[check-css-orphans] 扫描 ${inScope.length} 个样式文件（排除 shared/、tools/）`);
  if (orphans.length === 0) {
    console.log("[check-css-orphans] 没有孤儿样式表 ✓");
  } else {
    console.log(`[check-css-orphans] 孤儿清单（${orphans.length} 个）：`);
    for (const f of orphans) console.log("  - " + relOf(f));
  }
  if (deadLinks.length) {
    console.log(`[check-css-orphans] 另有 ${deadLinks.length} 条死链（--list 仅列孤儿，不判死链）：`);
    for (const d of deadLinks) console.log(`  - ${d.page} → ${d.href}（目标不存在）`);
  }
  process.exit(0);
}

console.log(
  `[check-css-orphans] 样式文件 ${cssFiles.length} 个 · 纳入判定 ${inScope.length} 个 · 被引用 ${referenced.size} 个`,
);

if (orphans.length === 0 && deadLinks.length === 0) {
  console.log("[check-css-orphans] 通过：没有孤儿样式表，也没有死链 ✓");
  process.exit(0);
}

if (orphans.length) {
  console.log(`\n  ✗ ${orphans.length} 个孤儿样式表（无 <link>、无 JS 注入）：`);
  for (const f of orphans) console.log("    - " + relOf(f));
}
if (deadLinks.length) {
  console.log(`\n  ✗ ${deadLinks.length} 条死链（<link> 指向不存在的文件）：`);
  for (const d of deadLinks) console.log(`    - ${d.page} → ${d.href}（${d.target}）`);
}
console.log("[check-css-orphans] FAIL：删掉孤儿或补上引用；死链要改指向真实存在的 CSS。");
process.exit(1);
