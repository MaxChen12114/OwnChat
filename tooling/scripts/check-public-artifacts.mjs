#!/usr/bin/env node
// tooling/scripts/check-public-artifacts.mjs — 「public/ 下的 .js 是谁生产的」唯一裁判
//
// 为什么需要它：public/ 里同时住着三种 .js —— TS 发射的产物、bundle 打的产物、以及少数确实不能
// 进构建链的边界文件。前两种都有各自的 --check，第三种却从来只是「恰好在那儿」：没人登记、没人守。
// 结果就是同一个目录里既有「改源重发射」的纪律，也有「直接手改」的暗门，而页面照常工作，暗门永远
// 不会被发现。这个门禁把第三类变成显式清单：public/**/*.js 里任何一份说不出生产者的文件，当场判红。
//
// 合法集合由三张现有真源合成，不另存一份：
//   1) emit.mjs 的 listEmittedArtifacts() —— TS → classic 产物（WIRINGS/CORE_WIRINGS/LIB_WIRINGS），
//      外加固定 URL 的 PLAIN_SOURCES（Service Worker / SW 注册槽位 / 外部页协议胶水）；
//   2) tooling/l0/bundles.json —— 每个 bundle 的产物 public/bundles/<id>/<outfile>，外加它的入口源
//      （mobile-shell 与工具页 bundle 一样，源住在 tooling/bundles/<id>/）；
//   3) tooling/l0/artifacts.json —— 显式边界（worker / 外部契约 / 数据字典 / 上游子树 / 生成物 /
//      第三方发行包），每条必须写 category + reason。
//
// 另外检查 URL 契约（页面 → 产物）：public/**/*.html 里同源 <script src> 与动态 import() 的目标必须
// 真实存在且在上述合法集合里。搬家后忘了改页面、或页面指向一份没登记的脚本，都会在这里响——
// 这正是本次 L3 迁移最容易踩的坑（四条 <script> 合成一条 bundle）。
//
// 用法：node tooling/scripts/check-public-artifacts.mjs
// 退出码：0 = 每份产物都有出处且页面引用全部落地；1 = 出现未登记产物 / 登记项失效 / 页面死引用。
// 依赖：零外部依赖（emit.mjs 只读导入，CLI 有 isCli 守卫）。

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { listEmittedArtifacts } from "../l0/emit.mjs";
import { readRegistry } from "../l0/bundle.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const ARTIFACTS = path.join(ROOT, "tooling", "l0", "artifacts.json");
const JS_EXT = /\.(?:js|mjs)$/;

const die = (msg) => {
  console.log("[check-public-artifacts] ✗ " + msg);
  process.exit(1);
};

const norm = (p) => p.split(path.sep).join("/");

function walk(dir, out = []) {
  let entries;
  try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return out; }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Strip `?v=` and `#fragment`, resolve against the page's own directory. */
function resolveRef(pageRel, ref) {
  const clean = ref.split("#")[0].split("?")[0];
  if (!clean) return null;
  if (/^[a-z]+:/i.test(clean) || clean.startsWith("//")) return null; // absolute URL / CDN
  const abs = clean.startsWith("/")
    ? path.join(ROOT, "public", clean)
    : path.resolve(path.dirname(path.join(ROOT, pageRel)), clean);
  return { abs, rel: norm(path.relative(ROOT, abs)) };
}

/**
 * Pure judgement over an already-collected world. Exported for test/public-artifacts.test.mjs:
 * the fixture supplies its own file list, owners and boundary table, so the rule is pinned
 * without depending on the real repo's 200+ artifacts.
 *
 * @param {{
 *   files: string[],          // repo-relative .js/.mjs paths under public/
 *   exists?: (rel: string) => boolean,
 *   emitted: string[],        // repo-relative paths owned by emit.mjs
 *   bundles: {artifacts: string[], entries: string[]},
 *   boundaries: {path?: string, dir?: string, category: string, optional?: boolean, producedBy?: string|null, reason?: string}[],
 *   categories?: Record<string,string>,
 *   pages?: {page: string, refs: string[]}[],
 *   runtimeRoutes?: string[], // repo-relative stand-ins for URLs the server generates (e.g. public/config.js)
 * }} world
 */
