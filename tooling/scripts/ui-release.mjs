#!/usr/bin/env node
// tooling/scripts/ui-release.mjs — build, verify, sign and package the UI bundle in CI.
//
// ONE script for both channels; the channel is read from ui-bundle.config.json (the single contract):
//
//   site channel (private repo)
//     1. build the same deploy tree Cloudflare serves (prepare → prod → build --minify → dist)
//     2. generate the content fingerprint and wait until the private site serves the SAME bytes
//        (a Cloudflare deploy can take minutes; mismatches fail loud instead of signing the wrong tree)
//     3. sign the manifest with the private key (TAURI_SIGNING_PRIVATE_KEY) — deterministic bytes
//     4. write the pair into `ui-release/` so the workflow can commit it; the Worker build copies it
//        into the deploy tree on the next push, which is how the site serves a signed manifest
//     5. publish the same pair to the fixed `ui` release (audit copy, downloadable with gh)
//
//   release channel (public repo)
//     1.–3. same
//     4. pack ui-bundle.zip from exactly the manifest's files (deterministic, STORE)
//     5. publish manifest + signature + zip to the fixed `ui` release. No site, no domain.
//
// `--verify-signed` is the post-commit half of the site channel: it polls the site until the pair it
// serves verifies against the app's updater pubkey and describes the tree we just built. The
// workflow runs it after pushing the signature commit.
//
// Usage:
//   node tooling/scripts/ui-release.mjs --build [--out DIR]
//   node tooling/scripts/ui-release.mjs --verify-signed [--site-timeout-ms N]
//
// The workflow only uploads files from --out; it never edits them.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  MANIFEST_FILE,
  MANIFEST_SIG_SUFFIX,
  loadUiBundleConfig,
  resolveMinHost,
  resolveUiSource,
  serializeManifest,
} from "../../server/ui-manifest.mjs";
import { verifySignature as verifyManifestSignature } from "../../server/minisign.mjs";
import { generateManifestFromDir, writeManifest } from "../l0/ui-manifest.mjs";
import { parseZipDirectory, readZipEntry, writeZip } from "../../server/ui-zip.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const DEFAULT_OUT = path.join(ROOT, "build", "ui-release");
const COMMIT_DIR = path.join(ROOT, "ui-release");

function die(message) {
  console.error(`[ui-release] ✗ ${message}`);
  process.exit(1);
}

function info(message) {
  console.log(`[ui-release] ${message}`);
}

function parseArgs(argv) {
  const out = { build: false, verifySigned: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--build") out.build = true;
    else if (a === "--verify-signed") out.verifySigned = true;
    else if (a === "--out") out.out = argv[++i];
    else if (a === "--tree") out.tree = argv[++i];
    else if (a === "--signed-commit-dir") out.commitDir = argv[++i];
    else if (a === "--site-timeout-ms") out.siteTimeoutMs = Number(argv[++i]);
    else if (a === "--site-poll-ms") out.sitePollMs = Number(argv[++i]);
    else if (a === "--config") out.config = argv[++i];
    else if (a === "--tauri-root") out.tauriRoot = argv[++i];
    else if (a.startsWith("--")) die(`未知参数：${a}`);
  }
  return out;
}

function runStep(label, rel, args) {
  info(label);
  const r = spawnSync(process.execPath, [path.join(ROOT, rel), ...args], { cwd: ROOT, stdio: "inherit", env: process.env });
  if (r.status !== 0) die(`${label} 失败（exit ${r.status}）`);
}

/** The exact deploy chain wrangler runs, minus the manifest step (the script writes its own). */
function buildDeployTree() {
  runStep("物化页面产物（prepare）", "tooling/l0/prepare.mjs", []);
  runStep("真语法门（check-syntax）", "tooling/scripts/check-syntax.mjs", []);
  runStep("生产压缩覆盖层（prod）", "tooling/l0/prod.mjs", ["--write"]);
  runStep("压缩字节渲染 boot 行（build --minify）", "tooling/l0/build.mjs", ["--minify", "--write"]);
  runStep("合成部署树（dist）", "tooling/l0/dist.mjs", []);
  const tree = path.join(ROOT, "build", "dist", "public");
  if (!fs.existsSync(tree)) die(`部署树不存在：${tree}`);
  return tree;
}

function readPubkey(tauriRoot) {
  try {
    const conf = JSON.parse(fs.readFileSync(path.join(tauriRoot, "tauri.conf.json"), "utf8"));
    const pubkey = conf && conf.plugins && conf.plugins.updater && conf.plugins.updater.pubkey;
    if (!pubkey) die(`${tauriRoot}/tauri.conf.json 缺少 plugins.updater.pubkey`);
    return pubkey;
  } catch (e) {
    die(`读取 tauri.conf.json 失败：${(e && e.message) || e}`);
  }
}

