#!/usr/bin/env node
// tooling/l0/ui-manifest.mjs — write the downloadable UI manifest (and, when asked, its signature).
//
// This is the build half of the contract defined in server/ui-manifest.mjs. It runs after
// `tooling/l0/dist.mjs` produced the deploy tree (`build/dist/public`), so the manifest describes
// exactly the bytes Cloudflare will serve — not the uncompressed dev tree.
//
//   node tooling/l0/ui-manifest.mjs --write                     # unsigned content fingerprint
//   node tooling/l0/ui-manifest.mjs --write --sign              # sign with TAURI_SIGNING_PRIVATE_KEY
//   node tooling/l0/ui-manifest.mjs --write --signed-source DIR # serve a CI-signed pair (site channel)
//   node tooling/l0/ui-manifest.mjs --check                     # regenerate in memory, compare
//
// Two channels, one writer:
//   · release channel (public): CI signs here and packs the zip; the deploy tree is never involved.
//   · site channel (private): the Worker build has NO key and never signs. It writes the unsigned
//     fingerprint and, when `ui-release/` carries a manifest + signature that match THIS tree byte
//     for byte, copies that pair into the deploy tree so the private app can verify it from the site.
//     If the committed pair is stale, the site serves unsigned bytes and clients safely keep their
//     current version until CI publishes the next signature.
//
// Signatures are deterministic (fixed trusted comment, no timestamp): re-running CI over the same
// manifest must produce the same `.sig`, otherwise the committed pair would change on every run and
// trigger an endless deploy loop.
//
// Exit codes: 0 = written/verified (unsigned is still 0, with a loud warning), 1 = failure/drift.

import fs from "node:fs";
import path from "node:path";
import {
  MANIFEST_FILE,
  MANIFEST_SIG_SUFFIX,
  compileExcludes,
  computeManifestVersion,
  isExcludedPath,
  loadUiBundleConfig,
  resolveMinHost,
  serializeManifest,
  sha256File,
  validateManifest,
} from "../../server/ui-manifest.mjs";
import { loadSecretKey, resolvePrivateKeyInput, signData, verifySignature } from "../../server/minisign.mjs";

const HERE = import.meta.dirname;
const ROOT = path.resolve(HERE, "../..");

function die(message) {
  console.error(`[ui-manifest] ✗ ${message}`);
  process.exit(1);
}

/** Recursively list file paths relative to `dir`, forward slashes, sorted. */
function walk(dir, base = dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    if (e.code === "ENOENT") return out;
    throw e;
  }
  for (const entry of entries) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(abs, base, out);
    else if (entry.isFile()) out.push(path.relative(base, abs).split(path.sep).join("/"));
  }
  return out;
}

/**
 * Build a manifest for one directory.
 * @param {string} dir
 * @param {{entry:string, minHost:string, exclude:string[]}} options
 */
export async function generateManifestFromDir(dir, options) {
  const entry = options.entry || "index.html";
  const minHost = options.minHost;
  if (!minHost) throw new Error("generateManifestFromDir: minHost 缺失");
  const compiled = compileExcludes(options.exclude || []);
  const all = walk(dir).filter((rel) => !isExcludedPath(rel, compiled)).sort();
  if (all.length === 0) throw new Error(`目录是空的：${dir}`);
  if (!all.includes(entry)) throw new Error(`目录缺少 entry 文件：${entry}`);
  const files = [];
  for (const rel of all) {
    const abs = path.join(dir, ...rel.split("/"));
    const stat = fs.statSync(abs);
    const sha256 = await sha256File(abs);
    files.push({ path: rel, size: stat.size, sha256 });
  }
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const manifest = {
    schema: 1,
    version: computeManifestVersion(files),
    entry,
    minHost,
    files,
  };
  // The generator and the verifier must agree; validate our own output before writing it.
  return validateManifest(manifest, { entry });
}

/**
 * Write manifest (+ signature when asked) into `dir`.
 * @returns {{ manifest: object, signed: boolean, manifestPath: string, signaturePath: string }}
 */
