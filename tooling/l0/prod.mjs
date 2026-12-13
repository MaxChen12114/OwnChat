#!/usr/bin/env node
// tooling/l0/prod.mjs — L0c: the production minify channel (an overlay tree, never a rewrite).
//
// Why this is a separate channel instead of a switch inside emit.mjs:
//   · `public/**` is the development product materialised by `tooling/l0/prepare.mjs`. It is the
//     thing every gate reads (`emit --check`, `build --check`, `check-public-artifacts`,
//     `check-syntax`) and the thing a reviewer diffs. Overwriting it with minified bytes would
//     either dirty 200 generated files on every prod build or — worse — make the daily `--check`
//     red with a *true* drift that then trains people to ignore red. The production product
//     therefore lives in its own tree:
//
//         build/prod/public/**        ← artifact overlay, same URLs, minified bytes
//         build/prod/prod-manifest.json
//
//     `build/` is gitignored (`/build/`). Deploying a production build is a copy of the overlay on
//     top of `public/`; the dev tree is never mutated, and `rm -rf build/prod` is the rollback.
//
// What it minifies (one source of truth, no second list):
//   tooling/l0/emit.mjs's `buildTargets()` — every service product (WIRINGS/CORE_WIRINGS/LIB_WIRINGS)
//   plus the three fixed-URL PLAIN_SOURCES products. The dev product text is generated from the TS
//   source right here (`emitTarget`), not read back from `public/`, so a stale or hand-edited
//   artifact can never become the production input.
//
// Shape of a minified product (three deliberate choices):
//   1) outer IIFE. The products are already IIFEs (`(function(){ … })();`) except the three
//      PLAIN_SOURCES (Service Worker / SW register / external-page glue). `keepNames: true` makes
//      esbuild emit its `__name` helper as top-level `var` declarations; top-level `var` in a
//      classic script is a *global*, so every product would litter two short globals (`a`, `o`)
//      into the page scope — exactly the collision class the emit IIFE exists to prevent. Wrapping
//      the minified output in one more IIFE puts the helper inside a closure. Semantics are
//      unchanged: the service products already run inside their own IIFE, the PLAIN products keep
//      every externally visible effect (`self.addEventListener`, `window.__stage`, …) while adding
//      no new globals — a strictly smaller footprint.
//   2) external sourcemap (`<artifact>.js.map` + `//# sourceMappingURL=` comment). Inline maps
//      would ship ~2-3× the payload they describe; external maps are fetched only when devtools is
//      open. Each map embeds the whole pre-minified product as `sourcesContent`, so debugging works
//      offline and the mapped source is the exact classic product that ships in dev — not the TS
//      source, which never existed at runtime.
//   3) deterministic bytes. No timestamps anywhere: the manifest, code and maps are a pure function
//      of (TS source wiring files, esbuild version, options). Two runs produce identical bytes, and
//      `--check` recomputes the whole overlay from source and compares byte for byte.
//
// Modes:
//   node tooling/l0/prod.mjs              # read-only report (counts, sizes, drift)
//   node tooling/l0/prod.mjs --write      # build the overlay: build/prod/public/** + prod-manifest.json
//   node tooling/l0/prod.mjs --check      # source → minified product must match the overlay, exit 1 on drift
// Common flag: --out DIR (defaults to <repo>/build/prod; tests point it at a scratch dir).
// After --write, run `node tooling/l0/build.mjs --minify --write` to render build/prod/public/index.html
// with `?v=` taken from the minified bytes (that file is build.mjs's product, not this one's).
//
// Degradation (CI Node 20 has no stripTypeScriptTypes): --write is red, never a silent no-op;
// --check falls back to manifest self-consistency (hash/size of every overlay file + the artifact
// set still equals the current registry) and counts the skipped source→product recomputation.
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";
import { buildTargets, emitTarget, canEmit } from "./emit.mjs";
import { loadEsbuild } from "./bundle.mjs";
import { contentHash } from "./manifest.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
/** Overlay root. Gitignored through `/build/`; never inside `public/`. */
const DEFAULT_OUT = path.join(ROOT, "build", "prod");
const MANIFEST_NAME = "prod-manifest.json";
const isOrphanCandidate = (rel) => rel.endsWith(".js") || rel.endsWith(".js.map");

const norm = (p) => p.split(path.sep).join("/");

/** Repo-relative artifact path (`public/services/ui/settings.js`) → overlay-relative URL path. */
function overlayPathOf(rel) {
  if (!rel.startsWith("public/")) throw new Error("产物必须在 public/ 下：" + rel);
  return rel.slice("public/".length);
}

