#!/usr/bin/env node
// tooling/l0/build.mjs — L0a-2: the boot-manifest generator, and the only entry allowed to write
// public/index.html and tooling/l0/scripts.json.
//
// Why this lives apart from tooling/l0/manifest.mjs: that module is pinned by a structural lock to expose no
// write API (the lock proves the read side stays free of side effects), so every disk write belongs
// here. This file only reads, plans and writes; parseScriptTags / planVersions / render come from
// manifest.mjs, and the boot-line renderer/hasher comes from boot-line.mjs (shared with the
// production index generator, tooling/l0/prod-index.mjs — delegated by `--minify`).
//
// Rules (owner decision, 2026-11-14):
//   1) `?v=` is the content hash (first 8 hex of sha256). Rerun after touching any public/** script;
//      wrangler [build] already calls --write, so deployment heals it automatically.
//   2) `--check` is an offline tool and stays out of run-regression: it would fight every business
//      change.
//
// Two shapes, told apart by the presence of the boot line in index.html:
//   · legacy shape (125 tags): --write does a value-level `?v=` surgery (the α1 behaviour).
//   · boot shape (107 external tags collapsed into one bootstrap line): the manifest in
//     tooling/l0/scripts.json is the source of truth. An item may carry `w` (load-order archaeology,
//     stripped when rendering), and the boot line is generated from the manifest — adding a script
//     means editing scripts.json, the source, never the generated line.
//
// Modes:
//   node tooling/l0/build.mjs            # read-only report (drift details included)
//   node tooling/l0/build.mjs --check    # drift → exit 1 (release gate)
//   node tooling/l0/build.mjs --write    # write (per-shape semantics; idempotent: no drift, no write)
//   node tooling/l0/build.mjs --adopt    # one-shot migration: legacy shape → boot shape
//   node tooling/l0/build.mjs --minify --write|--check
//                                        # production mode (delegates to prod-index.mjs): render
//                                        # <prod-root>/public/index.html from the dev index, but hash
//                                        # every emitted artifact from the minified overlay written by
//                                        # tooling/l0/prod.mjs. The dev index is never touched;
//                                        # `public/` stays the dev product.
// Common flag: --root DIR (defaults to the repo root; tests point it at a synthetic fixture).
//              --prod-root DIR (production overlay root; defaults to <root>/build/prod).
// Exit codes: 0 = fine or already current; 1 = missing file (fail-closed) / drift under --check /
// corrupt manifest.
//
// Bootstrap-loader invariant (ships only after a real-window check):
//   the loader lives in tooling/boot.ts (createElement + async=false + appendChild: manifest
//   order is preserved for all local entries); CDN entries stay truly async. The open tag never
//   DOMContentLoaded timing, same defer semantics for modules). The emitted open tag never contains
//   the literal `</script` (the string is assembled as '</'+'script>'), so the inline body cannot be
//   terminated early.
import fs from "node:fs";
import { scanToolPages, catalogState, placeCatalog } from "./tool-pages.mjs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseScriptTags, planVersions, render, stripComments } from "./manifest.mjs";
// Boot-line rendering/hashing and the 2026-12-16 two-layer split (`"d": 1`) live in
// boot-line.mjs, shared with prod-index.mjs, so `?v=` and order semantics cannot fork.
import { BOOT_MARK, bootSpan, deferredSpan, applyIndexScripts, renderIndexScripts, reportLayerDrift } from "./boot-line.mjs";
import { renderChatTypographyFromDisk, settleTypography } from "./chat-typography.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));

/**
 * Extract the external-script manifest from a legacy html. HTML comments sitting immediately above a
 * tag are that tag's load-order notes and become its `w`.
 */
