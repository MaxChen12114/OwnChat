#!/usr/bin/env node
// tooling/scripts/check-css-tokens.mjs — 样式四层收敛的「硬编码颜色」门禁
//
// 为什么需要它：tokens 层（public/themes/lumen/tokens.css）定义了全部颜色，组件表只应消费
// var(--…)。一旦某处直接写 #1a1a1a / rgba(0,0,0,.5)，主题切换、暗色、品牌换色都会漏掉它。
// 这个门禁把「还欠多少硬编码色值」变成可量化的数字，并在收敛后阻止新增。
//
// 规则：下列文件里出现硬编码颜色即失败（--report 只统计不失败，用来生成基线）：
//   styles.css / styles-2.css / styles-panel.css / styles-controls.css /
//   styles-chat-present.css / shell/mobile-shell.css / themes/lumen/app.css
//   —— 命中： #hex、rgb( / rgba( / hsl( / hsla( / hwb(
//
// 口径：只统计「消费点」。颜色只能活在色板层，所以 `--name: #fff` 这类自定义属性声明
// （令牌定义点本身）不计入——它若计入，门禁在数学上永远无法归零。判定按分号切声明，
// 只跳过 `--name: <value>` 这一条，同一行的 `color: #fff` 仍照常计数。
// 因此「归零」= 不存在直接写死颜色的属性值，而不是不存在 #hex 字面量（色板层永远有）。
//
// 豁免（不算颜色）：
//   · 行内注释 `/* token-allow: 理由 */` —— 豁免该行，理由写在注释里，可审计；
//   · url(#…) SVG 片段引用、data URI —— 先整段剔除再扫描；
//   · currentColor / transparent / inherit / none —— 关键字，本就不匹配颜色正则；
//   · rgba(var(--x), .5) 这类首参是 var() 的写法 —— 颜色由令牌驱动，不算硬编码；
//   · ID 选择器（#abc { / #abc:hover）—— 按「#后接 { : . [ > ~ + *」识别并跳过。
//   · ALLOWLIST 常量：整文件级豁免（初始为空；每条必须写清原因）。
//
// 用法：
//   node tooling/scripts/check-css-tokens.mjs            # 有颜色消费点即失败，退出 1
//   node tooling/scripts/check-css-tokens.mjs --report   # 只出统计，退出 0（基线）
// 退出码：0 = 无消费点 / --report；1 = 仍有消费点。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PUBLIC = path.join(ROOT, "public");
const REPORT = process.argv.includes("--report");

const TARGETS = [
  // styles-2.css was folded into styles.css on 2026-12-02, so its hardcoded colours are
  // counted under styles.css now. The list stays explicit rather than globbing public/*.css:
  // styles-legacy-inline.css is the verbatim dump of the old inline blocks and is deliberately
  // out of scope until S4 breaks it up by owner.
  "styles.css",
  "styles-panel.css",
  "styles-controls.css",
  "styles-chat-present.css",
  "shell/mobile-shell.css",
  "themes/lumen/app.css",
];

// 整文件豁免：key 是相对 public/ 的路径，value 是豁免原因。初始为空——先量化，再决定是否豁免。
const ALLOWLIST = new Map([
  // 例："styles.css": "第三方主题整表逐字搬入，不参与令牌化（附来源链接）",
]);

const HEX_RE = /#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![\w-])/g;
const FN_RE = /\b(?:rgba?|hsla?|hwb)\(/gi;
// # 后面跟这些字符说明是选择器，不是颜色值。
const SELECTOR_FOLLOW = new Set(["{", ":", ".", "[", ">", "~", "+", "*", "#"]);

/** 把 /* … *\/ 替换成等长空白（保留换行），保证行号不漂。 */
function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, " "));
}

/** 剔除 url(...)（含 SVG 片段与 data URI），保留换行。 */
function stripUrls(text) {
  return text.replace(/\burl\([^)]*\)/gi, (m) => m.replace(/[^\n]/g, " "));
}

/** 从 start 起跳过空白后的第一个字符；到行尾返回 ""。 */
function nextNonSpace(line, start) {
  for (let i = start; i < line.length; i++) {
    const ch = line[i];
    if (ch !== " " && ch !== "\t") return ch;
  }
  return "";
}

/** 扫描单行，返回命中记录 [{col, kind}]。 */
function scanLine(scanLineText) {
  const hits = [];

  for (const m of scanLineText.matchAll(HEX_RE)) {
    const follow = nextNonSpace(scanLineText, m.index + m[0].length);
    if (SELECTOR_FOLLOW.has(follow)) continue; // ID 选择器，跳过
    hits.push({ kind: "hex", text: m[0] });
  }

  for (const m of scanLineText.matchAll(FN_RE)) {
    const afterParen = m.index + m[0].length; // 指向 '(' 之后
    // 首参是 var( → 颜色由令牌驱动，不算硬编码。
    let j = afterParen;
    while (j < scanLineText.length && (scanLineText[j] === " " || scanLineText[j] === "\t")) j++;
    if (scanLineText.startsWith("var(", j)) continue;
    hits.push({ kind: "fn", text: m[0].replace(/\s+$/, "") });
  }

  return hits;
}