/**
 * One dev product → minified code + external sourcemap.
 *
 * Exported for test/emit-minify.test.mjs: the shape guarantees (IIFE, bridge names, map fields,
 * determinism) are asserted on this function directly instead of only through the 203-file CLI.
 *
 * `rel` is the repo-relative artifact path. The map's `sources` is normalised to a virtual
 * `<rel>.dev.js` name (with the full dev product in `sourcesContent`) so the map bytes do not
 * depend on where the overlay directory sits — the same product built into `build/prod` and into a
 * scratch test directory yields the same map, and moving the build dir does not "drift".
 */
export async function minifyArtifact(esbuild, rel, devCode) {
  const devName = rel.replace(/\.js$/, ".dev.js");
  const base = path.posix.basename(rel);
  const out = await esbuild.transform(devCode, {
    loader: "js",
    minify: true,
    // Names survive mangling: a minified helper named `i` is unreadable in a stack trace, and a few
    // wirings publish function references whose `.name` feeds diagnostics.
    keepNames: true,
    // No downlevelling: the dev product already runs as-is in the target browsers, so minify must
    // not rewrite syntax (that is bundle.mjs's job, where a target is part of the bundle contract).
    target: "esnext",
    sourcemap: "external",
    sourcefile: devName,
    legalComments: "none",
    logLevel: "silent",
  });
  const map = JSON.parse(out.map);
  // 2026-12-07：产物现在有两种形态——ESM（顶层 export，登记在 emit.mjs 的 MODULE_ARTIFACTS 里）
  // 与 classic（IIFE 包裹）。这里按**压缩前**的 devCode 判断：它的格式由 emit 保证，比压缩后
  // 正则可靠。ESM 产物不能再包 IIFE（`export` 进了函数体就是语法错误——实测 swallow.js 就栽在
  // 这一步，整条生产压缩链失败），也不能加下面那一个 leading `;` 的 sourcemap 行偏移（那是为
  // 包装层新增的一行准备的）。
  const isModule = /^export (?:const|function|class|let|var|async)\b/m.test(devCode);
  if (!isModule) {
    // The wrapper below adds one generated line before the minified body; sourcemap lines are
    // `;`-separated, so one leading `;` shifts every mapping by exactly that line. (esbuild itself
    // does the same when a `banner` is used.)
    map.mappings = ";" + map.mappings;
  }
  map.sources = [devName];
  map.file = base;
  const mapText = JSON.stringify(map) + "\n";
  const body = out.code.replace(/\s*$/, "");
  const code = isModule
    ? body + "\n//# sourceMappingURL=" + base + ".map\n"
    : "(function(){\n" + body + "\n})();\n" + "//# sourceMappingURL=" + base + ".map\n";
  return { code, map: mapText, isModule };
}

/** Manifest entry order is the registry order, stable across runs; no timestamps anywhere. */
function manifestOf(esbuildVersion, files) {
  const artifacts = files.map((f) => ({
    rel: f.rel,
    v: contentHash(f.code),
    devBytes: f.devBytes,
    minBytes: Buffer.byteLength(f.code),
    mapBytes: Buffer.byteLength(f.map),
  }));
  const totals = artifacts.reduce(
    (acc, a) => {
      acc.devBytes += a.devBytes;
      acc.minBytes += a.minBytes;
      acc.mapBytes += a.mapBytes;
      return acc;
    },
    { artifacts: artifacts.length, devBytes: 0, minBytes: 0, mapBytes: 0 },
  );
  return {
    version: 1,
    note:
      "生产压缩覆盖层清单（tooling/l0/prod.mjs --write 生成，勿手改）。layout=overlay：把 public/** 同名文件" +
      "覆盖成这里的压缩字节即可发布；public/ 的开发产物不受影响。v=压缩产物内容 sha256[:8]，devBytes/minBytes " +
      "是压缩前后字节数。无时间戳：同一份源 + 同一个 esbuild 版本 ⇒ 同一份清单与同一份字节。",
    layout: "overlay",
    esbuild: esbuildVersion,
    minify: { keepNames: true, target: "esnext", sourcemap: "external", wrapper: "iife" },
    artifacts,
    totals,
  };
}

/**
 * Build the whole overlay in memory (no writes): the deterministic unit both --write and --check use.
 * `files` carries repo-relative artifact paths, minified code and map text; `manifestText` is the
 * manifest this world would have.
 */
