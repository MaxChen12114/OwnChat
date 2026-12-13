#!/usr/bin/env node
// tooling/scripts/check-css-versions.mjs — 样式外链的缓存键必须等于内容哈希
//
// 为什么需要它：<link rel="stylesheet" href="x.css?v=9"> 里的 v 过去是手改的整数（9、31、4…），
// 改样式忘了改 v 就会命中旧缓存；而「改了 v 但内容没变」又会让缓存白白失效。唯一可靠的做法是
// v = 文件内容的 sha256 前 8 位：内容变则 v 必变，内容不变则 v 稳定。这个门禁强制这条等式。
//
// 规则：
//   1) public/**/*.html 里每个本地 <link rel="stylesheet"> 的 href 必须带非空的 ?v=；
//   2) v 的值必须等于目标 CSS 文件内容 sha256 的前 8 位（不一致 → 报「期望 X / 实际 Y / 路径」）。
// 豁免：语义化版本号可逐条登记进 WHITELIST，当前为空。
//   2026-12-06 之前唯一一条豁免是 /shell/mobile-shell.css?v=0.6.0 —— 它跟随 mobile-shell bundle
//   的 VERSION 常量，而那常量拆模块后就没再动过，壳 CSS 却改了三次：内容变了、缓存键没变，
//   部署之后手机一直命中旧样式。一份随内容演进的手写样式不该依赖人工同步的版本号，
//   因此该豁免删除，壳 CSS 与其余样式表同口径（见下方 WHITELIST 处的说明）。
//
// 用法：
//   node tooling/scripts/check-css-versions.mjs            # 只检查，失败退出 1
//   node tooling/scripts/check-css-versions.mjs --write    # 把 ?v= 自动修正为内容哈希并落盘
//   node tooling/scripts/check-css-versions.mjs --explain  # 打印规则与白名单来源
// 退出码：0 = 全部合规；1 = 有缺失 / 不匹配 / 目标文件不存在。

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const PUBLIC = path.join(ROOT, "public");
const WRITE = process.argv.includes("--write");
const EXPLAIN = process.argv.includes("--explain");

// 语义化版本号豁免：key 是 URL 路径（不含 query），value 是豁免理由。
// 语义化版本号豁免表：key 是 URL 路径（不含 query），value 是豁免理由。
// 当前为空 —— 见下方 2026-12-06 的删除说明。
//
// 2026-12-06：原来唯一一条豁免 `/shell/mobile-shell.css` 已删除。理由：
// 壳 CSS 用 `?v=0.6.0` 跟随 bundle 的 VERSION 常量，而 VERSION 自 2026-11-30 拆成
// ESM 模块后没再动过，壳 CSS 却改了三次（含 12-02 令牌化那批 962 处替换）。内容变了、
// 缓存键没变，部署之后手机仍命中旧样式 —— 「修了但手机没变」的观感就是这么来的。
// 一份要随内容演进的手写样式，没有理由让它相信一个人工同步的版本号。
const WHITELIST = {};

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
    else if (e.name.toLowerCase().endsWith(".html")) out.push(p);
  }
  return out;
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index && i < text.length; i++) if (text.charCodeAt(i) === 10) line++;
  return line;
}

/** 把 href 拆成 pathname + 参数表，保留参数顺序。 */
function parseHref(href) {
  const hashAt = href.indexOf("#");
  const noHash = hashAt >= 0 ? href.slice(0, hashAt) : href;
  const qAt = noHash.indexOf("?");
  const pathname = qAt >= 0 ? noHash.slice(0, qAt) : noHash;
  const query = qAt >= 0 ? noHash.slice(qAt + 1) : "";
  const params = [];
  for (const seg of query.split("&")) {
    if (seg === "") continue;
    const eq = seg.indexOf("=");
    params.push(eq >= 0 ? { k: seg.slice(0, eq), v: seg.slice(eq + 1) } : { k: seg, v: null });
  }
  return { pathname, params, hash: hashAt >= 0 ? href.slice(hashAt) : "" };
}

function serializeHref(pathname, params, hash) {
  const q = params.map((p) => (p.v === null ? p.k : `${p.k}=${p.v}`)).join("&");
  return pathname + (q ? `?${q}` : "") + hash;
}

/** 目标文件的绝对路径；外部 URL 返回 null。 */
function resolveFile(pageAbs, pathname) {
  if (/^[a-z]+:/i.test(pathname) || pathname.startsWith("//")) return null;
  return pathname.startsWith("/")
    ? path.join(PUBLIC, pathname.slice(1))
    : path.resolve(path.dirname(pageAbs), pathname);
}

// 哈希口径必须与 tooling/l0/boot-line.mjs 完全一致：先按 utf8 解码、把 CRLF
// 归一成 LF，再算 sha256。若这里直接哈希原始字节，Windows（工作树 CRLF）算出的
// 值与 Linux（检出 LF）算出的值必然不同 —— 同一条 CSS 会得到两个 ?v=，在
// Windows 上跑一次 --write 写进去的哈希，到 CI 上就是满屏假红。
// 归一化后两侧永远对同一个值，?v= 才是跨平台的。
function contentHash(absFile) {
  const text = fs.readFileSync(absFile, "utf8").replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 8);
}