// 自定义属性声明（令牌定义点）：属性名以 `--` 开头，如 `--bubble-ai: #141416`。
const CUSTOM_PROPERTY_RE = /^\s*--[\w-]+\s*:/;

/** 声明在段内的起点：越过选择器块的 `{` / `}` 收尾。 */
function declarationStart(segment) {
  let k = -1;
  for (let i = 0; i < segment.length; i++) {
    if (segment[i] === "{" || segment[i] === "}") k = i;
  }
  return k + 1;
}

/**
 * 按分号切出声明，并标出哪条是令牌定义。
 * 不能整行 `if (/--/.test(line)) continue`：`--x: #000; color: #fff` 只有第一条该豁免。
 */
function splitDeclarations(line) {
  const parts = [];
  let start = 0;
  for (let i = 0; i < line.length; i++) {
    if (line[i] === ";") {
      parts.push({ start, end: i + 1 });
      start = i + 1;
    }
  }
  parts.push({ start, end: line.length });
  for (const p of parts) {
    const seg = line.slice(p.start, p.end);
    p.isTokenDefinition = CUSTOM_PROPERTY_RE.test(seg.slice(declarationStart(seg)));
  }
  return parts;
}

/** 扫描一行，分成消费点与令牌定义点，两者都计数但不混算。 */
function scanDeclarations(line) {
  const consumer = [];
  let tokenDefinitions = 0;
  for (const part of splitDeclarations(line)) {
    const hits = scanLine(line.slice(part.start, part.end));
    if (hits.length === 0) continue;
    if (part.isTokenDefinition) tokenDefinitions += hits.length;
    else consumer.push(...hits);
  }
  return { consumer, tokenDefinitions };
}

const summary = [];
let total = 0;
let totalTokenDefinitions = 0;

for (const rel of TARGETS) {
  const abs = path.join(PUBLIC, rel);
  if (!fs.existsSync(abs)) {
    summary.push({ rel, missing: true, count: 0, tokenDefinitions: 0, examples: [] });
    continue;
  }
  if (ALLOWLIST.has(rel)) {
    summary.push({ rel, allowed: ALLOWLIST.get(rel), count: 0, tokenDefinitions: 0, examples: [] });
    continue;
  }

  const original = fs.readFileSync(abs, "utf8");
  const originalLines = original.split(/\r?\n/);
  const stripped = stripUrls(stripComments(original)).split(/\r?\n/);

  const examples = [];
  let count = 0;
  let tokenDefinitions = 0;

  for (let i = 0; i < stripped.length; i++) {
    const orig = originalLines[i] ?? "";
    if (/\/\*\s*token-allow\s*:/i.test(orig)) continue; // 行级豁免
    const { consumer, tokenDefinitions: defs } = scanDeclarations(stripped[i]);
    tokenDefinitions += defs;
    if (consumer.length === 0) continue;
    count += consumer.length;
    if (examples.length < 5) {
      examples.push({ line: i + 1, snippet: orig.trim().slice(0, 120), kinds: consumer.map((h) => h.text) });
    }
  }

  total += count;
  totalTokenDefinitions += tokenDefinitions;
  summary.push({ rel, count, tokenDefinitions, examples });
}

if (REPORT) {
  console.log("[check-css-tokens] 基线（--report）：硬编码颜色消费点统计（令牌定义点豁免）");
} else {
  console.log("[check-css-tokens] 扫描 " + TARGETS.length + " 个样式文件");
}

let flaggedFiles = 0;
for (const s of summary) {
  if (s.missing) {
    console.log(`  ${s.rel}: 文件不存在（跳过）`);
    continue;
  }
  if (s.allowed) {
    console.log(`  ${s.rel}: 整文件豁免 —— ${s.allowed}`);
    continue;
  }
  const defNote = s.tokenDefinitions > 0 ? `（另有 ${s.tokenDefinitions} 处令牌定义，已豁免）` : "";
  if (s.count === 0) {
    console.log(`  ${s.rel}: 0 处消费点 ✓${defNote}`);
    continue;
  }
  flaggedFiles++;
  console.log(`  ${s.rel}: ${s.count} 处消费点${defNote}（前 ${s.examples.length} 处示例）`);
  for (const ex of s.examples) {
    console.log(`      行 ${ex.line}: ${ex.snippet}`);
  }
}

console.log(`[check-css-tokens] 合计 ${total} 处消费点，涉及 ${flaggedFiles} 个文件；另有 ${totalTokenDefinitions} 处令牌定义已豁免`);

if (REPORT) {
  console.log("[check-css-tokens] --report 模式：只统计不判红（基线用）。");
  process.exit(0);
}

if (total > 0) {
  console.log("[check-css-tokens] FAIL：把这些消费点里的颜色换成 tokens.css 的 var(--…)，确需保留就在该行加 `/* token-allow: 理由 */`。");
  process.exit(1);
}

console.log("[check-css-tokens] 通过：0 处颜色消费点，字面量颜色只存在于令牌定义层 ✓");
