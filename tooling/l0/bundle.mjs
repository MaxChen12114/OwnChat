#!/usr/bin/env node
// L0b packer: a bundle source (ESM/TS) becomes an IIFE artifact plus an external sourcemap, a
// manifest (seven declaration fields; plus keyId/artifactSha256/signature when signed) and build
// metadata under `public/bundles/<id>/`.
//
// Classic scripts under public/ are deliberately not bundled. They couple through "top-level
// var/function becomes a window global, plus load order"; esbuild's module scope swallows those
// declarations into the IIFE, so every cross-file bare-global reference breaks at once. That is a
// structural hazard rather than a configuration problem, and it is why "classic domain bundling"
// waits for ESM conversion (>=60%) and a per-domain rewrite. Bundle sources are already scoped and
// reach each other through explicit contracts, so IIFE wrapping preserves their semantics.
//
// The trust gate runs on the manifest at build time (core/trust-gate.ts). A denial throws before
// anything is written, so a rejected bundle cannot leave a half-built directory behind. Gate 4
// admits `builtin:true + trust:"core"` ids from bundles.json, and `trust:"signed"` only with a
// valid Ed25519 signature: the registry entry carries keyId + artifactSha256 + signature, the
// artifact is hashed from the bytes esbuild just produced, and the gate verifies the signature
// over that digest (public keys come from tooling/trust/keys.json; private keys never enter the
// repo). `unsigned` stays rejected.
//
// Build products are produced in memory (`write:false`) and only written after the gate allows:
// a signature/manifest mismatch must leave no artifact, not a half-published directory.
//
// Degradation: without an esbuild install (CI Node 20, fresh clone) every path prints a skip and
// exits 0 — except `--write`, which exits 1. A rebuild that silently did nothing would ship stale
// artifacts as green.
//
// Usage:
//   node tooling/l0/bundle.mjs              # read-only report (per bundle: artifact in sync with source?)
//   node tooling/l0/bundle.mjs --write      # build/refresh artifacts + manifest, then self-check idempotence
//   node tooling/l0/bundle.mjs --pack <id>  # standalone distribution zip under dist/bundles/
//   ... --minify (or OWNCHAT_BUNDLE_MINIFY=1)  # production compression for bundles too: esbuild
//                                       # minify + keepNames. Off by default — the generated dev
//                                       # artifacts stay readable, and `--check`
//                                       # always compares against the flags it was given (so
//                                       # `--check --minify` verifies a minified tree, not a dev one).
//                                       # signed bundles refuse to minify: the signature covers the
//                                       # artifact bytes, and re-minifying would invalidate it.
import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { fileURLToPath, pathToFileURL } from "node:url";
// The Ed25519 port for core/trust-gate.ts. Passed explicitly into its ctx (the gate has no runtime
// imports, so that the same file can be emitted into the page).
import { nodeCryptoPort } from "../trust/node-crypto-port.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const REGISTRY = path.join(HERE, "bundles.json");
const TRUST_KEYS = path.join(ROOT, "tooling", "trust", "keys.json");

async function loadTrustGate() {
  // TS stripping is on by default from Node 23.6; older runtimes degrade to a skipped verdict.
  // The gate itself has no runtime imports (it is also emitted into the page, where a bare node:
  // import is a SyntaxError that removes the whole artifact), so the Ed25519 primitives are passed
  // in as ctx.crypto by each caller — see makeCtx() below and tooling/trust/node-crypto-port.mjs.
  try {
    return await import(pathToFileURL(path.join(ROOT, "core", "trust-gate.ts")).href);
  } catch (e) {
    return null;
  }
}

/**
 * esbuild probe: null when no install is reachable, so reports and tests skip instead of fail.
 * Resolution order keeps every build environment on one tool version:
 *   1) OWNCHAT_ESBUILD — an explicit lib/main.js path. The public-export and sync-pipeline temp
 *      trees carry no toolchain of their own, so the caller points them at the private install;
 *   2) tooling/typecheck/node_modules/esbuild — the private dev/CI install (`npm ci --prefix ...`);
 *   3) tooling/build/node_modules/esbuild — the public mirror install (`npm ci --prefix tooling/build`);
 *   4) bare `esbuild` — a root node_modules install, for a tree that installs it directly.
 */