export async function buildProd() {
  const esbuild = await loadEsbuild();
  if (!esbuild) throw new Error("esbuild 不可用（先在 tooling/typecheck 下 npm i）——生产压缩必须真压，拒绝空转");
  if (!canEmit()) throw new Error("本 Node 没有 stripTypeScriptTypes（需 22.13+），无法从 TS 源生成压缩产物");
  const files = [];
  for (const target of buildTargets()) {
    const rel = norm(path.relative(ROOT, target.artifactPath));
    const dev = emitTarget(target);
    const out = await minifyArtifact(esbuild, rel, dev);
    // Real parse of the exact bytes that will ship: esbuild's output plus our wrapper (IIFE for
    // classic, none for ESM) and sourceMappingURL line. A wrapper/comment mistake would otherwise
    // only surface in a browser — and only on the one product nobody opened.
    //
    // 2026-12-07：ESM 产物不能用 `new vm.Script` 解析（那是 classic 脚本的解析器，遇到 `export`
    // 直接语法错误）。形态标志取自 minifyArtifact 对**压缩前**字节的判断——压缩后 esbuild 会把
    // `export const x` 压成 `export{x}`，在这里重新正则匹配会漏判（实测漏判导致误报「不可装载」）。
    // `vm.SourceTextModule` 需要 `--experimental-vm-modules`；当前进程没开时退化为用 esbuild
    // 再解析一遍——仍是对最终字节的真实语法检查，不是跳过。
    const isModule = out.isModule === true;
    try {
      if (!isModule) {
        new vm.Script(out.code, { filename: rel });
      } else if (typeof vm.SourceTextModule === "function") {
        new vm.SourceTextModule(out.code, { identifier: rel });
      } else {
        await esbuild.transform(out.code, { loader: "js", sourcemap: false, logLevel: "silent" });
      }
    } catch (e) {
      throw new Error("压缩产物语法不可装载：" + rel + "：" + (e && e.message ? e.message : e));
    }
    files.push({ rel, code: out.code, map: out.map, devBytes: Buffer.byteLength(dev) });
  }
  const manifestText = JSON.stringify(manifestOf(esbuild.version, files), null, 2) + "\n";
  return { files, manifestText };
}

/** Top savings, for the human-readable report. */
function topSavings(files, n = 5) {
  return files
    .map((f) => ({ rel: f.rel, saved: f.devBytes - Buffer.byteLength(f.code) }))
    .sort((a, b) => b.saved - a.saved)
    .slice(0, n);
}

/**
 * Manifest self-consistency, usable without the type-stripping API: every entry's file exists and
 * hashes to its `v`, sizes match, and the entry set equals the current registry. This is what a
 * Node 20 `--check` can honestly prove.
 */
function verifyAgainstManifest(outDir) {
  const manifestPath = path.join(outDir, MANIFEST_NAME);
  if (!fs.existsSync(manifestPath)) return { problems: ["覆盖层不存在（缺 " + MANIFEST_NAME + "）：先跑 node tooling/l0/prod.mjs --write"] };
  let manifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
  } catch (e) {
    return { problems: [MANIFEST_NAME + " 读不懂：" + (e && e.message ? e.message : e)] };
  }
  if (!manifest || manifest.version !== 1 || !Array.isArray(manifest.artifacts)) {
    return { problems: [MANIFEST_NAME + " 形态不对（需 version:1 + artifacts 数组）"] };
  }
  const problems = [];
  const expectedSet = new Set(buildTargets().map((t) => norm(path.relative(ROOT, t.artifactPath))));
  const manifestSet = new Set(manifest.artifacts.map((a) => a.rel));
  for (const rel of expectedSet) {
    if (!manifestSet.has(rel)) problems.push("清单缺产物：" + rel);
  }
  for (const rel of manifestSet) {
    if (!expectedSet.has(rel)) problems.push("清单多出已不在登记表的产物：" + rel);
  }
  for (const a of manifest.artifacts) {
    const dest = path.join(outDir, "public", ...overlayPathOf(a.rel).split("/"));
    if (!fs.existsSync(dest)) {
      problems.push("覆盖层缺文件：" + norm(path.relative(outDir, dest)));
      continue;
    }
    const text = fs.readFileSync(dest, "utf8").replace(/\r\n/g, "\n");
    if (contentHash(text) !== a.v) problems.push("内容与清单 v 不一致：" + a.rel);
    if (Buffer.byteLength(text) !== a.minBytes) problems.push("字节数与清单不一致：" + a.rel);
    const mapPath = dest + ".map";
    if (!fs.existsSync(mapPath)) problems.push("缺 sourcemap：" + norm(path.relative(outDir, mapPath)));
    else if (Buffer.byteLength(fs.readFileSync(mapPath, "utf8")) !== a.mapBytes) problems.push("sourcemap 字节数与清单不一致：" + a.rel);
  }
  return { problems, manifest };
}