export function checkArtifacts(world) {
  const errors = [];
  const exists = world.exists || (() => true);
  const categories = world.categories || {};
  const emitted = new Map();
  for (const p of world.emitted) emitted.set(p, "ts-emit");
  const bundleArtifacts = new Map();
  for (const p of world.bundles.artifacts) bundleArtifacts.set(p, "bundle-artifact");
  const bundleEntries = new Map();
  for (const p of world.bundles.entries) bundleEntries.set(p, "bundle-entry");
  const boundaries = new Map();
  const boundaryDirs = [];
  for (const b of world.boundaries) {
    const hasPath = typeof b.path === "string" && b.path !== "";
    const hasDir = typeof b.dir === "string" && b.dir !== "";
    if (hasPath === hasDir) {
      errors.push("artifacts.json 的边界必须二选一：path 或 dir（" + JSON.stringify(b) + "）");
      continue;
    }
    if (!Object.prototype.hasOwnProperty.call(categories, b.category)) {
      errors.push("边界 " + (b.path || b.dir) + " 的 category 未在 categories 表里声明：" + String(b.category));
    }
    if (typeof b.reason !== "string" || b.reason.trim() === "") {
      errors.push("边界 " + (b.path || b.dir) + " 缺 reason（不写清为什么不进 bundle，就不算显式边界）");
    }
    if (b.producedBy !== undefined && b.producedBy !== null) {
      if (typeof b.producedBy !== "string" || !exists(b.producedBy)) {
        errors.push("边界 " + (b.path || b.dir) + " 的 producedBy 指向不存在的文件：" + String(b.producedBy));
      }
    }
    if (hasDir) {
      if (!b.dir.endsWith("/")) {
        errors.push("目录边界必须以 / 结尾：" + b.dir);
        continue;
      }
      boundaryDirs.push({ dir: b.dir, category: b.category, optional: b.optional === true });
      continue;
    }
    if (boundaries.has(b.path)) errors.push("边界重复登记：" + b.path);
    boundaries.set(b.path, b);
  }

  /** path → owner kind; exactly one owner is allowed (two producers = ambiguous truth). */
  const owner = new Map();
  const owners = [
    [emitted, "ts-emit"],
    [bundleArtifacts, "bundle-artifact"],
    [bundleEntries, "bundle-entry"],
    [boundaries, "boundary"],
  ];
  for (const pair of owners) {
    const map = pair[0];
    const kind = pair[1];
    for (const p of map.keys()) {
      if (owner.has(p)) errors.push("产物有两个出处：" + p + "（" + owner.get(p) + " 与 " + kind + "）");
      else owner.set(p, kind);
    }
  }

  const counts = {};
  const unknown = [];
  for (const rel of world.files) {
    let kind = owner.get(rel);
    if (!kind) {
      for (const d of boundaryDirs) {
        if (rel.startsWith(d.dir)) { kind = "boundary-dir"; break; }
      }
    }
    if (!kind) { unknown.push(rel); continue; }
    counts[kind] = (counts[kind] || 0) + 1;
  }
  for (const rel of unknown) {
    errors.push("未登记的 .js 产物：" + rel + "（要么迁进 bundle 并把 <script src> 指向产物，要么在 tooling/l0/artifacts.json 登记边界与理由）");
  }

  // Registered-but-absent: a boundary that no longer exists is a stale exemption, not a pass.
  for (const [rel, b] of boundaries) {
    if (b.optional) continue;
    if (!exists(rel)) errors.push("边界登记指向不存在的文件：" + rel);
  }
  for (const d of boundaryDirs) {
    if (d.optional) continue;
    if (!exists(d.dir)) errors.push("目录边界登记指向不存在的目录：" + d.dir);
  }
  for (const rel of bundleArtifacts.keys()) {
    if (!exists(rel)) errors.push("bundles.json 声明的产物不存在：" + rel + "（跑 node tooling/l0/bundle.mjs --write）");
  }
  for (const rel of bundleEntries.keys()) {
    if (!exists(rel)) errors.push("bundles.json 声明的入口源不存在：" + rel);
  }
  for (const rel of emitted.keys()) {
    if (!exists(rel)) errors.push("emit 登记表声明的产物不存在：" + rel + "（跑 node tooling/l0/emit.mjs --write）");
  }

  // Page → artifact URL contract.
  const runtime = new Set(world.runtimeRoutes || []);
  let refsChecked = 0;
  for (const page of world.pages || []) {
    for (const ref of page.refs) {
      if (runtime.has(ref)) continue; // URL the server generates at request time (e.g. /config.js)
      refsChecked++;
      if (!exists(ref)) {
        errors.push(page.page + " 引用的脚本不存在：" + ref);
        continue;
      }
      let owned = owner.has(ref);
      if (!owned) for (const d of boundaryDirs) if (ref.startsWith(d.dir)) { owned = true; break; }
      if (!owned) {
        errors.push(page.page + " 引用的脚本不在合法集合里：" + ref + "（产物必须有出处）");
      }
    }
  }

  return { errors, counts, unknown, refsChecked };
}