function extractManifest(html, warn) {
  const { entries } = parseScriptTags(html);
  const ext = entries.filter((e) => e.kind !== "inline");
  if (ext.length === 0) return null;
  const out = [];
  let cursor = ext[0].offset;
  for (let i = 0; i < ext.length; i++) {
    const e = ext[i];
    // Only the gap between the previous tag's end and this tag belongs to this tag.
    const gap = html.slice(cursor, e.offset);
    const whys = [];
    for (const m of gap.matchAll(/<!--([\s\S]*?)-->/g)) {
      const t = m[1].replace(/\s+/g, " ").trim();
      if (t) whys.push(t);
    }
    const item = { s: e.srcPath };
    const q = e.src.indexOf("?");
    const base = q < 0 ? e.src : e.src.slice(0, q);
    item.s = base;
    if (e.kind === "cdn") {
      item.c = "cdn";
      const x = /integrity\s*=\s*"([^"]*)"/i.exec(e.attrs);
      const o = /crossorigin\s*=\s*("([^"]*)"|'([^']*)')/i.exec(e.attrs);
      if (x) item.x = x[1];
      if (o) item.o = o[2] ?? o[3];
    } else if (e.kind === "module") item.c = "module";
    else if (base === "/config.js") item.c = "route";
    else item.c = "classic";
    // `role` / `provide` / `inject` are manifest metadata for the runtime plugin graph (added
    // 2026-12-04). They never reach the boot line: toRenderItems() rebuilds every item from a
    // whitelist (s+v/t, s/x/o for cdn, s for route), and this assignment writes `w` alone — `item`
    // was constructed field by field above, never spread, so no other field can be carried in.
    if (whys.length) item.w = whys.join(" ");
    out.push(item);
    cursor = html.indexOf("</script", e.offset) + "</script".length;
  }
  if (warn) {
    // Conservative: comments after the block and before the next inline script follow no tag, so
    // they stay where they are and are only reported.
    const tail = html.slice(cursor, (() => {
      const nextInline = parseScriptTags(html).entries.find((x) => x.kind === "inline" && x.offset > cursor);
      return nextInline ? nextInline.offset : html.length;
    })());
    for (const m of tail.matchAll(/<!--([\s\S]*?)-->/g)) {
      const t = m[1].replace(/\s+/g, " ").trim();
      if (t) warn.push(t.slice(0, 60));
    }
  }
  return out;
}