async function loadEsbuild() {
  const candidates = [];
  if (process.env.OWNCHAT_ESBUILD) candidates.push(path.resolve(process.env.OWNCHAT_ESBUILD));
  candidates.push(path.join(ROOT, "tooling", "typecheck", "node_modules", "esbuild", "lib", "main.js"));
  candidates.push(path.join(ROOT, "tooling", "build", "node_modules", "esbuild", "lib", "main.js"));
  for (const entry of candidates) {
    if (!fs.existsSync(entry)) continue;
    try {
      return await import(pathToFileURL(entry).href);
    } catch (e) {
      // A broken install falls through to the degrade path; a half-loaded bundler is worse.
    }
  }
  try {
    return await import("esbuild");
  } catch (e) {
    return null;
  }
}

function artifactDigest(buf) {
  // LF-normalised on purpose: `core.autocrlf=true` checkouts store CRLF while esbuild emits LF, and
  // the same artifact must keep the same digest (and signature) on every platform. The digest is
  // the full sha256 the signed manifest names; `lfHash` is only the 12-char display/version form.
  return crypto.createHash("sha256").update(buf.toString("utf8").replace(/\r\n/g, "\n")).digest("hex");
}

/** Content hash of a stylesheet, in the same shape `check-css-versions.mjs` enforces for `<link>`. */
function stylesheetHash(relPath) {
  const abs = path.join(ROOT, relPath);
  const text = fs.readFileSync(abs, "utf8").replace(/\r\n/g, "\n");
  return crypto.createHash("sha256").update(text, "utf8").digest("hex").slice(0, 8);
}

/**
 * Build-time substitution of `__SHELL_CSS_HASH__` in a bundle's entry module.
 *
 * Why a literal placeholder and not a runtime lookup: a bundle is a static artifact, so a runtime
 * hash would cost either an extra request or a filesystem read the shell has no business doing.
 * Why not keep the semantic version it replaced: that number is hand-maintained while the
 * stylesheet changes, so the cache key silently stops tracking the bytes — the exact failure that
 * made "fixed on desktop, still broken on the phone" happen in December 2026.
 *
 * The substitution happens BEFORE hashing, so the recorded artifact digest and the trust gate both
 * cover the substituted bytes. `sourcesContent` in the sourcemap is rewritten to match, otherwise
 * devtools would show a placeholder the shipped file does not contain.
 *
 * Returns the input untouched when the placeholder is absent — every other bundle pays nothing.
 */
function substitutePlaceholders(code, map, bundle) {
  const NEEDLE = "__SHELL_CSS_HASH__";
  const text = code.toString("utf8");
  if (!text.includes(NEEDLE)) return { code, map };
  // The shell stylesheet is the only consumer today; a bundle that needs another file adds a field
  // to bundles.json rather than a second special case here.
  const cssRel = bundle.shellCss || "public/shell/mobile-shell.css";
  const hash = stylesheetHash(cssRel);
  const replaced = text.split(NEEDLE).join(hash);
  // Keep sourcemaps honest: replace inside sourcesContent too (it embeds the pre-build module text).
  let mapBuf = map;
  const mapText = map.toString("utf8");
  if (mapText.includes(NEEDLE)) {
    mapBuf = Buffer.from(mapText.split(NEEDLE).join(hash), "utf8");
  }
  return { code: Buffer.from(replaced, "utf8"), map: mapBuf };
}

function lfHash(buf) {
  return artifactDigest(buf).slice(0, 12);
}

const KEY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;