// ─────────────────────────── CLI wiring ───────────────────────────

function loadWorld() {
  let reg;
  try { reg = JSON.parse(fs.readFileSync(ARTIFACTS, "utf8")); }
  catch (e) { die("artifacts.json 读不懂：" + e.message); }
  if (!reg || !Array.isArray(reg.boundaries)) die("artifacts.json 损坏（缺 boundaries 数组）");

  const bundleRegistry = readRegistry();
  const bundleArtifacts = [];
  const bundleEntries = [];
  for (const b of bundleRegistry.bundles) {
    const outName = path.basename(b.outfile || path.basename(b.entry));
    bundleArtifacts.push(norm(path.join("public", "bundles", b.id, outName)));
    bundleEntries.push(norm(path.normalize(b.entry)));
  }

  const publicDir = path.join(ROOT, "public");
  const all = walk(publicDir);
  const files = all.filter((f) => JS_EXT.test(f)).map((f) => norm(path.relative(ROOT, f))).sort();

  // Page → script refs: static <script src> plus dynamic import('<literal>') in inline module code.
  const pages = [];
  for (const html of all.filter((f) => f.endsWith(".html"))) {
    const rel = norm(path.relative(ROOT, html));
    const src = fs.readFileSync(html, "utf8");
    const refs = [];
    for (const m of src.matchAll(/<script\b[^>]*\bsrc\s*=\s*["']([^"']+)["']/gi)) {
      const r = resolveRef(rel, m[1]);
      if (r) refs.push(r.rel);
    }
    for (const m of src.matchAll(/\bimport\(\s*["']([^"']+\.m?js)(?:[?#][^"']*)?["']\s*\)/g)) {
      const r = resolveRef(rel, m[1]);
      if (r) refs.push(r.rel);
    }
    if (refs.length) pages.push({ page: rel, refs: refs });
  }

  // 运行期由服务端生成的路由（没有仓内文件）写成 URL，门禁按 URL 对应的仓内位置比对。
  const runtimeRoutes = (Array.isArray(reg.runtimeRoutes) ? reg.runtimeRoutes : []).map((r) => {
    if (!r || typeof r.path !== "string" || r.path.charAt(0) !== "/") {
      die("runtimeRoutes 每条都要有以 / 开头的 path：" + JSON.stringify(r));
    }
    if (typeof r.reason !== "string" || r.reason.trim() === "") die("runtimeRoutes 的 " + r.path + " 缺 reason");
    return norm(path.join("public", r.path));
  });

  return {
    files,
    exists: (rel) => fs.existsSync(path.join(ROOT, rel)),
    emitted: listEmittedArtifacts(),
    bundles: { artifacts: bundleArtifacts, entries: bundleEntries },
    boundaries: reg.boundaries,
    categories: reg.categories || {},
    pages,
    runtimeRoutes,
  };
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  const world = loadWorld();
  const { errors, counts, unknown, refsChecked } = checkArtifacts(world);

  const label = {
    "ts-emit": "TS 发射产物",
    "bundle-artifact": "bundle 产物",
    "bundle-entry": "bundle 入口源（通常住 tooling/bundles/）",
    boundary: "显式边界",
  };
  console.log("  产物归属：");
  for (const k of Object.keys(label)) console.log("    " + label[k] + "：" + (counts[k] || 0));
  console.log("  边界分类：");
  const byCat = {};
  for (const b of world.boundaries) byCat[b.category] = (byCat[b.category] || 0) + 1;
  for (const k of Object.keys(byCat).sort()) console.log("    " + k + "：" + byCat[k]);
  console.log("  页面脚本引用：" + refsChecked + " 处（" + world.pages.length + " 个页面）");

  if (errors.length) {
    console.log("  ✗ " + errors.length + " 条问题：");
    for (const e of errors) console.log("    - " + e);
    console.log("[check-public-artifacts] ✗ public/ 产物出处不完整（" + unknown.length + " 份未登记）");
    process.exit(1);
  }
  console.log("[check-public-artifacts] 通过：public/ 下 " + world.files.length + " 份 .js 全部有出处，页面引用全部落地 ✓");
}
