#!/usr/bin/env node
// tooling/l0/dist.mjs — 合成「可直接部署」的一棵树：public/ 的全量资产 + 压缩脚本覆盖层。
//
// 为什么需要它：`tooling/l0/prod.mjs` 生成的是**脚本覆盖层**（211 个 .js + sourcemap），
// 不是完整的站点 —— CSS / 图片 / manifest / 工具页的 HTML 全都还在 public/ 里。
// 而 `wrangler.toml` 的 `[assets] directory = "./public"` 指向的是**未压缩**的开发产物。
// 两者之间缺一个「合并」步骤，于是仓库里明明有一套能省 54% 字节的产线，线上却一直在发
// 4.5MB 原文 —— 手机上 200+ 个脚本同步解析，这就是卡顿的主要来源。
//
// 语义（顺序即正确性）：
//   1) public/** 整棵复制过来（它是 prepare.mjs 物化出来的权威资产树）
//   2) build/prod/public/** 覆盖上去（同路径的 .js / .map 换成压缩版，index.html 换成
//      用压缩后哈希渲染的版本，其余文件不冲突）
//   3) 校验合并结果：压缩层里每个文件都必须存在且字节一致；index.html 必须来自压缩层
//
// 为什么是「复制再覆盖」而不是软链/硬链：wrangler 上传要读真实字节，Windows 上软链还需要
// 额外权限；复制一棵约 90MB 的树在本地是几秒钟的事，换来零平台差异。
//
// 用法：
//   node tooling/l0/dist.mjs            # 合成 build/dist/public（默认）
//   node tooling/l0/dist.mjs --check    # 只校验现有合并树是否与两层一致，不写盘
//   node tooling/l0/dist.mjs --out DIR  # 自定义输出目录
// 退出码：0 = 合并完成（或校验通过）；1 = 前置产物缺失 / 合并后校验不一致。
//
// 部署：`npx wrangler deploy --assets build/dist/public`（或把 wrangler.toml 的 directory 指过来）。
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const PUBLIC = path.join(ROOT, "public");
const PROD = path.join(ROOT, "build", "prod", "public");

const argv = process.argv.slice(2);
const has = (f) => argv.includes(f);
const argVal = (f, dflt) => {
  const i = argv.indexOf(f);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const CHECK = has("--check");
const OUT = path.resolve(ROOT, argVal("--out", path.join("build", "dist", "public")));

const rel = (p) => path.relative(ROOT, p).split(path.sep).join("/");
const die = (msg) => { console.error("[dist] ✗ " + msg); process.exit(1); };

/**
 * 递归列出目录下所有文件的仓库相对路径。符号链接按文件处理（prod 层不产软链，但复制要稳）。
 */
function walk(dir, base = dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); }
  catch (e) { if (e.code === "ENOENT") return out; throw e; }
  for (const e of entries) {
    const abs = path.join(dir, e.name);
    if (e.isDirectory()) walk(abs, base, out);
    else out.push(path.relative(base, abs));
  }
  return out;
}

if (!fs.existsSync(PUBLIC)) die("public/ 不存在：先跑 node tooling/l0/prepare.mjs");
if (!fs.existsSync(PROD)) {
  die("build/prod/public 不存在：先跑 node tooling/l0/prod.mjs --write && node tooling/l0/build.mjs --minify --write");
}

const prodFiles = walk(PROD);
if (prodFiles.length === 0) die("build/prod/public 是空的：压缩层没生成成功");

/**
 * 2026-12-06 的正确性判据，不是「文件数对得上」而是「压缩层的每个字节都进去了」。
 * 只比大小会漏掉「同长度不同内容」这种最难查的漂移。
 */
function sameBytes(a, b) {
  if (!fs.existsSync(b)) return false;
  const A = fs.statSync(a), B = fs.statSync(b);
  if (A.size !== B.size) return false;
  const h = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
  return h(a) === h(b);
}

if (CHECK) {
  const missing = [], drifted = [];
  for (const relPath of prodFiles) {
    const from = path.join(PROD, relPath);
    const to = path.join(OUT, relPath);
    if (!fs.existsSync(to)) missing.push(rel(relPath.changed ?? from));
    else if (!sameBytes(from, to)) drifted.push(rel(from));
  }
  if (missing.length || drifted.length) {
    for (const m of missing.slice(0, 10)) console.error("[dist] ✗ 合并树缺文件：" + m);
    for (const d of drifted.slice(0, 10)) console.error("[dist] ✗ 合并树与压缩层不一致：" + d);
    die(`合并树与两层不一致（缺 ${missing.length} / 漂移 ${drifted.length}）：重跑 node tooling/l0/dist.mjs`);
  }
  console.log(`[dist] --check 通过：合并树 ${prodFiles.length} 个压缩产物全部字节一致 ✓`);
  process.exit(0);
}

// ── 合并：先清空输出目录（避免上次的残留文件被打包上线），再复制两层 ──
fs.rmSync(OUT, { recursive: true, force: true });
fs.mkdirSync(OUT, { recursive: true });

const copyTree = (srcDir, label) => {
  const files = walk(srcDir);
  for (const f of files) {
    const from = path.join(srcDir, f);
    const to = path.join(OUT, f);
    fs.mkdirSync(path.dirname(to), { recursive: true });
    fs.copyFileSync(from, to);
  }
  return files.length;
};

const baseCount = copyTree(PUBLIC, "public");
// 压缩层覆盖：同路径同名直接覆盖（fs.copyFileSync 会截断重写），index.html 也在这里被替换成
// 「?v= 取自压缩字节」的版本 —— 这是让缓存键与真实内容始终一致的关键一步。
const overlayCount = copyTree(PROD, "prod");

// ── 校验：覆盖后的每个压缩层文件都必须字节一致 ──
const bad = [];
for (const f of prodFiles) {
  if (!sameBytes(path.join(PROD, f), path.join(OUT, f))) bad.push(f);
}
if (bad.length) die(`合并后校验失败（${bad.length} 个文件与压缩层不一致）：${bad.slice(0, 5).join(", ")}`);

const sizeOf = (dir) => walk(dir).reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);
const jsSize = (dir) => walk(dir).filter((f) => f.endsWith(".js")).reduce((s, f) => s + fs.statSync(path.join(dir, f)).size, 0);

console.log(
  `[dist] 合并完成 → ${rel(OUT)}（${walk(OUT).length} 个文件）\n` +
  `       public ${baseCount} 个 + 压缩层覆盖 ${overlayCount} 个\n` +
  `       脚本字节 ${(jsSize(PUBLIC) / 1048576).toFixed(2)}MB → ${(jsSize(OUT) / 1048576).toFixed(2)}MB` +
  `（省 ${Math.round((1 - jsSize(OUT) / jsSize(PUBLIC)) * 100)}%）\n` +
  `       整树 ${(sizeOf(OUT) / 1048576).toFixed(1)}MB\n` +
  `       部署：npx wrangler deploy --assets ${rel(OUT)}`,
);