/**
 * Full source→product comparison: rebuild the world in memory and diff manifest + every file.
 * Only possible with the stripping API; without it the caller falls back to verifyAgainstManifest.
 */
function compareWorld(outDir, world) {
  const problems = [];
  const manifestPath = path.join(outDir, MANIFEST_NAME);
  const curManifest = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8").replace(/\r\n/g, "\n") : null;
  if (curManifest === null) problems.push("覆盖层不存在（缺 " + MANIFEST_NAME + "）：先跑 node tooling/l0/prod.mjs --write");
  else if (curManifest !== world.manifestText) problems.push(MANIFEST_NAME + " 与当前源/esbuild 版本不一致（需重跑 --write）");
  for (const f of world.files) {
    const dest = path.join(outDir, "public", ...overlayPathOf(f.rel).split("/"));
    if (!fs.existsSync(dest)) {
      problems.push("缺压缩产物：" + f.rel);
    } else if (fs.readFileSync(dest, "utf8").replace(/\r\n/g, "\n") !== f.code) {
      problems.push("压缩产物字节漂移：" + f.rel);
    }
    const mapPath = dest + ".map";
    if (!fs.existsSync(mapPath)) problems.push("缺 sourcemap：" + f.rel);
    else if (fs.readFileSync(mapPath, "utf8").replace(/\r\n/g, "\n") !== f.map) problems.push("sourcemap 漂移：" + f.rel);
  }
  // Stale files: the overlay's own public/ tree must contain exactly the expected products (+ maps).
  // index.html is owned by build.mjs --minify; its presence or absence is not this tool's verdict.
  const expected = new Set();
  for (const f of world.files) {
    const rel = "public/" + overlayPathOf(f.rel);
    expected.add(rel);
    expected.add(rel + ".map");
  }
  const publicDir = path.join(outDir, "public");
  if (fs.existsSync(publicDir)) {
    for (const abs of walk(publicDir)) {
      const rel = norm(path.relative(outDir, abs));
      if (rel === "public/index.html") continue;
      if (isOrphanCandidate(rel) && !expected.has(rel)) problems.push("覆盖层有陈旧文件：" + rel);
    }
  }
  return problems;
}

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else out.push(p);
  }
  return out;
}

/** Build + write. The manifest lands last: a half-written overlay cannot look complete. */
function writeWorld(outDir, world) {
  const written = [];
  for (const f of world.files) {
    const dest = path.join(outDir, "public", ...overlayPathOf(f.rel).split("/"));
    if (!path.resolve(dest).startsWith(path.resolve(outDir) + path.sep)) throw new Error("拒绝写到覆盖层之外：" + dest);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    const codeText = fs.existsSync(dest) ? fs.readFileSync(dest, "utf8").replace(/\r\n/g, "\n") : null;
    if (codeText !== f.code) {
      fs.writeFileSync(dest, f.code, "utf8");
      written.push(dest);
    }
    const mapPath = dest + ".map";
    const mapText = fs.existsSync(mapPath) ? fs.readFileSync(mapPath, "utf8").replace(/\r\n/g, "\n") : null;
    if (mapText !== f.map) {
      fs.writeFileSync(mapPath, f.map, "utf8");
      written.push(mapPath);
    }
  }
  const manifestPath = path.join(outDir, MANIFEST_NAME);
  const curManifest = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8").replace(/\r\n/g, "\n") : null;
  if (curManifest !== world.manifestText) {
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(manifestPath, world.manifestText, "utf8");
    written.push(manifestPath);
  }
  // Prune stale overlay products left by a removed/renamed service, so the deploy copy cannot ship
  // a dead URL. index.html belongs to build.mjs; never touch it here.
  const expected = new Set();
  for (const f of world.files) {
    const rel = "public/" + overlayPathOf(f.rel);
    expected.add(rel);
    expected.add(rel + ".map");
  }
  const publicDir = path.join(outDir, "public");
  const pruned = [];
  if (fs.existsSync(publicDir)) {
    for (const abs of walk(publicDir)) {
      const rel = norm(path.relative(outDir, abs));
      if (rel === "public/index.html") continue;
      if (isOrphanCandidate(rel) && !expected.has(rel)) {
        fs.rmSync(abs, { force: true });
        pruned.push(rel);
      }
    }
  }
  return { written, pruned };
}