export async function writeManifest(dir, manifest, options = {}) {
  const manifestPath = path.join(dir, MANIFEST_FILE);
  const signaturePath = manifestPath + MANIFEST_SIG_SUFFIX;
  const bytes = Buffer.from(serializeManifest(manifest), "utf8");
  fs.writeFileSync(manifestPath, bytes);

  const keyInput = options.privateKey !== undefined
    ? options.privateKey
    : (process.env.TAURI_SIGNING_PRIVATE_KEY || process.env.TAURI_PRIVATE_KEY || "");
  const password = options.password !== undefined
    ? options.password
    : (process.env.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || process.env.TAURI_PRIVATE_KEY_PASSWORD || "");
  // Signing is opt-in. A deploy environment that happens to carry the key must not silently sign
  // (the Worker build is defined as "fingerprint only"); CI says `--sign` explicitly.
  if (options.sign === true) {
    if (!keyInput || !String(keyInput).trim()) throw new Error("要求签名（--sign）但 TAURI_SIGNING_PRIVATE_KEY 为空");
    const secret = loadSecretKey(resolvePrivateKeyInput(keyInput), password);
    const { signature } = signData(bytes, secret, {
      fileName: MANIFEST_FILE,
      trustedComment: options.trustedComment || `version:${manifest.version}\tfile:${MANIFEST_FILE}`,
    });
    fs.writeFileSync(signaturePath, signature);
    return { manifest, signed: true, manifestPath, signaturePath };
  }
  // A stale signature over different bytes is worse than no signature: it makes an unsigned build
  // look signed. Always remove it.
  fs.rmSync(signaturePath, { force: true });
  return { manifest, signed: false, manifestPath, signaturePath };
}

/**
 * Site channel: copy a CI-published signed pair into the deploy tree when — and only when — its
 * manifest is byte-identical to the freshly generated one. This never signs anything; the Worker
 * build has no key. Returns what happened so the build log can say it out loud.
 *
 * @returns {{ applied: boolean, reason: string, version?: string }}
 */
export function overlaySignedManifest(dir, signedSource, options = {}) {
  const sourceDir = path.resolve(signedSource);
  const committedManifest = path.join(sourceDir, MANIFEST_FILE);
  const committedSig = committedManifest + MANIFEST_SIG_SUFFIX;
  if (!fs.existsSync(committedManifest) || !fs.existsSync(committedSig)) {
    return { applied: false, reason: "no committed signed pair" };
  }
  const committed = fs.readFileSync(committedManifest);
  const generated = fs.readFileSync(path.join(dir, MANIFEST_FILE));
  if (!committed.equals(generated)) {
    return { applied: false, reason: "committed manifest does not describe this tree" };
  }
  const pubkey = options.pubkey;
  if (!pubkey) return { applied: false, reason: "no tauri.conf updater pubkey to verify against" };
  const verdict = verifySignature(committed, fs.readFileSync(committedSig, "utf8"), pubkey);
  if (!verdict.ok) return { applied: false, reason: `committed signature invalid: ${verdict.reason}` };
  fs.copyFileSync(committedSig, path.join(dir, MANIFEST_FILE + MANIFEST_SIG_SUFFIX));
  return { applied: true, reason: "committed signed pair matches this tree", version: JSON.parse(committed.toString("utf8")).version };
}

function readPubkey(tauriRoot) {
  try {
    const conf = JSON.parse(fs.readFileSync(path.join(tauriRoot, "tauri.conf.json"), "utf8"));
    return (conf && conf.plugins && conf.plugins.updater && conf.plugins.updater.pubkey) || null;
  } catch (e) {
    return null;
  }
}

