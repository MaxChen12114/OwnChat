// server/ui-bundle.mjs — the desktop UI bundle store: download, verify, switch atomically, roll back.
//
// Two independent channels, both signed by the same minisign key the Tauri updater already trusts:
//
//   · source = "site"     (private build)   signed manifest from the private site, files fetched
//                                           per file from that site (only changed bytes).
//   · source = "release"  (public build)    signed manifest + ui-bundle.zip from the SAME repository
//                                           the updater endpoint names; no site, no domain.
//
// The channel comes from ui-bundle.config.json (site|release) + the app's own tauri.conf.json updater
// endpoint (repository). stage-host snapshots the resolved plan into host-info.json; a repo checkout
// resolves it on the fly. Nothing here hardcodes a domain.
//
// Store layout under the data directory:
//   <data>/ui/current.json                 pointer: { version, origin, previous, installedAt }
//   <data>/ui/manifests/<version>.json     the signed manifest the version was installed from
//   <data>/ui/<version>/…                  the verified file tree (served as the web root)
//   <data>/ui/last-error.json              why the last update attempt failed (survives restarts)
//
// Invariants this module exists to keep:
//   · a failed/tampered/offline update never damages the currently served version;
//   · the tree is only renamed into place after EVERY file passed size + sha256;
//   · without a valid signature nothing installs (the UI runs with local execution privileges);
//   · a version whose manifest requires a newer host (minHost) is refused, not "tried anyway";
//   · files already present in the seed/current tree are reused by content hash, so an update only
//     transfers what actually changed (site: per file; release: per zip entry via Range);
//   · when the version store is missing/corrupt the bundled installer page is served instead;
//   · the installer page and the remote build are the same bytes → the seed version is adopted
//     without downloading, so first launch works offline.
//
// The HTTP surface lives in server/local.mjs (/__ui/status, /__ui/update, /__ui/rollback); this
// module only owns state and files.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import {
  MANIFEST_FILE,
  MANIFEST_SIG_SUFFIX,
  MAX_MANIFEST_JSON_BYTES,
  isTrustedAssetRedirect,
  loadUiBundleConfig,
  normalizeUiSource,
  parseManifestBytes,
  resolveUiSource,
  satisfiesMinHost,
  sha256File,
  validateManifest,
} from "./ui-manifest.mjs";
import { verifySignature } from "./minisign.mjs";
import { extractZipForManifest, openRemoteZip } from "./ui-zip.mjs";

const POINTER_FILE = "current.json";
const SEED_FILE = "ui-seed.json";
const HOST_INFO_FILE = "host-info.json";
const LAST_ERROR_FILE = "last-error.json";
const VERSION_RE = /^u-[0-9a-f]{16}$/;
const DEFAULT_TIMEOUT_MS = 15000;
const DEFAULT_ZIP_TIMEOUT_MS = 120000;
const DEFAULT_CONCURRENCY = 8;

// ─────────────────────────── app-side files ───────────────────────────

/**
 * Host version + updater public key + the resolved UI channel, from the file stage-host generates.
 * In a repo checkout (running `node server/local.mjs` by hand) the same facts are read from
 * tauri.conf.json — still one source, the app's own config.
 */
export function loadHostInfo(appRoot, config = null) {
  const staged = path.join(appRoot, HOST_INFO_FILE);
  if (fs.existsSync(staged)) {
    try {
      const info = JSON.parse(fs.readFileSync(staged, "utf8"));
      return normalizeHostInfo(info, staged, config, appRoot);
    } catch (e) {
      return { error: `读取 ${staged} 失败：${(e && e.message) || e}`, version: null, pubkey: null, uiSource: null };
    }
  }
  const conf = path.join(appRoot, "src-tauri", "tauri.conf.json");
  if (fs.existsSync(conf)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(conf, "utf8"));
      return normalizeHostInfo({
        schema: 2,
        version: parsed.version,
        pubkey: parsed.plugins && parsed.plugins.updater ? parsed.plugins.updater.pubkey : null,
      }, conf, config, appRoot);
    } catch (e) {
      return { error: `读取 ${conf} 失败：${(e && e.message) || e}`, version: null, pubkey: null, uiSource: null };
    }
  }
  return { error: "缺少 host-info.json（安装包不完整），也无法回退到 src-tauri/tauri.conf.json", version: null, pubkey: null, uiSource: null };
}