async function fetchBytes(url, limit, label) {
  let response;
  try {
    response = await fetch(url, { cache: "no-store", redirect: "follow", signal: AbortSignal.timeout(30000) });
  } catch (e) {
    throw new Error(`${label} 请求失败：${(e && e.message) || e}`);
  }
  if (!response.ok) throw new Error(`${label} 返回 HTTP ${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (bytes.length > limit) throw new Error(`${label} 超过大小上限`);
  return bytes;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Wait until the site's unsigned fingerprint is byte-identical to ours. A mismatch means the
 * Cloudflare deploy is behind (or the build is not reproducible); never sign the wrong tree.
 */
async function waitForSiteFingerprint(source, expectedBytes, timeoutMs, pollMs) {
  const started = Date.now();
  let last = "（尚未请求）";
  for (let attempt = 1; ; attempt++) {
    try {
      const bytes = await fetchBytes(source.manifestUrl, 4 * 1024 * 1024, "站点 manifest");
      if (bytes.equals(expectedBytes)) {
        info(`站点清单与本地构建一致（第 ${attempt} 次检查）`);
        return;
      }
      let version = "?";
      try { version = JSON.parse(bytes.toString("utf8")).version || "?"; } catch (e) { /* keep ? */ }
      last = `站点 ${version} != 本地 ${JSON.parse(expectedBytes.toString("utf8")).version}`;
    } catch (e) {
      last = (e && e.message) || String(e);
    }
    if (Date.now() - started > timeoutMs) {
      die(`等待站点清单超时（${Math.round(timeoutMs / 1000)}s）：${last}。Cloudflare 部署完成后重跑本 workflow。`);
    }
    info(`第 ${attempt} 次检查未一致：${last}；${Math.round(pollMs / 1000)}s 后重试`);
    await sleep(pollMs);
  }
}

/**
 * Wait until the site serves a manifest+signature that (a) verifies with the app's updater pubkey
 * and (b) is the exact manifest we built. This is the proof that the signature commit deployed.
 */
async function waitForSignedSite(source, expectedBytes, pubkey, timeoutMs, pollMs) {
  const started = Date.now();
  let last = "（尚未请求）";
  for (let attempt = 1; ; attempt++) {
    try {
      const manifest = await fetchBytes(source.manifestUrl, 4 * 1024 * 1024, "站点 manifest");
      const sig = await fetchBytes(source.signatureUrl, 64 * 1024, "站点签名");
      const verdict = verifyManifestSignature(manifest, sig.toString("utf8"), pubkey);
      if (!verdict.ok) {
        last = `签名未通过：${verdict.reason}`;
      } else if (!manifest.equals(expectedBytes)) {
        last = "站点已签名清单与本次构建不一致";
      } else {
        info(`站点已提供可验证的签名清单（第 ${attempt} 次检查）`);
        return;
      }
    } catch (e) {
      last = (e && e.message) || String(e);
    }
    if (Date.now() - started > timeoutMs) {
      die(`等待站点签名清单超时（${Math.round(timeoutMs / 1000)}s）：${last}`);
    }
    info(`第 ${attempt} 次检查签名：${last}；${Math.round(pollMs / 1000)}s 后重试`);
    await sleep(pollMs);
  }
}

/** Self-check the zip: exact path set, every entry size+sha256 matches the manifest. */
function verifyZipFile(zipPath, manifest) {
  const bytes = fs.readFileSync(zipPath);
  const entries = parseZipDirectory(bytes);
  const want = new Set(manifest.files.map((f) => f.path));
  for (const name of entries.keys()) if (!want.has(name)) die(`zip 多出条目：${name}`);
  for (const file of manifest.files) {
    if (!entries.has(file.path)) die(`zip 缺少条目：${file.path}`);
    const entry = entries.get(file.path);
    if (entry.uncompSize !== file.size) die(`zip 条目大小不符：${file.path}（${entry.uncompSize} != ${file.size}）`);
    const data = readZipEntry(bytes, entry);
    if (data.length !== file.size) die(`zip 条目读取大小不符：${file.path}`);
    const digest = crypto.createHash("sha256").update(data).digest("hex");
    if (digest !== file.sha256) die(`zip 条目 sha256 不符：${file.path}`);
  }
  return { entries: entries.size, bytes: bytes.length };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.build && !args.verifySigned && !args.tree) die("用法：--build（或 --tree DIR）或 --verify-signed");
  const configPath = path.resolve(args.config || path.join(ROOT, "ui-bundle.config.json"));
  if (path.basename(configPath) !== "ui-bundle.config.json") die("配置文件名必须是 ui-bundle.config.json");
  let config;
  try {
    config = loadUiBundleConfig(path.dirname(configPath));
  } catch (e) {
    die((e && e.message) || String(e));
  }
  const tauriRoot = path.resolve(args.tauriRoot || path.join(ROOT, "src-tauri"));
  let source;
  try {
    source = resolveUiSource(config, tauriRoot);
  } catch (e) {
    die(`解析 UI 渠道失败：${(e && e.message) || e}`);
  }
  const pubkey = readPubkey(tauriRoot);
  const timeoutMs = Number(args.siteTimeoutMs || 15 * 60 * 1000);
  const pollMs = Number(args.sitePollMs || 10000);
  const outDir = path.resolve(args.out || DEFAULT_OUT);
  const commitDir = path.resolve(args.commitDir || COMMIT_DIR);

  if (args.verifySigned) {
    if (source.source !== "site") die("--verify-signed 只适用于 site 渠道");
    const committed = path.join(commitDir, MANIFEST_FILE);
    if (!fs.existsSync(committed)) die(`缺少 ${committed}（先跑 --build 并提交）`);
    await waitForSignedSite(source, fs.readFileSync(committed), pubkey, timeoutMs, pollMs);
    info("站点签名清单验证通过");
    return;
  }

  const tree = path.resolve(args.tree || buildDeployTree());
  let manifest;
  try {
    manifest = await generateManifestFromDir(tree, {
      entry: config.entry,
      minHost: resolveMinHost(config, tauriRoot),
      exclude: config.exclude,
    });
  } catch (e) {
    die(`生成清单失败：${(e && e.message) || e}`);
  }
  const manifestBytes = Buffer.from(serializeManifest(manifest), "utf8");
  info(`本地构建：version=${manifest.version} files=${manifest.files.length} minHost=${manifest.minHost}`);

  // Site: the deploy must already serve these exact bytes before anything is signed/published.
  if (source.source === "site") {
    await waitForSiteFingerprint(source, manifestBytes, timeoutMs, pollMs);
  }

  fs.mkdirSync(outDir, { recursive: true });
  const written = await writeManifest(outDir, manifest, { sign: true });
  if (!written.signed) die("没有签名（TAURI_SIGNING_PRIVATE_KEY 为空？）");
  const verdict = verifyManifestSignature(manifestBytes, fs.readFileSync(written.signaturePath, "utf8"), pubkey);
  if (!verdict.ok) die(`自检签名失败：${verdict.reason}`);
  info("签名自检通过（与 tauri.conf updater pubkey 配对）");

  if (source.source === "site") {
    // The committed pair is what the Worker build copies into the deploy tree. Write only when the
    // bytes differ: a no-op run must not create a new commit (and therefore a new deploy).
    fs.mkdirSync(commitDir, { recursive: true });
    const targetManifest = path.join(commitDir, MANIFEST_FILE);
    const targetSig = targetManifest + MANIFEST_SIG_SUFFIX;
    const nextSig = fs.readFileSync(written.signaturePath);
    const unchanged = fs.existsSync(targetManifest)
      && fs.readFileSync(targetManifest).equals(manifestBytes)
      && fs.existsSync(targetSig)
      && fs.readFileSync(targetSig).equals(nextSig);
    fs.writeFileSync(targetManifest, manifestBytes);
    fs.writeFileSync(targetSig, nextSig);
    info(unchanged ? "已签名清单未变化：无需提交（站点已是最新）" : `已写 ${path.relative(ROOT, commitDir)}（需要提交以触发站点部署）`);
    /// Workflow reads this line to decide whether to commit.
    console.log(`[ui-release] commit-needed=${unchanged ? "no" : "yes"}`);
  } else {
    const zipPath = path.join(outDir, "ui-bundle.zip");
    const zip = writeZip(tree, manifest.files, zipPath);
    const check = verifyZipFile(zipPath, manifest);
    info(`已打包 ui-bundle.zip：${check.entries} 个条目 / ${check.bytes} 字节（写盘 ${zip.bytes}）`);
  }

  const size = manifest.files.reduce((sum, f) => sum + f.size, 0);
  info(`产物目录：${path.relative(ROOT, outDir).split(path.sep).join("/")}（树大小 ${size} 字节）`);
  info("下一步由 workflow 上传到固定 ui release" + (source.source === "site" ? "，并提交 ui-release/ 触发站点部署" : ""));
}

main().catch((e) => die((e && e.stack) || e));
