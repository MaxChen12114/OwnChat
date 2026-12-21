#!/usr/bin/env node
// tooling/l0/prod-index.mjs — the production index generator: dev index + boot line hashed from the
// minified overlay.
//
// This is build.mjs's `--minify` half, extracted because build.mjs has a hard ≤300-line unit cap (the
// structure lock in test/l0-build.test.mjs) and because the two generators answer different questions:
//
//   · build.mjs        — owns public/index.html. Hashes public/** (dev products).
//   · prod-index.mjs   — owns <prodRoot>/public/index.html only. Hashes the overlay products that
//                        tooling/l0/prod.mjs wrote (build/prod by default), i.e. the bytes that
//                        actually ship in a production deploy.
//
// The two share tooling/l0/boot-line.mjs for rendering and hashing, so `?v=` semantics cannot fork.
// The production index is a pure function of the dev index: same bytes except the boot line (whose
// `?v=` values and possibly item order are the dev page's), so any structural edit to the dev page
// propagates on the next prod build instead of being frozen in an old copy. Nothing here reads the
// previous production index to decide content — only to report drift.
//
// Writes are guarded twice: the destination must be `<prodRoot>/public/index.html`, and prodRoot must
// not be inside `public/` (the generated dev tree is never a production target). Rollback = delete
// build/prod; the dev tree was never touched.
//
// Usage (prefer the documented spellings):
//   node tooling/l0/build.mjs --minify --write   # write <prodRoot>/public/index.html
//   node tooling/l0/build.mjs --minify --check   # drift → exit 1; missing prod index → exit 1
//   node tooling/l0/build.mjs --minify           # read-only report
// Flags handled here: --write / --check; build.mjs adds --root and --prod-root.
import fs from "node:fs";
import path from "node:path";
import { BOOT_MARK, bootSpan, applyIndexScripts, renderIndexScripts } from "./boot-line.mjs";

const PREFIX = "[tooling/l0/build] ";

/**
 * Production overlay inventory (tooling/l0/prod.mjs writes it): the exact set of boot URLs whose
 * bytes live in the minified overlay rather than in `public/`. Reading it — instead of re-deriving
 * the registry here — keeps this module free of an emit.mjs dependency while staying fail-closed: an
 * emitted artifact that never shows up in the overlay is exactly the "prod build forgot a file" bug,
 * and it must be red rather than silently hashed from the dev tree.
 */
export function readProdArtifactSet(prodRoot, root) {
  const file = path.join(prodRoot, "prod-manifest.json");
  const shown = path.relative(root, file) || file;
  if (!fs.existsSync(file)) throw new Error("生产覆盖层清单缺失：" + shown + "（先跑 node tooling/l0/prod.mjs --write）");
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error("生产覆盖层清单读不懂（" + shown + "）：" + (e && e.message ? e.message : e));
  }
  if (!raw || raw.version !== 1 || !Array.isArray(raw.artifacts)) {
    throw new Error("生产覆盖层清单形态不对（需 version:1 + artifacts 数组）");
  }
  return new Set(raw.artifacts.map((a) => a.rel));
}

/**
 * Boot item → absolute file whose bytes will be served. Minified artifacts come from the overlay and
 * must exist; everything else (boundary scripts, bundles, module entry) ships as the dev file, so
 * `public/` is the same bytes.
 */