function normalizeHostInfo(raw, source, config, appRoot) {
  const version = typeof raw.version === "string" ? raw.version.trim() : "";
  const pubkey = typeof raw.pubkey === "string" ? raw.pubkey.trim() : "";
  let uiSource = null;
  let uiSourceError = null;
  try {
    if (raw.uiSource) {
      uiSource = normalizeUiSource(raw.uiSource);
    } else if (config) {
      // A host-info written by an older stage-host (or hand-made) still resolves from tauri.conf.
      uiSource = resolveUiSource(config, path.join(appRoot, "src-tauri"));
    }
  } catch (e) {
    uiSourceError = `UI 渠道解析失败：${(e && e.message) || e}`;
  }
  if (!uiSource && !uiSourceError && typeof raw.uiSourceError === "string" && raw.uiSourceError) {
    uiSourceError = raw.uiSourceError;
  }
  const base = {
    version: version || null,
    pubkey: pubkey || null,
    uiSource,
    source,
    error: version && pubkey ? null : `${source} 缺 version/pubkey`,
  };
  if (uiSourceError) base.uiSourceError = uiSourceError;
  return base;
}

function writeJsonAtomic(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}-${crypto.randomBytes(4).toString("hex")}`;
  fs.writeFileSync(tmp, JSON.stringify(value, null, 2) + "\n", "utf8");
  try {
    fs.renameSync(tmp, file);
  } catch (e) {
    // Windows cannot rename over an existing file; the unlink window is tiny and the pointer was
    // already unreadable if we are here only because of EEXIST/EPERM.
    try { fs.rmSync(file, { force: true }); } catch (ignored) {}
    fs.renameSync(tmp, file);
  }
}

function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, "utf8"));
  } catch (e) {
    return null;
  }
}

function encodeManifestPathForUrl(relPath) {
  return relPath.split("/").map((seg) => encodeURIComponent(seg)).join("/");
}

function messageOf(error) {
  return (error && (error.message || error.reason)) || String(error);
}

function hashKey(file) {
  return `${file.sha256}:${file.size}`;
}

// ─────────────────────────── manager ───────────────────────────

/**
 * @param {object} options
 * @param {string} options.appRoot      app root (contains public/, ui-seed.json, host-info.json)
 * @param {string} options.dataDir      writable data home; the store lives at <dataDir>/ui
 * @param {object|null} options.config  parsed ui-bundle.config.json (null = disabled)
 * @param {object|null} options.hostInfo result of loadHostInfo()
 * @param {object=} options.source      resolved channel plan override (tests / operator diagnostics)
 * @param {string=} options.manifestUrl override the manifest URL (signature/bundle sibling URLs follow)
 * @param {Function=} options.fetchImpl  injectable for tests (defaults to global fetch)
 * @param {Function=} options.now        injectable clock (ISO timestamps in tests)
 * @param {object=} options.log          { info, warn, error }
 */
export function createUiBundleManager(options) {
  const appRoot = path.resolve(options.appRoot);
  const dataDir = path.resolve(options.dataDir);
  const config = options.config || null;
  const hostInfo = options.hostInfo || { version: null, pubkey: null, error: "未加载宿主信息", uiSource: null };
  let source = options.source || hostInfo.uiSource || null;
  if (config && options.manifestUrl) {
    // Operator override: one URL, siblings derived from it (site files share its origin). This is
    // the `--ui-manifest-url` escape hatch for self-hosted/diagnostic runs; it wins over host-info.
    source = sourceFromManifestUrl(String(options.manifestUrl), config);
  }
  if (source) {
    try {
      source = normalizeUiSource(source);
    } catch (e) {
      source = null;
      hostInfo.uiSourceError = `UI 渠道不可用：${(e && e.message) || e}`;
    }
  }
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now || (() => new Date().toISOString());
  const timeoutMs = Number(options.timeoutMs || DEFAULT_TIMEOUT_MS);
  const zipTimeoutMs = Number(options.zipTimeoutMs || DEFAULT_ZIP_TIMEOUT_MS);
  const concurrency = Math.max(1, Math.min(32, Number(options.concurrency || DEFAULT_CONCURRENCY)));
  const log = options.log || console;

  const uiRoot = path.join(dataDir, "ui");
  const storeDir = uiRoot;
  const pointerPath = path.join(uiRoot, POINTER_FILE);
  const manifestsDir = path.join(uiRoot, "manifests");
  const lastErrorPath = path.join(uiRoot, LAST_ERROR_FILE);
  const bundledDir = path.join(appRoot, "public");
  const seedPath = path.join(appRoot, SEED_FILE);

  /** @type {{version:string, origin:"store"|"seed", manifest:object, installedAt:string|null}|null} */
  let current = null;
  let previous = null;
  let pointer = null;
  let seed = null; // validated seed manifest
  let seedOk = false;
  let lastError = null;
  let pending = null;

  function versionDir(version) {
    if (!VERSION_RE.test(String(version))) throw new Error(`非法版本目录名：${version}`);
    return path.join(storeDir, version);
  }

  function manifestPath(version) {
    if (!VERSION_RE.test(String(version))) throw new Error(`非法版本号：${version}`);
    return path.join(manifestsDir, version + ".json");
  }

  function rootOf(entry) {
    if (!entry) return bundledDir;
    return entry.origin === "seed" ? bundledDir : versionDir(entry.version);
  }

  function writeLastError(message) {
    lastError = message || null;
    try {
      if (lastError) writeJsonAtomic(lastErrorPath, { schema: 1, at: now(), error: lastError });
      else fs.rmSync(lastErrorPath, { force: true });
    } catch (e) {
      log.warn(`[ui-bundle] 写 last-error 失败：${messageOf(e)}`);
    }
  }

  function readLastError() {
    const parsed = readJson(lastErrorPath);
    return parsed && typeof parsed.error === "string" ? parsed.error : null;
  }

  async function verifyTree(root, manifest) {
    const problems = [];
    for (const file of manifest.files) {
      const abs = path.join(root, ...file.path.split("/"));
      let stat;
      try {
        stat = fs.statSync(abs);
      } catch (e) {
        problems.push(`${file.path} 缺失`);
        if (problems.length >= 5) break;
        continue;
      }
      if (!stat.isFile()) {
        problems.push(`${file.path} 不是文件`);
        if (problems.length >= 5) break;
        continue;
      }
      if (stat.size !== file.size) {
        problems.push(`${file.path} 大小不符（${stat.size} != ${file.size}）`);
        if (problems.length >= 5) break;
        continue;
      }
      let digest;
      try {
        digest = await sha256File(abs);
      } catch (e) {
        problems.push(`${file.path} 读取失败`);
        if (problems.length >= 5) break;
        continue;
      }
      if (digest !== file.sha256) {
        problems.push(`${file.path} sha256 不符`);
        if (problems.length >= 5) break;
      }
    }
    return { ok: problems.length === 0, problems };
  }

  /** Load + validate a stored manifest; returns null when absent/corrupt. */
  function readStoredManifest(version) {
    const parsed = readJson(manifestPath(version));
    if (!parsed) return null;
    try {
      return validateManifest(parsed, config ? { entry: config.entry } : undefined);
    } catch (e) {
      return null;
    }
  }

  async function resolveEntry(version, origin) {
    if (!VERSION_RE.test(String(version || ""))) return null;
    if (origin === "seed") {
      if (!seedOk || seed.version !== version) return null;
      return { version, origin: "seed", manifest: seed, installedAt: null };
    }
    if (origin !== "store") return null;
    const manifest = readStoredManifest(version);
    if (!manifest) return null;
    const dir = versionDir(version);
    if (!fs.existsSync(dir)) return null;
    const verdict = await verifyTree(dir, manifest);
    if (!verdict.ok) {
      log.warn(`[ui-bundle] 版本 ${version} 校验失败，忽略：${verdict.problems.join("；")}`);
      return null;
    }
    return { version, origin: "store", manifest, installedAt: null };
  }

  function writePointer(nextCurrent, nextPrevious) {
    if (!nextCurrent) {
      pointer = { schema: 2, version: null, origin: null, installedAt: null, previous: null };
      writeJsonAtomic(pointerPath, pointer);
      return;
    }
    if (!nextCurrent.installedAt) {
      const same = pointer && pointer.origin === nextCurrent.origin && pointer.version === nextCurrent.version;
      nextCurrent.installedAt = (same && pointer.installedAt) || now();
    }
    pointer = {
      schema: 2,
      version: nextCurrent.version,
      origin: nextCurrent.origin,
      installedAt: nextCurrent.installedAt,
      previous: nextPrevious ? { version: nextPrevious.version, origin: nextPrevious.origin } : null,
    };
    writeJsonAtomic(pointerPath, pointer);
  }

  /** Remove every version directory and manifest that is neither current nor previous. */
  function cleanup() {
    const keep = new Set();
    for (const entry of [current, previous]) {
      if (!entry) continue;
      if (entry.origin === "store") keep.add(entry.version);
    }
    let removed = 0;
    let entries = [];
    try { entries = fs.readdirSync(storeDir, { withFileTypes: true }); } catch (e) { return { removed }; }
    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const name = entry.name;
      const isVersion = VERSION_RE.test(name);
      const isTmp = name.startsWith(".tmp-");
      if (!isVersion && !isTmp) continue;
      if (isVersion && keep.has(name)) continue;
      try {
        fs.rmSync(path.join(storeDir, name), { recursive: true, force: true });
        removed++;
      } catch (e) {
        log.warn(`[ui-bundle] 清理 ${name} 失败：${messageOf(e)}`);
      }
    }
    try {
      for (const file of fs.readdirSync(manifestsDir)) {
        if (!/^u-[0-9a-f]{16}\.json$/.test(file)) continue;
        const version = file.slice(0, -5);
        if (!keep.has(version)) fs.rmSync(path.join(manifestsDir, file), { force: true });
      }
    } catch (e) {
      /* manifests dir absent: nothing to clean */
    }
    return { removed };
  }

  async function loadSeed() {
    seed = null;
    seedOk = false;
    if (!fs.existsSync(seedPath)) return;
    try {
      const manifest = validateManifest(JSON.parse(fs.readFileSync(seedPath, "utf8")), { entry: config ? config.entry : undefined });
      const verdict = await verifyTree(bundledDir, manifest);
      if (!verdict.ok) {
        log.warn(`[ui-bundle] 安装包内 seed 校验失败：${verdict.problems.join("；")}`);
        return;
      }
      seed = manifest;
      seedOk = true;
      log.info(`[ui-bundle] seed = ${manifest.version}（安装包内页面，${manifest.files.length} 个文件）`);
    } catch (e) {
      log.warn(`[ui-bundle] 读取 ${seedPath} 失败：${messageOf(e)}`);
    }
  }

  async function init() {
    fs.mkdirSync(storeDir, { recursive: true });
    fs.mkdirSync(manifestsDir, { recursive: true });
    lastError = readLastError();
    await loadSeed();

    const rawPointer = readJson(pointerPath);
    // schema 1 (the first implementation) stored the tree location under `source`; accept it as
    // `origin` once and rewrite as schema 2 — a data migration, not a second code path.
    const plausiblePointer = rawPointer && typeof rawPointer === "object" && (() => {
      const origin = rawPointer.origin || rawPointer.source;
      return (rawPointer.version === null && !origin)
        || (VERSION_RE.test(String(rawPointer.version)) && (origin === "store" || origin === "seed"));
    })();
    pointer = plausiblePointer ? {
      schema: 2,
      version: rawPointer.version || null,
      origin: rawPointer.origin || rawPointer.source || null,
      installedAt: rawPointer.installedAt || null,
      previous: rawPointer.previous ? {
        version: rawPointer.previous.version,
        origin: rawPointer.previous.origin || rawPointer.previous.source || null,
      } : null,
    } : null;
    if (rawPointer && !plausiblePointer) writeLastError("current.json 损坏，已回退到安装包内页面");

    // Validate the pointed-at version, then the previous, then the seed, in that order. "Automatically
    // fall back" means never serving a half-installed tree just because a pointer names it.
    let resolved = null;
    if (pointer && pointer.version) resolved = await resolveEntry(pointer.version, pointer.origin);
    let resolvedPrevious = null;
    const p = pointer && pointer.previous;
    if (p && p.version && (p.origin === "store" || p.origin === "seed")) resolvedPrevious = await resolveEntry(p.version, p.origin);
    if (!resolved && resolvedPrevious) {
      // The current version broke (disk corruption, interrupted cleanup): promote the previous one.
      writeLastError(`当前版本 ${pointer.version} 不可用，已回退到 ${resolvedPrevious.version}`);
      resolved = resolvedPrevious;
      resolvedPrevious = null;
    }
    if (!resolved && seedOk) {
      resolved = { version: seed.version, origin: "seed", manifest: seed, installedAt: null };
      if (pointer && pointer.version && !lastError) writeLastError(`未找到可用下载版本，已采用安装包内页面 ${seed.version}`);
    }
    if (!resolved && !seedOk) {
      writeLastError("没有可用 UI：下载版本与安装包内页面都不可用");
    }

    current = resolved;
    previous = resolvedPrevious && resolved && resolvedPrevious.version === resolved.version ? null : resolvedPrevious;
    writePointer(current, previous);
    cleanup();
    return status();
  }

  function status() {
    return {
      schema: 2,
      ok: config !== null && hostInfo.version !== null && hostInfo.pubkey !== null && source !== null,
      ready: current !== null,
      downloaded: current !== null && current.origin === "store",
      version: current ? current.version : null,
      origin: current ? current.origin : "bundled",
      source: source ? source.source : null,
      previous: previous ? previous.version : null,
      previousOrigin: previous ? previous.origin : null,
      pending: pending !== null,
      hostVersion: hostInfo.version || null,
      minHost: current && current.manifest ? current.manifest.minHost : (seed ? seed.minHost : null),
      seedVersion: seed ? seed.version : null,
      installedAt: current ? current.installedAt : null,
      manifestUrl: source ? source.manifestUrl : null,
      signatureUrl: source ? source.signatureUrl : null,
      bundleUrl: source ? source.bundleUrl : null,
      siteBase: source ? source.siteBase : null,
      uiTag: source ? source.uiTag : null,
      lastError,
      channelError: source ? null : (hostInfo.uiSourceError || hostInfo.error || "UI 渠道未解析"),
    };
  }

  function currentRoot() {
    const root = rootOf(current);
    // A version directory deleted out from under a running sidecar must degrade to the bundled page,
    // not 503 the whole app.
    try {
      return fs.existsSync(root) ? root : bundledDir;
    } catch (e) {
      return bundledDir;
    }
  }

  function entryName() {
    return (current && current.manifest && current.manifest.entry) || (config && config.entry) || "index.html";
  }

  // ───────────── update ─────────────

  function fetchSignal(ms = timeoutMs) {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(ms);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), ms).unref?.();
    return controller.signal;
  }

  async function fetchBytes(url, label, limit = MAX_MANIFEST_JSON_BYTES) {
    let response;
    try {
      response = await fetchImpl(url, {
        method: "GET",
        cache: "no-store",
        redirect: "follow",
        signal: fetchSignal(),
        headers: { accept: "application/json, application/octet-stream;q=0.9, */*;q=0.1" },
      });
    } catch (e) {
      throw new Error(`${label} 请求失败：${messageOf(e)}`);
    }
    if (!response || !response.ok) throw new Error(`${label} 返回 HTTP ${response ? response.status : "无响应"}`);
    const finalUrl = response.url ? new URL(response.url) : new URL(String(url));
    if (!isTrustedAssetRedirect(url, finalUrl)) throw new Error(`${label} 被重定向到不受信任的源（${finalUrl.origin}）`);
    if (Number(response.headers.get("content-length") || 0) > limit) throw new Error(`${label} 超过大小上限`);
    if (!response.body) return Buffer.alloc(0);
    // Bounded streaming read: a server that lies about content-length must not be able to make the
    // sidecar allocate an unbounded buffer.
    const reader = response.body.getReader();
    const chunks = [];
    let total = 0;
    try {
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        total += value.byteLength;
        if (total > limit) {
          try { await reader.cancel(); } catch (ignored) {}
          throw new Error(`${label} 超过大小上限`);
        }
        chunks.push(Buffer.from(value));
      }
    } catch (e) {
      if (String(e && e.message).includes("超过大小上限")) throw e;
      throw new Error(`${label} 读取响应失败：${messageOf(e)}`);
    }
    return Buffer.concat(chunks);
  }

  async function fetchManifestAndSignature() {
    if (!source) throw new Error(status().channelError || "UI 渠道未解析");
    const manifestBytes = await fetchBytes(source.manifestUrl, "manifest");
    const sigBytes = await fetchBytes(source.signatureUrl, "manifest 签名", 16 * 1024);
    const verdict = verifySignature(manifestBytes, sigBytes.toString("utf8"), hostInfo.pubkey);
    if (!verdict.ok) throw new Error(`manifest 签名校验失败：${verdict.reason}`);
    const manifest = parseManifestBytes(manifestBytes, config ? { entry: config.entry } : undefined);
    return manifest;
  }

  /**
   * Hash index over the trees that are already verified locally: seed + current + previous. Copying
   * a same-hash file is not a trust shortcut — the copy is re-hashed after the copy, and the final
   * tree is verified against the signed manifest before it is switched in.
   */
  function reusableIndex() {
    const roots = [];
    if (seedOk && seed) roots.push({ root: bundledDir, manifest: seed });
    for (const entry of [current, previous]) {
      if (!entry || entry.origin !== "store" || !entry.manifest) continue;
      const root = versionDir(entry.version);
      try {
        if (fs.existsSync(root)) roots.push({ root, manifest: entry.manifest });
      } catch (e) { /* missing root: not reusable */ }
    }
    const index = new Map();
    for (const { root, manifest } of roots) {
      for (const file of manifest.files) {
        const key = hashKey(file);
        if (index.has(key)) continue;
        const abs = path.join(root, ...file.path.split("/"));
        try {
          if (fs.statSync(abs).isFile()) index.set(key, abs);
        } catch (e) { /* gone: skip */ }
      }
    }
    return index;
  }

  /** Copy every manifest file that already exists locally (by hash); returns the unresolved list. */
  async function composeLocal(manifest, tmpDir) {
    const index = reusableIndex();
    const missing = [];
    let copied = 0;
    for (const file of manifest.files) {
      const candidate = index.get(hashKey(file));
      if (!candidate) { missing.push(file); continue; }
      const abs = path.join(tmpDir, ...file.path.split("/"));
      try {
        fs.mkdirSync(path.dirname(abs), { recursive: true });
        fs.copyFileSync(candidate, abs);
        const digest = await sha256File(abs);
        if (digest !== file.sha256) {
          fs.rmSync(abs, { force: true });
          missing.push(file);
          continue;
        }
        copied++;
      } catch (e) {
        missing.push(file);
      }
    }
    return { missing, copied };
  }

  async function finalizeVersion(manifest, tmpDir) {
    const finalDir = versionDir(manifest.version);
    if (fs.existsSync(finalDir)) {
      const existing = await verifyTree(finalDir, manifest);
      if (existing.ok) {
        fs.rmSync(tmpDir, { recursive: true, force: true });
        return finalDir;
      }
      fs.rmSync(finalDir, { recursive: true, force: true });
    }
    fs.renameSync(tmpDir, finalDir);
    return finalDir;
  }

  /** site channel: fetch only the files that could not be reused, straight from the site. */
  async function downloadVersionSite(manifest) {
    const base = new URL(source.manifestUrl);
    const tmpDir = path.join(storeDir, `.tmp-${manifest.version}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      const composed = await composeLocal(manifest, tmpDir);
      if (composed.copied > 0) log.info(`[ui-bundle] 复用本地文件 ${composed.copied}/${manifest.files.length}`);
      let done = 0;
      const queue = composed.missing.slice();
      const worker = async () => {
        for (;;) {
          const file = queue.shift();
          if (!file) return;
          const url = new URL(encodeManifestPathForUrl(file.path), base);
          if (url.origin !== base.origin) throw new Error(`文件 URL 跨源：${file.path}`);
          const bytes = await fetchBytes(url.toString(), file.path, Math.max(file.size + 1, 1024));
          if (bytes.length !== file.size) throw new Error(`${file.path} 大小不符（${bytes.length} != ${file.size}）`);
          const digest = crypto.createHash("sha256").update(bytes).digest("hex");
          if (digest !== file.sha256) throw new Error(`${file.path} sha256 不符`);
          const abs = path.join(tmpDir, ...file.path.split("/"));
          fs.mkdirSync(path.dirname(abs), { recursive: true });
          fs.writeFileSync(abs, bytes);
          done++;
          if (done % 25 === 0) log.info(`[ui-bundle] 下载 ${done}/${queue.length + done}`);
        }
      };
      await Promise.all(Array.from({ length: Math.min(concurrency, queue.length) }, worker));
      return await finalizeVersion(manifest, tmpDir);
    } catch (e) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (ignored) {}
      throw e;
    }
  }

  /** release channel: signed manifest + ui-bundle.zip from our own repository; no site involved. */
  async function downloadVersionRelease(manifest) {
    if (!source.bundleUrl) throw new Error("release 渠道缺少 ui-bundle.zip 地址");
    const tmpDir = path.join(storeDir, `.tmp-${manifest.version}-${process.pid}-${crypto.randomBytes(4).toString("hex")}`);
    fs.mkdirSync(tmpDir, { recursive: true });
    try {
      const composed = await composeLocal(manifest, tmpDir);
      if (composed.missing.length === 0) {
        // Nothing new: the seed/current trees already carry every signed hash. No zip download.
        log.info(`[ui-bundle] 全部 ${manifest.files.length} 个文件可从本地复用，跳过 zip 下载`);
        return await finalizeVersion(manifest, tmpDir);
      }
      if (composed.copied > 0) log.info(`[ui-bundle] 复用本地文件 ${composed.copied}/${manifest.files.length}`);
      const remote = await openRemoteZip(source.bundleUrl, {
        fetchImpl,
        timeoutMs: zipTimeoutMs,
        log,
      });
      // Many missing entries → one whole-asset read beats hundreds of tiny range requests. The
      // verification path is identical (every extracted entry is checked against the manifest).
      if (composed.missing.length > 32 || composed.missing.length * 2 > manifest.files.length) {
        log.info(`[ui-bundle] 缺失 ${composed.missing.length} 个文件，整包读取 zip`);
        await remote.readAll();
      }
      const missingPaths = new Set(composed.missing.map((f) => f.path));
      const skip = new Set(manifest.files.map((f) => f.path).filter((p) => !missingPaths.has(p)));
      const result = await extractZipForManifest(remote.entries, manifest, tmpDir, { skip, source: remote });
      log.info(`[ui-bundle] zip 取出 ${result.fetched} 个文件（复用 ${result.skipped} 个）`);
      return await finalizeVersion(manifest, tmpDir);
    } catch (e) {
      try { fs.rmSync(tmpDir, { recursive: true, force: true }); } catch (ignored) {}
      throw e;
    }
  }

  async function downloadVersion(manifest) {
    if (!source) throw new Error(status().channelError || "UI 渠道未解析");
    return source.source === "site" ? downloadVersionSite(manifest) : downloadVersionRelease(manifest);
  }

  /** An old seed version disappears when the installer is upgraded; it cannot be rolled back to. */
  function keepAsPrevious(entry) {
    if (!entry) return null;
    if (entry.origin === "seed") return seedOk && seed && seed.version === entry.version ? entry : null;
    return entry;
  }

  async function installManifest(manifest) {
    const finalDir = versionDir(manifest.version);
    if (fs.existsSync(finalDir)) {
      const existing = await verifyTree(finalDir, manifest);
      if (!existing.ok) fs.rmSync(finalDir, { recursive: true, force: true });
    }
    if (!fs.existsSync(finalDir)) await downloadVersion(manifest);
    writeJsonAtomic(manifestPath(manifest.version), manifest);
    const next = { version: manifest.version, origin: "store", manifest, installedAt: now() };
    const prev = keepAsPrevious(current);
    current = next;
    previous = prev && prev.version !== next.version ? prev : previous;
    writePointer(current, previous);
    writeLastError(null);
    cleanup();
    log.info(`[ui-bundle] 已切换到 ${manifest.version}（${manifest.files.length} 个文件，${source.source}）`);
  }

  function installSeed(seedManifest) {
    const next = { version: seedManifest.version, origin: "seed", manifest: seedManifest, installedAt: pointer && pointer.origin === "seed" && pointer.version === seedManifest.version ? pointer.installedAt : now() };
    if (current && current.version === next.version && current.origin === "seed") return false;
    const prev = keepAsPrevious(current);
    current = next;
    previous = prev && prev.version !== next.version ? prev : null;
    writePointer(current, previous);
    writeLastError(null);
    cleanup();
    log.info(`[ui-bundle] 采用安装包内页面 ${seedManifest.version}（与远端版本一致，不重复下载）`);
    return true;
  }

  async function runUpdate({ force = false } = {}) {
    if (!config) throw new Error("缺少 ui-bundle.config.json，UI 更新被禁用");
    if (!hostInfo.version) throw new Error(`宿主版本未知（${hostInfo.error || "host-info.json 缺失"}）`);
    if (!hostInfo.pubkey) throw new Error(`缺少 updater 公钥（${hostInfo.error || "host-info.json 缺失"}）`);
    if (!source) throw new Error(status().channelError || "UI 渠道未解析");
    const manifest = await fetchManifestAndSignature();
    if (!satisfiesMinHost(hostInfo.version, manifest.minHost)) {
      throw new Error(`宿主 ${hostInfo.version} 低于该 UI 要求的最低版本 ${manifest.minHost}，拒绝安装`);
    }
    if (!force && current && current.version === manifest.version) {
      const verdict = current.origin === "seed" ? { ok: true } : await verifyTree(versionDir(current.version), current.manifest);
      if (verdict.ok) return { ok: true, changed: false, reason: "已是最新版本", manifest: { version: manifest.version } };
    }
    if (seedOk && manifest.version === seed.version) {
      const changed = installSeed(seed);
      return { ok: true, changed, reason: changed ? "远端版本与安装包一致，采用 seed" : "已是最新版本", manifest: { version: manifest.version } };
    }
    await installManifest(manifest);
    return { ok: true, changed: true, reason: "已安装新版本", manifest: { version: manifest.version } };
  }

  async function update(opts = {}) {
    if (pending) return pending;
    pending = (async () => {
      try {
        return await runUpdate(opts);
      } catch (e) {
        const message = messageOf(e);
        writeLastError(message);
        log.warn(`[ui-bundle] 更新失败（保留当前版本）：${message}`);
        return { ok: false, changed: false, error: message };
      } finally {
        pending = null;
      }
    })();
    return pending;
  }

  async function rollback() {
    if (!previous) return { ok: false, changed: false, error: "没有可回滚的上一版本" };
    const verified = await resolveEntry(previous.version, previous.origin);
    if (!verified) {
      const message = `上一版本 ${previous.version} 已不可用，无法回滚`;
      writeLastError(message);
      return { ok: false, changed: false, error: message };
    }
    const old = current;
    current = verified;
    previous = old && old.version !== verified.version ? old : null;
    writePointer(current, previous);
    writeLastError(null);
    cleanup();
    log.info(`[ui-bundle] 已回滚到 ${verified.version}（${verified.origin}）`);
    return { ok: true, changed: true, version: verified.version, origin: verified.origin };
  }

  return {
    init,
    status,
    update,
    rollback,
    currentRoot,
    entryName,
    /** Exposed for tests/diagnostics only; the runtime does not call it. */
    _state: () => ({ current, previous, pointer, seed, seedOk, source }),
  };
}

/** Derive a full channel plan from an operator-supplied manifest URL (diagnostics / self-hosting). */
function sourceFromManifestUrl(manifestUrl, config) {
  const url = new URL(manifestUrl);
  if (config.source === "site") {
    return {
      source: "site",
      uiTag: config.uiTag,
      siteBase: url.origin,
      repoBase: `${url.origin}/`,
      releaseBase: `${url.origin}/`,
      manifestUrl: url.href,
      signatureUrl: url.href + MANIFEST_SIG_SUFFIX,
      bundleUrl: null,
    };
  }
  const base = new URL(".", url).href.replace(/\/$/, "");
  return {
    source: "release",
    uiTag: config.uiTag,
    siteBase: null,
    repoBase: base,
    releaseBase: base,
    manifestUrl: url.href,
    signatureUrl: url.href + MANIFEST_SIG_SUFFIX,
    bundleUrl: `${base}/ui-bundle.zip`,
  };
}

// Re-export the contract loader so callers only import one module. It stays defined (and hashed)
// in ui-manifest.mjs — this is a convenience alias, not a second implementation.
export { loadUiBundleConfig };
export { MANIFEST_FILE, MANIFEST_SIG_SUFFIX };