function parseArgs(argv) {
  const out = { write: false, check: false, sign: false, noSign: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--write") out.write = true;
    else if (a === "--check") out.check = true;
    else if (a === "--sign") out.sign = true;
    else if (a === "--no-sign") out.noSign = true;
    else if (a === "--dir") out.dir = argv[++i];
    else if (a === "--config") out.config = argv[++i];
    else if (a === "--tauri-root") out.tauriRoot = argv[++i];
    else if (a === "--signed-source") out.signedSource = argv[++i];
    else if (a.startsWith("--")) die(`未知参数：${a}`);
  }
  if (out.sign && out.noSign) die("--sign 与 --no-sign 不能同时给");
  return out;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.write && !args.check) die("用法：node tooling/l0/ui-manifest.mjs --write|--check [--sign|--no-sign] [--dir DIR] [--signed-source DIR]");
  const configPath = path.resolve(args.config || path.join(ROOT, "ui-bundle.config.json"));
  if (path.basename(configPath) !== "ui-bundle.config.json") die("配置文件名必须是 ui-bundle.config.json（sidecar 按固定名字读取）");
  let config;
  try {
    config = loadUiBundleConfig(path.dirname(configPath));
  } catch (e) {
    die((e && e.message) || String(e));
  }
  const tauriRoot = path.resolve(args.tauriRoot || path.join(ROOT, "src-tauri"));
  let minHost;
  try {
    minHost = resolveMinHost(config, tauriRoot);
  } catch (e) {
    die((e && e.message) || String(e));
  }
  const dir = path.resolve(args.dir || path.join(ROOT, "build", "dist", "public"));
  if (!fs.existsSync(dir)) die(`目录不存在：${dir}（先跑 tooling/l0/dist.mjs）`);

  let manifest;
  try {
    manifest = await generateManifestFromDir(dir, { entry: config.entry, minHost, exclude: config.exclude });
  } catch (e) {
    die((e && e.message) || String(e));
  }

  if (args.check) {
    const existingPath = path.join(dir, MANIFEST_FILE);
    if (!fs.existsSync(existingPath)) die(`缺少 ${existingPath}（重跑 --write）`);
    const expected = serializeManifest(manifest);
    const actual = fs.readFileSync(existingPath, "utf8");
    if (actual !== expected) die(`manifest 与目录内容不一致（${manifest.version}）：重跑 --write`);
    const sigPath = existingPath + MANIFEST_SIG_SUFFIX;
    if (fs.existsSync(sigPath)) {
      const pubkey = readPubkey(tauriRoot);
      if (pubkey) {
        const verdict = verifySignature(fs.readFileSync(existingPath), fs.readFileSync(sigPath, "utf8"), pubkey);
        if (!verdict.ok) die(`签名校验失败：${verdict.reason}`);
      }
    }
    console.log(`[ui-manifest] --check 通过：${manifest.version}，${manifest.files.length} 个文件`);
    return;
  }

  const sign = args.sign && !args.noSign;
  const result = await writeManifest(dir, manifest, { sign });
  const size = manifest.files.reduce((sum, f) => sum + f.size, 0);
  console.log(`[ui-manifest] 写入 ${path.relative(ROOT, result.manifestPath).split(path.sep).join("/")}`);
  console.log(`[ui-manifest] version=${manifest.version} minHost=${manifest.minHost} files=${manifest.files.length} bytes=${size}`);
  if (result.signed) console.log("[ui-manifest] 已用 TAURI_SIGNING_PRIVATE_KEY 签名 → ui-manifest.json.sig");
  else console.log("[ui-manifest] 未签名：只作为内容指纹下发（site 渠道由 CI 另行签名）");

  if (!sign) {
    const signedSource = path.resolve(args.signedSource || path.join(ROOT, "ui-release"));
    const overlay = overlaySignedManifest(dir, signedSource, { pubkey: readPubkey(tauriRoot) });
    if (overlay.applied) {
      console.log(`[ui-manifest] 采用 CI 已签名的清单 ${overlay.version}（与本树逐字节一致）→ ui-manifest.json.sig`);
    } else if (args.signedSource || fs.existsSync(signedSource)) {
      console.log(`[ui-manifest] 未采用已签名清单：${overlay.reason}`);
    }
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) {
  main().catch((e) => die((e && e.stack) || e));
}