/**
 * The trusted bundle public keys — one source of truth for signed admission.
 *
 * `tooling/trust/keys.json` holds SPKI PEM public keys only; a private key must never be committed
 * (a signing key in the repo turns the signature into self-attestation). `OWNCHAT_BUNDLE_TRUST_KEYS`
 * points at a different file for an operator-provisioned key set (relative paths resolve against
 * the repo root). Anything unreadable or malformed throws: a broken trust configuration must stop
 * the build, not silently degrade to "no keys, deny everything" (which looks like a bad bundle).
 * An empty `keys` array is legal and means every signed bundle is rejected — the fail-closed state
 * before keys are provisioned.
 */
function readTrustKeys() {
  const override = process.env.OWNCHAT_BUNDLE_TRUST_KEYS;
  const file = override ? path.resolve(ROOT, override) : TRUST_KEYS;
  if (!fs.existsSync(file)) {
    throw new Error("信任公钥源缺失：" + path.relative(ROOT, file) + "（没有公钥就无法验证 signed，必须显式补齐）");
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    throw new Error("信任公钥源读不懂（" + path.relative(ROOT, file) + "）：" + (e && e.message ? e.message : e));
  }
  if (!raw || raw.version !== 1 || !Array.isArray(raw.keys)) {
    throw new Error("信任公钥源格式不对：" + path.relative(ROOT, file) + " 需为 { version: 1, keys: [...] }");
  }
  const seen = new Set();
  const out = [];
  for (const k of raw.keys) {
    if (!k || typeof k.keyId !== "string" || !KEY_ID_RE.test(k.keyId)) {
      throw new Error("信任公钥源有非法 keyId：" + JSON.stringify(k) + "（1~64 位 [A-Za-z0-9._-]）");
    }
    if (seen.has(k.keyId)) throw new Error("信任公钥源 keyId 重复：" + k.keyId);
    seen.add(k.keyId);
    if (k.alg !== "ed25519") throw new Error("信任公钥 " + k.keyId + " 的 alg 必须是 ed25519，收到 " + String(k.alg));
    if (typeof k.spkiPem !== "string" || k.spkiPem.includes("PRIVATE KEY")) {
      throw new Error("信任公钥 " + k.keyId + " 里出现了私钥：私钥绝不入库，立即移除并轮换该密钥");
    }
    if (!k.spkiPem.includes("BEGIN PUBLIC KEY")) {
      throw new Error("信任公钥 " + k.keyId + " 缺少 SPKI PEM（-----BEGIN PUBLIC KEY-----）");
    }
    out.push({ keyId: k.keyId, alg: k.alg, spkiPem: k.spkiPem });
  }
  return out;
}

/**
 * Sourcemap digest, location-independent on purpose.
 *
 * A map's `sources` / `file` fields are spelled relative to the map's own directory, so the same
 * source built into `public/bundles/<id>/` and into the `.tmp-bundle/verify-<random>/` scratch dir
 * yields different bytes. Comparing raw bytes therefore reported every bundle as stale after a
 * --write. What actually ships for debugging is `mappings` + `sourcesContent` (+ `names`); those are
 * identical regardless of where the artifact was emitted, so the digest is taken over exactly them.
 * A hand edit to any mapping or embedded source is still caught.
 */
function mapDigest(buf) {
  const m = JSON.parse(buf.toString("utf8"));
  return crypto.createHash("sha256")
    .update(JSON.stringify({ mappings: m.mappings, names: m.names, sourcesContent: m.sourcesContent }))
    .digest("hex").slice(0, 12);
}