async function main() {
  const argv = process.argv.slice(2);
  const flag = (name) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : null; };
  const has = (name) => argv.includes(name);
  // Tests point --root at a synthetic fixture (it must contain public/index.html); the default is
  // the repo root, one level above tooling/l0/.
  const ROOT = path.resolve(flag("--root") || path.resolve(HERE, "../.."));
  // Production mode is its own generator (tooling/l0/prod-index.mjs): same command line, but it
  // writes ONLY <prodRoot>/public/index.html and hashes the minified overlay for `?v=`. Delegating
  // keeps this file focused on the committed dev index (and inside its ≤300-line unit cap), while
  // the shared renderer in boot-line.mjs keeps both modes on the same hash/render semantics.
  if (has("--minify")) {
    if (has("--adopt")) {
      console.log("[tooling/l0/build] ✗ --adopt 是开发形态的一次性迁移，不能与 --minify 同用");
      process.exit(1);
    }
    const { run } = await import("./prod-index.mjs");
    await run({
      root: ROOT,
      prodRoot: path.resolve(flag("--prod-root") || path.join(ROOT, "build", "prod")),
      write: has("--write"),
      check: has("--check"),
    });
    return;
  }
  const HTML_PATH = path.join(ROOT, "public", "index.html");
  // The manifest follows --root as well: the repo's tooling/l0/scripts.json by default, the fixture's own
  // tooling/l0/ directory under test.
  const SCRIPTS_JSON = path.join(ROOT, "tooling", "l0", "scripts.json");
  const typographyRender = renderChatTypographyFromDisk(path.resolve(HERE, "..", ".."));
  const html = fs.readFileSync(HTML_PATH, "utf8");
  const isBootEra = html.includes(BOOT_MARK);

  // adopt: one-shot migration, legacy shape only.
  if (has("--adopt")) {
    if (isBootEra) {
      console.log("[tooling/l0/build] 已是 boot 形态，--adopt 无事可做（幂等）");
      return;
    }
    const warns = [];
    const manifest = extractManifest(html, warns);
    if (!manifest) {
      console.log("[tooling/l0/build] ✗ 没有外链标签可收敛（清单为空）");
      process.exit(1);
    }
    const scripts = renderIndexScripts(manifest, ROOT); // A missing file fails closed here.
    const { entries } = parseScriptTags(html);
    const ext = entries.filter((e) => e.kind !== "inline");
    const spanStart = ext[0].offset;
    const spanEnd = html.indexOf("</script", ext[ext.length - 1].offset) + "</script>".length;
    const out0 = html.slice(0, spanStart) + scripts.bootLine + html.slice(spanEnd);
    // The deferred layer follows the boot line immediately; the empty-manifest form is still one
    // generated line, so the next run rewrites it in place instead of inserting/removing.
    const at = spanStart + scripts.bootLine.length;
    const out = out0.slice(0, at) + "\n" + scripts.deferredLine + out0.slice(at);
    if (parseScriptTags(out).entries.length !== entries.length - ext.length + 2) {
      console.log("[tooling/l0/build] ✗ 收敛后标签数不对（解析器与替换区间不同源），拒绝落盘");
      process.exit(1);
    }
    fs.writeFileSync(SCRIPTS_JSON, JSON.stringify({ version: 1, note: "加载清单唯一真源：顺序即执行顺序；w=加载顺序注解（boot 行渲染时剥掉）；d=1 进延迟层（壳/首屏不执行，打开对应 UI 时由 deferredBoot 全局按清单顺序加载）。加脚本=在此追加一项，再跑 --write。", scripts: manifest }, null, 2) + "\n", "utf8");
    fs.writeFileSync(HTML_PATH, out, "utf8");
    // Idempotence: re-rendering must reproduce the written lines byte for byte.
    const again = renderIndexScripts(manifest, ROOT);
    if (again.bootLine !== scripts.bootLine || again.deferredLine !== scripts.deferredLine) {
      console.log("[tooling/l0/build] ✗ boot/延迟行不幂等（清单渲染与写入不同源），已落盘请先修");
      process.exit(1);
    }
    console.log(`[tooling/l0/build] --adopt 完成：${manifest.length} 个外链标签 → boot ${scripts.criticalCount} 项 + 延迟 ${scripts.deferredCount} 项（清单真源 tooling/l0/scripts.json，含 ${manifest.filter((m) => m.w).length} 条顺序注解）`);
    for (const w of warns) console.log(`  ⚠ 块尾游离注释（未跟随任何标签，留在原位）：${w}`);
    return;
  }

  // boot shape: manifest → boot line + deferred line.
  if (isBootEra) {
    const base = JSON.parse(fs.readFileSync(SCRIPTS_JSON, "utf8"));
    const manifest = base.scripts;
    if (!Array.isArray(manifest) || manifest.length === 0) {
      console.log("[tooling/l0/build] ✗ tooling/l0/scripts.json 损坏（缺 scripts 数组）");
      process.exit(1);
    }
    const fresh = renderIndexScripts(manifest, ROOT);
    const span = bootSpan(html);
    const current = html.slice(span[0], span[1]);
    const curItems = JSON.parse(/var m=(\[[\s\S]*?\]);/.exec(current)[1]);
    // The deferred line is part of the generated page; a missing one is drift (deferred modules
    // silently falling back into the critical layer would otherwise undo the split without a red).
    const dspan = deferredSpan(html);
    const currentDeferred = dspan ? html.slice(dspan[0], dspan[1]) : "";
    const curDeferredItems = dspan ? JSON.parse(/var d=(\[[\s\S]*?\]);/.exec(currentDeferred)[1]) : [];
    // 整行逐字比较：加载器代码升级也算 drift（旧实现只比清单，boot.ts 的加载器升级会被零写入吞掉）。
    const drift = fresh.bootLine !== current || fresh.deferredLine !== currentDeferred;
    const typo = typographyRender(html);
    const typoDrift = typo.changed;
    const pages = scanToolPages(ROOT, (msg) => { console.error(`[tooling/l0/build] ✗ ${msg}`); process.exit(1); });
    const cat = catalogState(html, pages);
    const catalogDrift = cat.drift;
    const st = (d) => (d ? "需更新" : "已是最新");
    console.log(`[tooling/l0/build] boot 形态：${fresh.criticalCount} 关键 + ${fresh.deferredCount} 延迟 · boot ${st(drift)} · 排版 ${st(typoDrift)} · 工具页 ${pages.length} 个 · 目录 ${st(catalogDrift)}`);
    if (has("--write")) {
      if (!drift && !typoDrift && !catalogDrift) {
        console.log("[tooling/l0/build] 已是最新，零写入（幂等）");
        return;
      }
      // Catalog sits right before the boot line so the renderer reads it synchronously (no fetch).
      const staged = catalogDrift ? placeCatalog(html, cat.fresh, cat.span, span[0]) : html;
      const withBoot = applyIndexScripts(staged, fresh.bootLine, fresh.deferredLine);
      fs.writeFileSync(HTML_PATH, settleTypography(withBoot, typo, typographyRender), "utf8");
      // Idempotence: re-rendering must reproduce the written lines byte for byte.
      const again = renderIndexScripts(manifest, ROOT);
      if (again.bootLine !== fresh.bootLine || again.deferredLine !== fresh.deferredLine) {
        console.log("[tooling/l0/build] ✗ boot/延迟行不幂等（清单渲染与写入不同源），已落盘请先修");
        process.exit(1);
      }
      console.log(`[tooling/l0/build] 已写入 boot 行（${fresh.criticalCount} 项）+ 延迟行（${fresh.deferredCount} 项）+ 排版段 + 工具页目录 ${pages.length} 个，幂等自检通过`);
      return;
    }
    if (has("--check")) {
      if (drift || typoDrift || catalogDrift) {
        // 三类漂移分别点名。原来 catalogDrift 单独一个 if 永远进不去（上一个 if 已 exit）。
        if (typoDrift) console.log("  ✗ 排版段与权威不一致：跑 --write 重新生成（见 chat-typography.mjs）");
        if (catalogDrift) console.log(`  ✗ 工具页目录块与 public/tools/*/tool.json 不一致（${pages.length} 个页面）`);
        if (!dspan) console.log("  ✗ 页面缺延迟层生成行（l0-deferred-v1）：跑 --write 重新生成");
        reportLayerDrift("boot ", curItems, fresh.bootItems);
        reportLayerDrift("延迟 ", curDeferredItems, fresh.deferredItems);
        process.exit(1);
      }
      console.log("[tooling/l0/build] --check 通过：boot 行、延迟行、排版段、工具页目录与磁盘内容一致");
      return;
    }
    console.log("[tooling/l0/build] 只读完成（--check 报漂移 / --write 落盘）");
    return;
  }

  // legacy shape: value-level `?v=` surgery, kept for checkouts that predate the boot convergence.
  const plan = planVersions(html, { root: ROOT });
  const s = plan.stats;
  if (plan.unresolved.length) {
    console.log(`[tooling/l0/build] ✗ ${plan.unresolved.length} 个本地脚本落不了盘也不在路由白名单（fail-closed）：`);
    for (const u of plan.unresolved) console.log(`  ✗ ${u.srcPath}`);
    process.exit(1);
  }
  console.log(`[tooling/l0/build] 清单 ${s.total} 个标签（本地 ${s.local} / 路由 ${plan.routes.length} / 参与哈希 ${s.hashed}）· 已带 ?v= ${s.withVersion} · 待更新 ${s.updates}`);
  if (has("--write")) {
    if (plan.updates.length === 0) {
      console.log("[tooling/l0/build] 已是最新，零写入（幂等）");
      return;
    }
    const out = render(html, plan.updates);
    if (out === html) {
      console.log("[tooling/l0/build] ✗ 计划非空但 render 无变化：清单与回写不同源，拒绝静默通过");
      process.exit(1);
    }
    fs.writeFileSync(HTML_PATH, out, "utf8");
    for (const u of plan.updates.slice(0, 10)) console.log(`  ~ ${u.srcPath} → ${u.to}`);
    if (plan.updates.length > 10) console.log(`  … 另有 ${plan.updates.length - 10} 处`);
    const again = planVersions(out, { root: ROOT });
    if (again.updates.length !== 0) {
      console.log(`[tooling/l0/build] ✗ 写入后仍有 ${again.updates.length} 处待更新：不幂等，生成器有 bug（已落盘，先修再发）`);
      process.exit(1);
    }
    console.log(`[tooling/l0/build] 已写入 ${path.relative(ROOT, HTML_PATH)}（${plan.updates.length} 处值级替换），幂等自检通过`);
    return;
  }
  if (has("--check")) {
    if (plan.updates.length) {
      console.log(`[tooling/l0/build] ✗ ${plan.updates.length} 处 ?v= 与内容脱钩：`);
      for (const u of plan.updates.slice(0, 10)) console.log(`  ✗ ${u.srcPath} 现值 ≠ 内容哈希（应作 ${u.to}）`);
      if (plan.updates.length > 10) console.log(`  … 另有 ${plan.updates.length - 10} 处`);
      process.exit(1);
    }
    console.log("[tooling/l0/build] --check 通过：全部 ?v= 与内容一致");
    return;
  }
  for (const u of plan.updates.slice(0, 8)) console.log(`  ~ ${u.srcPath} → ${u.to}`);
  if (plan.updates.length > 8) console.log(`  … 另有 ${plan.updates.length - 8} 处`);
  console.log("[tooling/l0/build] 只读完成（旧形态：--write 补 ?v=；收敛 boot 用 --adopt）");
}

// CLI guard (same shape as bundle.mjs / prod.mjs): importable without running the generator; an
// async production delegation that throws reports a red, not an unhandled rejection.
const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch((e) => {
    console.log("[tooling/l0/build] ✗ " + (e && e.message ? e.message : e));
    process.exit(1);
  });
}