export function makeHashResolver(prodRoot, root) {
  const artifacts = readProdArtifactSet(prodRoot, root);
  return (src) => {
    const rel = src.replace(/^\//, "").split("?")[0];
    if (artifacts.has("public/" + rel)) {
      const abs = path.join(prodRoot, "public", ...rel.split("/"));
      if (!fs.existsSync(abs)) throw new Error("生产压缩产物缺失：" + path.relative(root, abs) + "（先跑 node tooling/l0/prod.mjs --write）");
      return abs;
    }
    return path.join(root, "public", ...rel.split("/"));
  };
}

/**
 * The whole production world in memory: render items, the boot line, the desired index bytes, and
 * drift against the existing prod index. Throws (fail-closed) on a missing overlay manifest/product
 * or a dev index without a boot line.
 */
export function planProdBootIndex({ templateHtml, manifest, root, prodRoot, currentHtml }) {
  // Same two-layer renderer as the dev generator: both lines hash from the minified overlay, and the
  // deferred line is carried over verbatim except for its `?v=` values.
  const scripts = renderIndexScripts(manifest, root, makeHashResolver(prodRoot, root));
  const span = bootSpan(templateHtml);
  if (!span) throw new Error("开发索引里没有 boot 行（缺 " + BOOT_MARK + "）：生产索引无从派生");
  const desired = applyIndexScripts(templateHtml, scripts.bootLine, scripts.deferredLine);
  const pSpan = currentHtml === null ? null : bootSpan(currentHtml);
  const prodItems = pSpan ? JSON.parse(/var m=(\[[\s\S]*?\]);/.exec(currentHtml.slice(pSpan[0], pSpan[1]))[1]) : null;
  return { items: scripts.bootItems, desired, prodItems, drift: currentHtml === null || currentHtml !== desired };
}

/** CLI entry (called by build.mjs; also usable directly for debugging). Returns nothing; red exits 1. */
export function run({ root, prodRoot, write, check }) {
  const devHtmlPath = path.join(root, "public", "index.html");
  const prodDir = path.join(prodRoot, "public");
  const prodHtmlPath = path.join(prodDir, "index.html");
  const publicRoot = path.resolve(path.join(root, "public"));
  if (path.resolve(prodRoot) === publicRoot || path.resolve(prodRoot).startsWith(publicRoot + path.sep)) {
    console.log(PREFIX + "✗ --prod-root 不能指向 public/：开发产物一个字节都不许被生产通道改写");
    process.exit(1);
  }
  const devHtml = fs.readFileSync(devHtmlPath, "utf8");
  const manifest = JSON.parse(fs.readFileSync(path.join(root, "tooling", "l0", "scripts.json"), "utf8")).scripts;
  if (!Array.isArray(manifest) || manifest.length === 0) {
    console.log(PREFIX + "✗ tooling/l0/scripts.json 损坏（缺 scripts 数组）");
    process.exit(1);
  }
  const currentHtml = fs.existsSync(prodHtmlPath) ? fs.readFileSync(prodHtmlPath, "utf8") : null;
  let plan;
  try {
    plan = planProdBootIndex({ templateHtml: devHtml, manifest, root, prodRoot, currentHtml });
  } catch (e) {
    console.log(PREFIX + "✗ " + (e && e.message ? e.message : e));
    process.exit(1);
  }
  const st = (d) => (d ? "需更新" : "已是最新");
  console.log(
    PREFIX + "生产形态：" + manifest.length + " 项 · boot " + st(plan.drift) +
      " · 哈希基准 " + (path.relative(root, prodRoot) || ".").split(path.sep).join("/") + "/public",
  );

  if (write) {
    if (!plan.drift) {
      console.log(PREFIX + "已是最新，零写入（幂等）");
      return;
    }
    fs.mkdirSync(prodDir, { recursive: true });
    fs.writeFileSync(prodHtmlPath, plan.desired, "utf8");
    // Idempotence: re-planning must reproduce the written bytes (deterministic hash + renderer).
    const again = planProdBootIndex({ templateHtml: devHtml, manifest, root, prodRoot, currentHtml: plan.desired });
    if (again.desired !== plan.desired) {
      console.log(PREFIX + "✗ 生产索引不幂等（计划的字节与重算不一致），已落盘请先修");
      process.exit(1);
    }
    console.log(PREFIX + "已写入生产 boot 行（清单 " + manifest.length + " 项）→ " + path.relative(root, prodHtmlPath).split(path.sep).join("/") + "，幂等自检通过");
    return;
  }

  if (check) {
    if (currentHtml === null) {
      console.log(PREFIX + "✗ 生产索引不存在：" + path.relative(root, prodHtmlPath).split(path.sep).join("/") + "（先跑 node tooling/l0/build.mjs --minify --write）");
      process.exit(1);
    }
    if (plan.drift) {
      const prodItems = plan.prodItems;
      if (!prodItems) {
        console.log("  ✗ 生产索引里找不到 boot 行（缺 " + BOOT_MARK + "）：删掉后跑 --minify --write 重建");
        process.exit(1);
      }
      for (let i = 0; i < Math.max(prodItems.length, plan.items.length); i++) {
        if (JSON.stringify(prodItems[i]) !== JSON.stringify(plan.items[i])) {
          console.log("  ✗ 第 " + i + " 项：html=" + JSON.stringify(prodItems[i]) + " 应为 " + JSON.stringify(plan.items[i]));
        }
      }
      if (JSON.stringify(prodItems) === JSON.stringify(plan.items)) {
        console.log("  ✗ boot 项一致但生产索引整体与开发索引脱钩（除 boot 行外的内容变了）：跑 --minify --write 重建");
      }
      process.exit(1);
    }
    console.log(PREFIX + "--check 通过：生产 boot 行 ?v= 与压缩产物内容一致");
    return;
  }
  console.log(PREFIX + "只读完成（--write 落盘 / --check 自证）");
}