function readRegistry() {
  const raw = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
  if (!raw || !Array.isArray(raw.bundles)) throw new Error("tooling/l0/bundles.json 损坏（缺 bundles 数组）");
  // Registry self-consistency. `builtin:true` + `trust:"core"` is the only combination that can ever
  // be admitted (the gate's whitelist is exactly this pair), so a contradictory entry is a data bug
  // that must fail here rather than at admission time with a misleading "not builtin" reason.
  const seen = new Set();
  for (const b of raw.bundles) {
    if (!b || typeof b.id !== "string" || b.id === "") throw new Error("bundles.json 有 entry 缺 id");
    if (seen.has(b.id)) throw new Error("bundles.json 里 bundle id 重复：" + b.id);
    seen.add(b.id);
    const level = b.trust || "core";
    if (b.builtin === true && level !== "core") {
      throw new Error("bundles.json 里 " + b.id + " 声明 builtin:true 但 trust=" + b.trust + "：内置 bundle 只能是 core（signed 必须走签名验证、unsigned 不受理）");
    }
    if (level === "signed") {
      // All three must be present in the registry: the manifest is generated from them, and the
      // gate refuses to invent a digest/signature on the builder's behalf.
      if (typeof b.keyId !== "string" || !KEY_ID_RE.test(b.keyId)) {
        throw new Error("bundles.json 里 " + b.id + " 声明 trust:signed 但 keyId 缺失/非法");
      }
      if (typeof b.artifactSha256 !== "string" || !/^[0-9a-f]{64}$/.test(b.artifactSha256)) {
        throw new Error("bundles.json 里 " + b.id + " 声明 trust:signed 但 artifactSha256 不是 64 位小写十六进制");
      }
      if (typeof b.signature !== "string" || b.signature.length !== 88) {
        throw new Error("bundles.json 里 " + b.id + " 声明 trust:signed 但 signature 不是 88 字符 base64");
      }
    } else {
      for (const f of ["keyId", "artifactSha256", "signature"]) {
        if (b[f] !== undefined) {
          throw new Error("bundles.json 里 " + b.id + " 的 trust=" + level + " 不允许携带签名字段 " + f + "（签名只属于 signed）");
        }
      }
    }
  }
  return raw;
}