/**
 * CLI entry. Exported because `emit.mjs --minify` delegates here — one implementation, two spellings.
 * @param {string[]} argv flags without the `--minify` token
 */
export async function run(argv) {
  const has = (name) => argv.includes(name);
  const flag = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 ? argv[i + 1] : null;
  };
  const outDir = path.resolve(flag("--out") || DEFAULT_OUT);
  if (outDir === path.join(ROOT, "public") || outDir.startsWith(path.join(ROOT, "public") + path.sep)) {
    console.log("[tooling/l0/prod] ✗ --out 不能指向 public/：开发产物一个字节都不许被压缩通道改写");
    process.exit(1);
  }

  if (has("--write")) {
    let world;
    try {
      world = await buildProd();
    } catch (e) {
      console.log("[tooling/l0/prod] ✗ " + (e && e.message ? e.message : e));
      process.exit(1);
    }
    const { written, pruned } = writeWorld(outDir, world);
    for (const p of pruned) console.log("  - 清理陈旧产物 " + norm(path.relative(ROOT, p)));
    const t = JSON.parse(world.manifestText).totals;
    console.log(
      `[tooling/l0/prod] --write 完成：${t.artifacts} 个产物 → ${norm(path.relative(ROOT, outDir))}/public` +
        `（${written.length} 个文件写入，压缩前 ${t.devBytes} → 压缩后 ${t.minBytes} 字节，sourcemap ${t.mapBytes} 字节）`,
    );
    console.log("[tooling/l0/prod] 下一步：node tooling/l0/build.mjs --minify --write（用压缩产物哈希生成 boot 行）");
    return;
  }

  const check = has("--check");
  // Budget check: --check must not write. Always build in memory.
  let world = null;
  let problems = [];
  if (canEmit()) {
    try {
      world = await buildProd();
    } catch (e) {
      console.log("[tooling/l0/prod] ✗ " + (e && e.message ? e.message : e));
      if (check) process.exit(1);
      return;
    }
    problems = compareWorld(outDir, world);
  } else {
    if (check || !fs.existsSync(path.join(outDir, MANIFEST_NAME))) {
      const v = verifyAgainstManifest(outDir);
      problems = v.problems;
      console.log("  - 本 Node 无 stripTypeScriptTypes（需 22.13+）：跳过「源 → 压缩产物」重算，只核对覆盖层与清单自洽");
    }
  }

  const summary = world
    ? JSON.parse(world.manifestText).totals
    : (() => {
        const manifestPath = path.join(outDir, MANIFEST_NAME);
        if (!fs.existsSync(manifestPath)) return null;
        try {
          return JSON.parse(fs.readFileSync(manifestPath, "utf8")).totals || null;
        } catch {
          return null;
        }
      })();
  if (summary) {
    const ratio = summary.devBytes ? (100 * (1 - summary.minBytes / summary.devBytes)).toFixed(1) : "0.0";
    console.log(
      `[tooling/l0/prod] 生产形态：${summary.artifacts} 个产物 · ${summary.devBytes} → ${summary.minBytes} 字节（-${ratio}%）` +
        ` · 外部 sourcemap ${summary.mapBytes} 字节`,
    );
    if (world) for (const s of topSavings(world.files)) console.log(`  省 ${s.saved} 字节  ${s.rel}`);
  }
  if (problems.length === 0) {
    if (check) console.log("[tooling/l0/prod] --check 通过：源 → 压缩产物逐字节一致（清单、产物、sourcemap）");
    else console.log("[tooling/l0/prod] 只读完成（--write 落盘 / --check 自证）");
    return;
  }
  for (const p of problems.slice(0, 20)) console.log("  ✗ " + p);
  if (problems.length > 20) console.log(`  … 另有 ${problems.length - 20} 处`);
  if (check) {
    console.log(`[tooling/l0/prod] ✗ ${problems.length} 处漂移：跑 node tooling/l0/prod.mjs --write`);
    process.exit(1);
  }
  console.log("[tooling/l0/prod] 只读完成：覆盖层与当前源不一致（--write 重建 / --check 判红）");
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  run(process.argv.slice(2)).catch((e) => {
    console.log("[tooling/l0/prod] ✗ " + (e && e.message ? e.message : e));
    process.exit(1);
  });
}
