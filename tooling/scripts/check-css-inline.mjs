#!/usr/bin/env node
// tooling/scripts/check-css-inline.mjs — 守住 public/index.html 的「内联样式预算」
//
// 为什么需要它：样式收敛的目标是 tokens/base/components/utilities 四层外部表，页面里只允许保留
// 一个「首帧 critical」内联 <style> 块（≤50 行，用于首屏无闪烁）。历史上 index.html 攒了 5 个
// 大块（合计 800+ 行），每加一个组件就顺手抄一段进去，外部表反而成了摆设。这个门禁把「还剩几个
// 块、每个块多大」变成硬指标：块数 > 1 或总行数 > 50 都判红，并精确到行号区间。
//
// 规则（--explain 会打印来源）：
//   1) <style> 块数量 ≤ 1
//   2) 所有 <style> 块的内容总行数 ≤ 50（空块不计行）
// 行数按「块内文本 split('\n').length」算，与编辑器行号一致；空行也计入，避免用压行规避。
//
// 用法：node tooling/scripts/check-css-inline.mjs [--explain]
// 退出码：0 = 预算内；1 = 块数或总行数超预算。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PAGE = path.join(ROOT, "public", "index.html");

const MAX_BLOCKS = 1;
const MAX_LINES = 50;
const EXPLAIN = process.argv.includes("--explain");

/** 把字符偏移换成 1 基行号。 */
function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** 提取 <style>…</style> 块，返回 {startLine, endLine, body, bodyLines}。 */
function collectBlocks(html) {
  const blocks = [];
  const re = /<style\b[^>]*>([\s\S]*?)<\/style>/gi;
  for (const m of html.matchAll(re)) {
    const body = m[1];
    const open = m.index;
    const startLine = lineOf(html, open);
    // </style> 的结束行：内容末尾偏移 + 内容行数 - 1
    const contentStart = open + m[0].indexOf(">") + 1;
    const contentEnd = contentStart + body.length;
    const endLine = lineOf(html, contentEnd);
    const bodyLines = body.length === 0 ? 0 : body.split(/\r?\n/).length;
    blocks.push({ startLine, endLine, body, bodyLines });
  }
  return blocks;
}

if (!fs.existsSync(PAGE)) {
  console.log(`[check-css-inline] ✗ 找不到页面：${path.relative(ROOT, PAGE)}`);
  process.exit(1);
}

const html = fs.readFileSync(PAGE, "utf8");
const blocks = collectBlocks(html);
const totalLines = blocks.reduce((n, b) => n + b.bodyLines, 0);

if (EXPLAIN) {
  console.log("[check-css-inline] 规则来源：样式四层收敛（tokens/base/components/utilities）后，");
  console.log("  index.html 只允许保留 1 个 ≤50 行的 critical 内联块，其余样式必须外链到 public/*.css。");
  console.log("  阈值：块数 ≤ " + MAX_BLOCKS + "，总行数 ≤ " + MAX_LINES + "。");
  console.log("");
}

console.log(`[check-css-inline] public/index.html：${blocks.length} 个 <style> 块，合计 ${totalLines} 行`);

const problems = [];
if (blocks.length > MAX_BLOCKS) {
  problems.push(`内联 <style> 块 ${blocks.length} 个，超过预算 ${MAX_BLOCKS} 个`);
}
if (totalLines > MAX_LINES) {
  problems.push(`内联样式合计 ${totalLines} 行，超过预算 ${MAX_LINES} 行`);
}

if (blocks.length) {
  console.log("  块清单：");
  for (const b of blocks) {
    console.log(`    行 ${b.startLine}–${b.endLine}（${b.endLine - b.startLine + 1} 行区间，内容 ${b.bodyLines} 行）`);
  }
}

if (problems.length) {
  console.log("");
  for (const p of problems) console.log("  ✗ " + p);
  console.log("[check-css-inline] FAIL：内联样式超预算。把非 critical 的块搬到 public/styles*.css，页面只留首帧必需的一小块。");
  process.exit(1);
}

console.log("[check-css-inline] 通过：内联样式在预算内 ✓");