async function buildOne(esbuild, bundle, trustGate, ctx, opts) {
  const entryAbs = path.isAbsolute(bundle.entry) ? bundle.entry : path.join(ROOT, bundle.entry);
  if (!fs.existsSync(entryAbs)) throw new Error("bundle " + bundle.id + " 入口不存在：" + bundle.entry);
  const outDir = (opts && opts.outDir) || path.join(ROOT, "public", "bundles", bundle.id);
  const outName = path.basename(bundle.outfile || path.basename(bundle.entry));
  const outfile = path.join(outDir, outName);
  const minify = !!(opts && opts.minify);
  // Production compression (opt-in): a signed bundle's signature is over its artifact bytes, so
  // minifying would silently produce an artifact the registry's digest/signature no longer covers.
  // Refuse instead of building an artifact the trust gate can never accept.
  if (minify && (bundle.trust || "core") === "signed") {
    throw new Error("bundle " + bundle.id + " 声明 trust:signed：签名覆盖产物字节，拒绝 --minify（请按未压缩形态发布）");
  }
  // `write:false`: esbuild returns the artifact and sourcemap in memory, so the trust gate sees the
  // exact bytes that would ship and a denial leaves no directory, no artifact, no manifest behind.
  const build = await esbuild.build({
    entryPoints: [entryAbs],
    // Pin esbuild's working directory to the repo root: the source-path comments it bakes into the
    // output (`// public/shell/...`) are emitted relative to the working directory, so without this
    // the artifact bytes — and the hash in build-meta.json — drifted with the caller's cwd and the
    // staleness lock went red for any gate not run from the root.
    absWorkingDir: ROOT,
    bundle: true,
    format: "iife",
    target: bundle.target || "es2022",
    sourcemap: "external",
    outfile,
    write: false,
    logLevel: "silent",
    legalComments: "none",
    metafile: false,
    // Off by default (the generated artifacts are the dev products); see the header usage block.
    minify,
    keepNames: minify,
  });
  const outputs = build.outputFiles || [];
  const artifactOut = outputs.find((f) => path.resolve(f.path) === path.resolve(outfile));
  const mapOut = outputs.find((f) => path.resolve(f.path) === path.resolve(outfile + ".map"));
  if (!artifactOut || !mapOut) {
    // Fail before writing: a bundle without its sourcemap is not a shippable product, and a
    // partial directory is exactly what the verify-before-write rule exists to prevent.
    throw new Error("bundle " + bundle.id + " 构建不完整：esbuild 未产出 " + (artifactOut ? "sourcemap" : "产物"));
  }
  // 2026-12-06：构建期占位符替换（目前只有壳的 __SHELL_CSS_HASH__）。必须在取摘要之前做，
  // 否则 manifest 里的 sha256 与真实落盘的字节对不上，签名/信任闸看的是替换前的产物。
  const substituted = substitutePlaceholders(Buffer.from(artifactOut.contents), Buffer.from(mapOut.contents), bundle);
  const code = substituted.code;
  const artifactSha256 = artifactDigest(code);
  // manifest.json carries the seven declaration fields the trust gate validates
  // (id/version/entry/format/capabilities/slots/trust). A signed bundle adds exactly the three
  // signature extension fields; every other tier must stay seven-field (the gate rejects stray
  // signature material, and the shipped manifest re-validates as-is).
  // Build facts (hash/bytes/verdict) live in build-meta.json, apart from the declaration. Every
  // field must be deterministic: build-meta.json ships in the deploy tree and feeds
  // ui-manifest.json's content hash, so a wall-clock timestamp here would make every build a new
  // UI version and keep `waitForSiteFingerprint` from ever matching (2026-12-21).
  const trustLevel = bundle.trust || "core";
  const gateManifest = {
    id: bundle.id,
    version: bundle.version || "0.0.0",
    entry: outName,
    format: "module",
    capabilities: bundle.capabilities || [],
    slots: bundle.slots || [],
    trust: trustLevel,
  };
  if (trustLevel === "signed") {
    gateManifest.keyId = bundle.keyId;
    gateManifest.artifactSha256 = bundle.artifactSha256;
    gateManifest.signature = bundle.signature;
  }
  const meta = {
    hash: lfHash(code),
    bytes: code.length,
    formatOutput: "iife",
    trustVerdict: { verdict: "skipped", reason: "", mode: "gate" },
  };
  // Recorded only when set, so the default build-meta bytes do not change.
  if (minify) meta.minify = true;
  if (trustGate && typeof trustGate.evaluateBundle === "function") {
    // The digest of the bytes just built is injected: a signed manifest naming different bytes
    // (stale signature, swapped artifact) is rejected here, before mkdir/write.
    const verdict = trustGate.evaluateBundle(gateManifest, { ...ctx, artifactSha256: artifactSha256 });
    meta.trustVerdict.verdict = verdict.allow ? "allow" : "deny";
    meta.trustVerdict.reason = verdict.allow ? "" : JSON.stringify((verdict.errors || []).slice(0, 4));
    if (!verdict.allow) throw new Error("bundle " + bundle.id + " 被信任闸拒绝：" + meta.trustVerdict.reason);
  } else {
    // Degraded runtime (Node 20 CI / fresh clone): the TS gate module cannot be imported, so no
    // verdict exists. The old fallback let EVERY bundle through with verdict "skipped" — an
    // unsigned third-party bundle would have been admitted silently. Fail closed instead: only a
    // registry entry that is both `builtin:true` and `trust:"core"` may be built while the gate is
    // unavailable, and the meta records which rule allowed it. `signed` stays rejected either way
    // (a signature that cannot be verified is not evidence), so it never reaches this branch as
    // an "allow".
    const coreBuiltin = bundle.builtin === true && (bundle.trust || "core") === "core";
    if (!coreBuiltin) {
      throw new Error("bundle " + bundle.id + " 无法准入：信任闸不可用（Node 无 TS 剥离），且注册表未声明 builtin:true + trust:\"core\"");
    }
    meta.trustVerdict.verdict = "skipped";
    meta.trustVerdict.mode = "builtin-only";
    meta.trustVerdict.reason = "trust-gate 不可用（Node 无 TS 剥离）；仅放行注册表 builtin:true + trust:core 的内置 bundle";
  }
  // Everything was verified in memory; only now does anything touch the filesystem.
  fs.mkdirSync(outDir, { recursive: true });
  fs.writeFileSync(outfile, code);
  fs.writeFileSync(outfile + ".map", substituted.map);
  fs.writeFileSync(path.join(outDir, "manifest.json"), JSON.stringify(gateManifest, null, 2) + "\n", "utf8");
  fs.writeFileSync(path.join(outDir, "build-meta.json"), JSON.stringify(meta, null, 2) + "\n", "utf8");
  return { bundle, outfile, gateManifest, meta };
}

