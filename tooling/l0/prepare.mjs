#!/usr/bin/env node
// tooling/l0/prepare.mjs — the one entry that materialises every generated file the site loads.
//
// public/ is a build output directory: `public/**/*.js`, the bundle sidecars under
// `public/bundles/` and `src/prompts/**/index.js` are NOT tracked. A checkout has sources only, so
// dev, CI, packaging and every test run must call this script first. The tracked exceptions are
// the explicit boundaries registered in tooling/l0/artifacts.json (the i18n data dictionary and
// the AGPL sandbox bridge); they are never written here.
//
// Order is load-bearing:
//   1) gen-prompts          src/prompts/{bases,presets,skills}/index.js from the text sources
//   2) emit --write         services/core/lib TS → classic products + PLAIN_SOURCES
//   3) bundle --write       tooling/bundles/** → public/bundles/<id>/{js,map,manifest,build-meta}
//   4) tools-manifest --write  the agent tool manifest assigned into hostApi.tools.manifest
//   4b) plugins-manifest --write  the external plugin index (trust gate over public/plugins/**)
//   5) build --write        boot line in public/index.html + tool-page catalog (hashes step 2-4b)
//
// Zero third-party dependencies: every step runs through this Node binary with spawnSync, and any
// non-zero exit stops the chain with a non-zero exit of our own. The one external tool is esbuild,
// used by step 3. Resolution order: OWNCHAT_ESBUILD → the private dev/CI install in
// tooling/typecheck/node_modules → the public mirror install in tooling/build/node_modules →
// a root node_modules. A tree without any of them keeps existing bundle artifacts only when all
// of them are present; a missing one is a hard failure, never a silent skip.
//
// Usage: node tooling/l0/prepare.mjs
// Exit:  0 = every product materialised (or a verified keep of prebuilt bundles); 1 = any step failed.
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { spawnSync } from "node:child_process";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");
const REL = (p) => path.relative(ROOT, p).split(path.sep).join("/");

function run(label, args) {
  console.log(`[prepare] → ${label}`);
  const r = spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit", env: process.env });
  if (r.error) {
    console.error(`[prepare] ✗ ${label} 起不来：${r.error.message}`);
    process.exit(1);
  }
  if (r.status !== 0) {
    console.error(`[prepare] ✗ ${label} 失败（退出码 ${r.status}）`);
    process.exit(1);
  }
}

/** True when esbuild can actually be loaded; mirrors the resolution bundle.mjs performs. */
function esbuildAvailable() {
  const fromEnv = process.env.OWNCHAT_ESBUILD;
  if (fromEnv && fs.existsSync(path.resolve(fromEnv))) return true;
  if (fs.existsSync(path.join(ROOT, "tooling", "typecheck", "node_modules", "esbuild", "lib", "main.js"))) return true;
  if (fs.existsSync(path.join(ROOT, "tooling", "build", "node_modules", "esbuild", "lib", "main.js"))) return true;
  try {
    createRequire(path.join(ROOT, "package.json")).resolve("esbuild");
    return true;
  } catch {
    return false;
  }
}

/** Every file bundle.mjs writes for one registry entry. */
function bundleOutputs() {
  const registry = JSON.parse(fs.readFileSync(path.join(HERE, "bundles.json"), "utf8"));
  const out = [];
  for (const b of registry.bundles) {
    const outName = path.basename(b.outfile || path.basename(b.entry));
    const dir = path.join(ROOT, "public", "bundles", b.id);
    out.push(path.join(dir, outName), path.join(dir, outName + ".map"), path.join(dir, "manifest.json"), path.join(dir, "build-meta.json"));
  }
  return out;
}

function keepPrebuiltBundles() {
  const missing = bundleOutputs().filter((p) => !fs.existsSync(p)).map(REL);
  if (missing.length) {
    console.error("[prepare] ✗ esbuild 不可用，且以下 bundle 产物缺失（先装构建工具链：私有树 npm ci --prefix tooling/typecheck，公开镜像 npm ci --prefix tooling/build）：");
    for (const m of missing) console.error("    - " + m);
    process.exit(1);
  }
  console.log("[prepare] esbuild 不可用（公开快照形态）：保留已存在的 bundle 产物，逐个确认齐全 ✓");
}

console.log("[prepare] materialising public artifacts (generated files are not tracked)");
run("gen-prompts", [path.join(ROOT, "tooling", "scripts", "gen-prompts.mjs")]);
run("emit --write", [path.join(HERE, "emit.mjs"), "--write"]);
if (esbuildAvailable()) {
  run("bundle --write", [path.join(HERE, "bundle.mjs"), "--write"]);
} else if (!fs.existsSync(path.join(ROOT, "tooling", "typecheck", "package.json"))) {
  // Public snapshot signature: the private toolchain manifest is not exported. The public mirror
  // now installs its own esbuild through tooling/build; only a snapshot that still carries every
  // bundle product may degrade here. Never reach this branch for a private checkout — that one
  // owns the manifest and must fail loudly when esbuild is missing (see esbuildAvailable above).
  keepPrebuiltBundles();
} else {
  console.error("[prepare] ✗ esbuild 不可用：私有树在 tooling/typecheck/、公开镜像在 tooling/build/ 下执行 npm ci 后重试");
  process.exit(1);
}
run("tools-manifest --write", [path.join(HERE, "tools-manifest.mjs"), "--write"]);
// 4b) plugins-manifest --write: the external plugin index. It runs the real trust gate over every
// package under public/plugins/ and regenerates index.json, which is BOTH the discovery list and the
// builtin whitelist the runtime loader obeys. Generated, never hand-written: a hand-kept whitelist
// hands "who may execute code" to one typo. It precedes build so the boot line hashes are taken
// after any plugin file the index points at.
run("plugins-manifest --write", [path.join(HERE, "plugins-manifest.mjs"), "--write"]);
run("build --write", [path.join(HERE, "build.mjs"), "--write"]);
console.log("[prepare] 完成：public 产物已物化（不入库，构建前重新生成）");