if (EXPLAIN) {
  console.log("[check-css-versions] 规则：本地 <link rel=stylesheet> 的 ?v= 必须等于目标文件 sha256 前 8 位。");
  console.log("  修复：node tooling/scripts/check-css-versions.mjs --write");
  console.log("  语义化版本豁免（逐条）：");
  for (const [k, v] of Object.entries(WHITELIST)) console.log(`    ${k} — ${v}`);
  console.log("");
}

const pages = walk(PUBLIC);
const problems = [];
const fixes = []; // {pageAbs, from, to} 供 --write 使用
let links = 0;
let hashed = 0;
let whitelisted = 0;

for (const pageAbs of pages) {
  const rel = path.relative(ROOT, pageAbs).replace(/\\/g, "/");
  const html = fs.readFileSync(pageAbs, "utf8");
  const tagRe = /<link\b[^>]*>/gi;
  for (const m of html.matchAll(tagRe)) {
    const tag = m[0];
    if (!/\brel\s*=\s*["']?stylesheet["']?/i.test(tag)) continue;
    const hrefM = /\bhref\s*=\s*["']([^"']*)["']/i.exec(tag);
    if (!hrefM) continue;
    const href = hrefM[1];
    const absFile = resolveFile(pageAbs, parseHref(href).pathname);
    if (absFile === null) continue; // CDN / 外部
    links++;
    const line = lineOf(html, m.index);
    const where = `${rel}:${line}`;

    if (!fs.existsSync(absFile)) {
      problems.push(`${where}  目标 CSS 不存在：${parseHref(href).pathname}（${path.relative(ROOT, absFile).replace(/\\/g, "/")}）`);
      continue;
    }

    const { pathname, params, hash } = parseHref(href);
    const vParam = params.find((p) => p.k === "v");
    const actualV = vParam ? vParam.v : null;
    const isWhitelisted = Object.prototype.hasOwnProperty.call(WHITELIST, pathname);

    if (isWhitelisted) {
      whitelisted++;
      if (!vParam || actualV === null || actualV === "") {
        problems.push(`${where}  白名单文件缺 ?v=（语义化版本也要写）：${pathname}`);
      }
      continue;
    }

    const expected = contentHash(absFile);
    hashed++;

    if (!vParam || actualV === null || actualV === "") {
      problems.push(`${where}  缺少 ?v=（期望 ${expected} / 实际 无 / ${path.relative(ROOT, absFile).replace(/\\/g, "/")}）`);
      if (WRITE) {
        const next = params.some((p) => p.k === "v")
          ? params.map((p) => (p.k === "v" ? { k: "v", v: expected } : p))
          : [...params, { k: "v", v: expected }];
        fixes.push({ pageAbs, oldHref: href, newHref: serializeHref(pathname, next, hash), where });
      }
      continue;
    }

    if (actualV !== expected) {
      problems.push(`${where}  ?v 不匹配（期望 ${expected} / 实际 ${actualV} / ${path.relative(ROOT, absFile).replace(/\\/g, "/")}）`);
      if (WRITE) {
        const next = params.map((p) => (p.k === "v" ? { k: "v", v: expected } : p));
        fixes.push({ pageAbs, oldHref: href, newHref: serializeHref(pathname, next, hash), where });
      }
    }
  }
}

console.log(
  `[check-css-versions] 扫描 ${pages.length} 个页面 · ${links} 条本地样式外链 · 哈希校验 ${hashed} · 语义化豁免 ${whitelisted}`,
);

if (WRITE && fixes.length) {
  // 按页面分组，从后往前替换，避免偏移漂移。
  const byPage = new Map();
  for (const f of fixes) {
    if (!byPage.has(f.pageAbs)) byPage.set(f.pageAbs, []);
    byPage.get(f.pageAbs).push(f);
  }
  let written = 0;
  for (const [pageAbs, list] of byPage) {
    let html = fs.readFileSync(pageAbs, "utf8");
    // 用 href 原文定位并替换（href 在该页面内唯一性足够；同名多标签值相同，可整体 replaceAll）。
    for (const f of list) {
      const needle = `href="${f.oldHref}"`;
      if (!html.includes(needle)) {
        const alt = `href='${f.oldHref}'`;
        if (html.includes(alt)) html = html.split(alt).join(`href='${f.newHref}'`);
      } else {
        html = html.split(needle).join(`href="${f.newHref}"`);
      }
      written++;
    }
    fs.writeFileSync(pageAbs, html, "utf8");
  }
  console.log(`[check-css-versions] --write 已修正 ${written} 处 ?v=（${byPage.size} 个页面）`);
  process.exit(0);
}

if (problems.length) {
  console.log("");
  for (const p of problems) console.log("  ✗ " + p);
  console.log(`[check-css-versions] FAIL：${problems.length} 处不合规。跑 --write 自动把 ?v= 修正为内容哈希。`);
  process.exit(1);
}

console.log("[check-css-versions] 通过：所有本地样式外链的 ?v= 都是内容哈希 ✓");