/**
 * Is the artifact still what a rebuild produces? Backs `--check` and the staleness lock in tests.
 *
 * The rebuild happens in a scratch directory, never in the directory being verified: a gate that
 * checks must not modify what it checks. `verifyOne` used to write through `buildOne`, so every
 * regression run rewrote `build-meta.json` (it carried a `generatedAt` timestamp then) and the
 * artifact, manifest and sourcemap — four working-tree files rewritten after a read-only gate
 * (owner-visible noise, 2026-11-28). `build-meta.json` is timestamp-free since 2026-12-21, so the
 * comparison is byte-stable and identical sources rebuild identical bytes.
 *
 * The artifact is compared by LF-normalised hash, not raw bytes: with `core.autocrlf=true` a
 * Windows checkout stores CRLF while the build emits LF, and `meta.bytes` counts build output.
 * Comparing the hash is also what catches a hand-edited artifact whose `build-meta` was not touched.
 */
async function verifyOne(esbuild, bundle, trustGate, ctx, opts) {
  const outDir = (opts && opts.outDir) || path.join(ROOT, "public", "bundles", bundle.id);
  const outName = path.basename(bundle.outfile || path.basename(bundle.entry));
  const outfile = path.join(outDir, outName);
  const manifestPath = path.join(outDir, "manifest.json");
  const metaPath = path.join(outDir, "build-meta.json");
  if (!fs.existsSync(outfile) || !fs.existsSync(manifestPath) || !fs.existsSync(metaPath)) return { stale: true, reason: "产物缺失" };
  const curArtifactHash = lfHash(fs.readFileSync(outfile));
  const curManifestRaw = fs.readFileSync(manifestPath, "utf8");
  const curMetaRaw = fs.readFileSync(metaPath, "utf8");
  // Scratch stays inside the repo: esbuild cannot write to AppData\Local\Temp on Windows (access
  // denied, measured by test/l0-bundle.test.mjs). `.tmp-bundle/` is gitignored and short-lived.
  const scratchRoot = path.join(ROOT, ".tmp-bundle");
  fs.mkdirSync(scratchRoot, { recursive: true });
  const scratchDir = fs.mkdtempSync(path.join(scratchRoot, "verify-"));
  let fresh;
  let freshMapHash = null;
  try {
    fresh = await buildOne(esbuild, bundle, trustGate, ctx, { ...(opts || {}), outDir: scratchDir });
    // The sourcemap ships in the same directory (and in --pack zips) but was never compared: a
    // whitespace-only source edit left the JS byte-identical while the map's embedded
    // sourcesContent drifted, and nothing noticed. Read the fresh map before the scratch is removed.
    const freshMap = fresh.outfile + ".map";
    if (fs.existsSync(freshMap)) freshMapHash = mapDigest(fs.readFileSync(freshMap));
  } finally {
    fs.rmSync(scratchDir, { recursive: true, force: true });
  }
  const curManifest = JSON.parse(curManifestRaw);
  const curMeta = JSON.parse(curMetaRaw);
  if (curArtifactHash !== fresh.meta.hash) return { stale: true, reason: "产物字节漂移" };
  const curMapPath = outfile + ".map";
  if (freshMapHash === null ? fs.existsSync(curMapPath) : (!fs.existsSync(curMapPath) || mapDigest(fs.readFileSync(curMapPath)) !== freshMapHash)) {
    return { stale: true, reason: "sourcemap 漂移" };
  }
  if (JSON.stringify(curManifest) !== JSON.stringify(fresh.gateManifest)) return { stale: true, reason: "manifest 漂移" };
  if (JSON.stringify(curMeta) !== JSON.stringify(fresh.meta)) return { stale: true, reason: "build-meta 漂移" };
  return { stale: false };
}

/** Store-only zip (no dependencies): a directory becomes dist/bundles/<id>-<version>.zip. */
function packZip(bundle, dirOverride) {
  const dir = dirOverride || path.join(ROOT, "public", "bundles", bundle.id);
  if (!fs.existsSync(dir)) throw new Error("bundle " + bundle.id + " 还没构建过");
  const manifest = JSON.parse(fs.readFileSync(path.join(dir, "manifest.json"), "utf8"));
  const files = [];
  (function walk(d) {
    for (const f of fs.readdirSync(d, { withFileTypes: true })) {
      const p = path.join(d, f.name);
      if (f.isDirectory()) walk(p);
      else files.push(p);
    }
  })(dir);
  // CRC-32 is the only checksum a store-only zip carries.
  const CRC_TABLE = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = (c & 1) ? (0xEDB88320 ^ (c >>> 1)) : (c >>> 1);
    CRC_TABLE[n] = c;
  }
  const crc32 = (buf) => {
    let c = 0xFFFFFFFF;
    for (let i = 0; i < buf.length; i++) c = CRC_TABLE[(c ^ buf[i]) & 0xFF] ^ (c >>> 8);
    return (c ^ 0xFFFFFFFF) >>> 0;
  };
  const chunks = [];
  const central = [];
  let offset = 0;
  const version = String(manifest.version || "0.0.0");
  for (const abs of files) {
    const rel = path.relative(dir, abs).replace(/\\/g, "/");
    const data = fs.readFileSync(abs);
    const nameBuf = Buffer.from(rel, "utf8");
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);      // version needed
    local.writeUInt16LE(0x0800, 6);  // UTF-8 flag
    local.writeUInt16LE(0, 8);       // method: store
    local.writeUInt16LE(0, 10); local.writeUInt16LE(0, 12); // time/date
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(nameBuf.length, 26);
    local.writeUInt16LE(0, 28);
    chunks.push(local, nameBuf, data);
    const cd = Buffer.alloc(46);
    cd.writeUInt32LE(0x02014b50, 0);
    cd.writeUInt16LE(20, 4); cd.writeUInt16LE(20, 6);
    cd.writeUInt16LE(0x0800, 8);
    cd.writeUInt16LE(0, 10);
    cd.writeUInt32LE(crc, 16);
    cd.writeUInt32LE(data.length, 20);
    cd.writeUInt32LE(data.length, 24);
    cd.writeUInt16LE(nameBuf.length, 28);
    cd.writeUInt32LE(offset, 42);
    central.push(Buffer.concat([cd, nameBuf]));
    offset += 30 + nameBuf.length + data.length;
  }
  const cdBuf = Buffer.concat(central);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(files.length, 8);
  eocd.writeUInt16LE(files.length, 10);
  eocd.writeUInt32LE(cdBuf.length, 12);
  eocd.writeUInt32LE(offset, 16);
  const zip = Buffer.concat([...chunks, cdBuf, eocd]);
  const outDir = path.join(ROOT, "dist", "bundles");
  fs.mkdirSync(outDir, { recursive: true });
  const outPath = path.join(outDir, bundle.id + "-" + version + ".zip");
  fs.writeFileSync(outPath, zip);
  return outPath;
}

async function main() {
  const argv = process.argv.slice(2);
  const has = (n) => argv.includes(n);
  // Production compression is an explicit switch, never the default: env var for release scripts
  // that already pass a long flag list, `--minify` for local runs.
  const minify = has("--minify") || /^(?:1|true|yes)$/i.test(process.env.OWNCHAT_BUNDLE_MINIFY || "");
  const reg = readRegistry();
  const esbuild = await loadEsbuild();
  const trustGate = await loadTrustGate();
  // Trust-gate context: no capability statuses (no registered bundle requests one — a bundle that
  // starts asking would be rejected as UNKNOWN_CAPABILITY until the L1c status list is wired in,
  // which is the fail-closed direction we want while admission is still build-time only) but the
  // full id universe, because gate 4 only honours ids flagged builtin:true in bundles.json. Public
  // keys are loaded lazily (after the esbuild probe) so a missing key file cannot turn a plain
  // skip-on-CI run red; when a build actually happens, a broken key source is a hard error.
  const makeCtx = () => ({
    capabilities: [],
    capabilityIds: ["workspace", "network", "pcToken", "storage"],
    slots: [],
    builtinIds: reg.bundles.filter((b) => b.builtin).map((b) => b.id),
    publicKeys: readTrustKeys(),
    // The Ed25519 primitives. The gate cannot import node:crypto itself — it is also emitted into
    // the page, where a bare node: import is a SyntaxError that removes the whole artifact — so the
    // build supplies the Node implementation here. Omitted = signed bundles deny with
    // TRUST_UNVERIFIED, which is why every build-time ctx carries it.
    crypto: nodeCryptoPort,
  });
  if (has("--pack")) {
    const id = argv[argv.indexOf("--pack") + 1];
    const bundle = reg.bundles.find((b) => b.id === id);
    if (!bundle) { console.error("✗ 未知 bundle：" + id); process.exit(1); }
    if (!esbuild) { console.error("✗ esbuild 不可用（私有树 npm ci --prefix tooling/typecheck，公开镜像 npm ci --prefix tooling/build）"); process.exit(1); }
    await buildOne(esbuild, bundle, trustGate, makeCtx(), { minify }); // 先保证产物新鲜
    const zip = packZip(bundle);
    console.log("[tooling/l0/bundle] --pack " + id + " → " + path.relative(ROOT, zip) + "（" + fs.statSync(zip).size + " 字节，store 型 zip）");
    return;
  }
  if (!esbuild) {
    console.log("[tooling/l0/bundle] esbuild 不可用（tooling/typecheck 或 tooling/build 下 npm ci）——跳过（CI 同款降级）");
    if (has("--write")) process.exit(1); // --write 在降级态必须红（不许静默假绿）
    return;
  }
  const ctx = makeCtx();
  let stale = 0;
  for (const b of reg.bundles) {
    if (has("--write")) {
      const r = await buildOne(esbuild, b, trustGate, ctx, { minify });
      const v = await verifyOne(esbuild, b, trustGate, ctx, { minify });
      console.log("  ~ " + b.id + " → public/bundles/" + b.id + "/" + path.basename(r.outfile) + "（hash " + r.meta.hash + (minify ? " · minify" : "") + " · trust " + r.meta.trustVerdict.verdict + "）" + (v.stale ? " ✗ 幂等失败" : " · 幂等 ✓"));
      if (v.stale) stale++;
    } else {
      const v = await verifyOne(esbuild, b, trustGate, ctx, { minify });
      console.log("  " + (v.stale ? "✗ 漂移" : "✓ 同步") + "  " + b.id + (v.stale ? "（" + v.reason + "）" : ""));
      if (v.stale) stale++;
    }
  }
  if (has("--write")) {
    console.log(stale ? "[tooling/l0/bundle] ✗ " + stale + " 个 bundle 幂等失败" : "[tooling/l0/bundle] --write 完成（" + reg.bundles.length + " 个 bundle）");
    if (stale) process.exit(1);
  } else {
    console.log(stale ? "[tooling/l0/bundle] ✗ " + stale + " 个 bundle 与源脱钩：跑 node tooling/l0/bundle.mjs --write" : "[tooling/l0/bundle] 全部同步（" + reg.bundles.length + " 个）");
    if (stale) process.exit(1);
  }
}

export { buildOne, verifyOne, packZip, readRegistry, readTrustKeys, artifactDigest, lfHash, loadEsbuild, loadTrustGate };

const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch((e) => { console.error("[tooling/l0/bundle] ✗", e && e.message ? e.message : e); process.exit(1); });
}
