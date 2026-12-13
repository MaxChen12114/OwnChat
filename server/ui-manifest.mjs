// server/ui-manifest.mjs — the one authoritative definition of the downloadable UI bundle.
//
// Why this file is in server/ and not tooling/: the build writes the manifest and the sidecar
// verifies it at runtime. If each side owned its own copy of "how a version is hashed" or "which
// files count as UI", a single drift would produce a bundle that verifies at build time and is
// rejected (or accepted wrongly) at install time. Both import THIS module:
//   · tooling/l0/ui-manifest.mjs   → writes build/dist/public/ui-manifest.json (+ .sig)
//   · src-tauri/scripts/stage-host.mjs → writes the installer seed manifest (ui-seed.json)
//   · server/ui-bundle.mjs         → validates a manifest before touching the version store
//
// Contract (schema 1):
//   {
//     "schema": 1,
//     "version": "u-<16 hex>",            // content hash, deterministic, no commit/env input
//     "entry": "index.html",
//     "minHost": "4.72.0",                // semver of the desktop host that can run this UI
//     "files": [{ "path": "index.html", "size": 123, "sha256": "<64 hex>" }, ...]
//   }
// version = sha256 over the sorted (path, sha256) pairs, first 16 hex, prefixed "u-". Two builds of
// the same bytes therefore produce the same version even on different machines / checkout paths.
//
// Path rules are deliberately strict: a manifest is a list of files the sidecar will write under
// %APPDATA%. Accepting an absolute path, a backslash, a drive letter, a "..", a NUL or a URL
// delimiter would turn "download the UI" into "write anywhere". Everything here fails closed.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";

export const MANIFEST_SCHEMA = 1;
export const MANIFEST_FILE = "ui-manifest.json";
export const MANIFEST_SIG_SUFFIX = ".sig";
export const BUNDLE_FILE = "ui-bundle.zip";
/** Fixed release tag both channels publish UI bundles to (independent from app-v* tags). */
export const DEFAULT_UI_TAG = "ui";
/** Files, not bytes: an absurd count is a hostile manifest, not a slow network. */
export const MAX_MANIFEST_FILES = 5000;
/** 512 MB total. The real UI is single-digit MB; this only stops a hostile manifest. */
export const MAX_MANIFEST_BYTES = 512 * 1024 * 1024;
/** The manifest itself is ~50 KB for the real app; 4 MB is generous and bounded. */
export const MAX_MANIFEST_JSON_BYTES = 4 * 1024 * 1024;

const SHA256_RE = /^[0-9a-f]{64}$/;
const VERSION_RE = /^u-[0-9a-f]{16}$/;

/**
 * GitHub serves release assets through a short-lived redirect to a `*.githubusercontent.com`
 * host. A fetch that starts on github.com may therefore end on that CDN; anything else is a
 * cross-origin redirect and must stay rejected. `server/ui-bundle.mjs` uses this too so site mode
 * (same origin) and release mode (GitHub CDN) share one rule.
 */
export function isTrustedAssetRedirect(initialUrl, finalUrl) {
  try {
    const from = new URL(initialUrl);
    const to = new URL(finalUrl);
    if (from.origin === to.origin) return true;
    if (from.protocol !== "https:" || to.protocol !== "https:") return false;
    if (from.hostname !== "github.com") return false;
    return /(^|\.)githubusercontent\.com$/i.test(to.hostname);
  } catch (e) {
    return false;
  }
}

/** Loopback HTTP is the test/dev exception; every real endpoint must be https. */
function isLoopbackHost(hostname) {
  return hostname === "127.0.0.1" || hostname === "localhost" || hostname === "::1" || hostname === "[::1]";
}

function requireSecureUrl(parsed, label) {
  if (parsed.protocol === "https:") return;
  if (parsed.protocol === "http:" && isLoopbackHost(parsed.hostname)) return;
  throw new Error(`${label} 必须是 https URL（仅回环地址允许 http）：${parsed.href}`);
}

/** Read `ui-bundle.config.json` from the app root and validate its shape. */
export function loadUiBundleConfig(appRoot) {
  const file = path.join(appRoot, "ui-bundle.config.json");
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(`缺少 ${file}（UI 包契约配置是唯一真源）`);
  }
  let cfg;
  try {
    cfg = JSON.parse(raw);
  } catch (e) {
    throw new Error(`${file} 不是合法 JSON：${(e && e.message) || e}`);
  }
  if (!cfg || typeof cfg !== "object" || Array.isArray(cfg)) throw new Error(`${file} 必须是对象`);
  if (cfg.schema !== 1) throw new Error(`${file}: schema 必须是 1`);
  if (typeof cfg.entry !== "string" || !cfg.entry) throw new Error(`${file}: entry 缺失`);
  normalizeManifestPath(cfg.entry);
  if (typeof cfg.minHost !== "string" || !cfg.minHost) throw new Error(`${file}: minHost 缺失（"auto" 表示取 tauri.conf.json 的 version）`);
  if (cfg.minHost !== "auto" && parseSemver(cfg.minHost) === null) {
    throw new Error(`${file}: minHost 不是合法 semver："${cfg.minHost}"`);
  }
  const source = cfg.source === undefined ? "site" : cfg.source;
  if (source !== "site" && source !== "release") {
    throw new Error(`${file}: source 必须是 "site" 或 "release"（当前：${JSON.stringify(cfg.source)}）`);
  }
  // The site channel needs one base URL; the release channel must NOT carry a domain at all
  // (the public tree is domain-free by contract — the release URL is derived from tauri.conf).
  let siteBase = null;
  if (source === "site") {
    if (typeof cfg.siteBase !== "string" || !cfg.siteBase) {
      throw new Error(`${file}: source=site 需要 siteBase（如 https://your-site.example）`);
    }
    const parsed = new URL(cfg.siteBase);
    requireSecureUrl(parsed, `${file}: siteBase`);
    if (parsed.pathname !== "/" || parsed.search || parsed.hash) {
      throw new Error(`${file}: siteBase 只能是源（不要带路径/查询/锚点）：${cfg.siteBase}`);
    }
    siteBase = parsed.origin;
  } else if (cfg.siteBase !== undefined) {
    throw new Error(`${file}: source=release 不得配置 siteBase（公开版没有任何域名绑定）`);
  }
  const uiTag = cfg.uiTag === undefined ? DEFAULT_UI_TAG : cfg.uiTag;
  if (typeof uiTag !== "string" || !/^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/.test(uiTag)) {
    throw new Error(`${file}: uiTag 非法（字母数字开头，仅字母数字._-，≤64）：${JSON.stringify(cfg.uiTag)}`);
  }
  if (!Array.isArray(cfg.exclude) || cfg.exclude.some((x) => typeof x !== "string" || !x)) {
    throw new Error(`${file}: exclude 必须是字符串数组`);
  }
  return {
    schema: 1,
    entry: cfg.entry,
    minHost: cfg.minHost,
    source,
    siteBase,
    uiTag,
    exclude: cfg.exclude.slice(),
    file,
  };
}

/**
 * The repository that owns the app's updater feed, derived from src-tauri/tauri.conf.json's first
 * updater endpoint. This is the ONE place a channel learns "which repo am I": public export rewrites
 * the updater endpoint, so the UI release URL follows automatically (no second repo constant).
 * Returns "https://github.com/<owner>/<repo>" (no trailing slash).
 */
export function deriveRepoBase(tauriRoot) {
  const conf = path.join(tauriRoot, "tauri.conf.json");
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(conf, "utf8"));
  } catch (e) {
    throw new Error(`读取 ${conf} 失败（UI 渠道需要 updater endpoint）：${(e && e.message) || e}`);
  }
  const endpoints = parsed && parsed.plugins && parsed.plugins.updater && parsed.plugins.updater.endpoints;
  const first = Array.isArray(endpoints) ? endpoints.find((x) => typeof x === "string" && x) : null;
  if (!first) throw new Error(`${conf}: plugins.updater.endpoints 缺失（UI 渠道 URL 由它派生）`);
  let url;
  try {
    url = new URL(first);
  } catch (e) {
    throw new Error(`${conf}: updater endpoint 不是合法 URL：${first}`);
  }
  if (url.protocol !== "https:") throw new Error(`${conf}: updater endpoint 必须是 https：${first}`);
  if (url.hostname !== "github.com") {
    throw new Error(`${conf}: UI 渠道目前只支持 GitHub Releases 的 updater endpoint（当前 ${url.hostname}）`);
  }
  const parts = url.pathname.split("/").filter(Boolean);
  if (parts.length < 2) throw new Error(`${conf}: 无法从 updater endpoint 解析 owner/repo：${first}`);
  return `https://github.com/${parts[0]}/${parts[1]}`;
}

/**
 * Resolve the runtime fetch plan for the configured channel. Everything is derived from the config
 * (site base / tag) and tauri.conf (repo); no second source of truth, no hardcoded domain.
 *
 * @returns {{
 *   source: "site"|"release", uiTag: string, repoBase: string,
 *   siteBase: string|null, releaseBase: string,
 *   manifestUrl: string, signatureUrl: string, bundleUrl: string|null
 * }}
 */
export function resolveUiSource(config, tauriRoot) {
  const repoBase = deriveRepoBase(tauriRoot);
  const releaseBase = `${repoBase}/releases/download/${config.uiTag}`;
  if (config.source === "site") {
    const siteBase = config.siteBase;
    if (!siteBase) throw new Error("source=site 缺少 siteBase");
    return {
      source: "site",
      uiTag: config.uiTag,
      repoBase,
      siteBase,
      releaseBase,
      manifestUrl: `${siteBase}/${MANIFEST_FILE}`,
      signatureUrl: `${siteBase}/${MANIFEST_FILE}${MANIFEST_SIG_SUFFIX}`,
      bundleUrl: null,
    };
  }
  return {
    source: "release",
    uiTag: config.uiTag,
    repoBase,
    siteBase: null,
    releaseBase,
    manifestUrl: `${releaseBase}/${MANIFEST_FILE}`,
    signatureUrl: `${releaseBase}/${MANIFEST_FILE}${MANIFEST_SIG_SUFFIX}`,
    bundleUrl: `${releaseBase}/${BUNDLE_FILE}`,
  };
}

/** Validate an already-resolved source object (host-info.json written by stage-host). */
export function normalizeUiSource(raw) {
  if (!raw || typeof raw !== "object") throw new Error("uiSource 不是对象");
  const source = raw.source === "release" ? "release" : raw.source === "site" ? "site" : null;
  if (!source) throw new Error(`uiSource.source 非法：${JSON.stringify(raw.source)}`);
  const urls = {};
  for (const key of ["manifestUrl", "signatureUrl", "bundleUrl", "repoBase", "releaseBase", "siteBase"]) {
    const value = raw[key];
    if (value === null || value === undefined) {
      if (key === "bundleUrl" || key === "siteBase") { urls[key] = null; continue; }
      throw new Error(`uiSource.${key} 缺失`);
    }
    if (typeof value !== "string") throw new Error(`uiSource.${key} 必须是字符串`);
    const parsed = new URL(value);
    requireSecureUrl(parsed, `uiSource.${key}`);
    urls[key] = value;
  }
  if (source === "site" && !urls.siteBase) throw new Error("source=site 的 uiSource 缺少 siteBase");
  if (source === "release" && urls.siteBase) throw new Error("source=release 的 uiSource 不得带 siteBase");
  if (source === "release" && !urls.bundleUrl) throw new Error("source=release 的 uiSource 缺少 bundleUrl");
  const uiTag = typeof raw.uiTag === "string" && raw.uiTag ? raw.uiTag : DEFAULT_UI_TAG;
  return {
    source,
    uiTag,
    repoBase: urls.repoBase,
    releaseBase: urls.releaseBase,
    siteBase: urls.siteBase,
    manifestUrl: urls.manifestUrl,
    signatureUrl: urls.signatureUrl,
    bundleUrl: urls.bundleUrl,
  };
}

/**
 * Resolve `minHost:"auto"` to the host version in src-tauri/tauri.conf.json — the single source of
 * the app version. Explicit values are honored as-is (a UI may intentionally stay compatible with
 * older hosts).
 */
export function resolveMinHost(config, tauriRoot) {
  if (config.minHost !== "auto") return config.minHost;
  const conf = path.join(tauriRoot, "tauri.conf.json");
  let parsed;
  try {
    parsed = JSON.parse(fs.readFileSync(conf, "utf8"));
  } catch (e) {
    throw new Error(`minHost=auto 需要读取 ${conf}：${(e && e.message) || e}`);
  }
  const version = String((parsed && parsed.version) || "").trim();
  if (parseSemver(version) === null) throw new Error(`${conf}: version 不是合法 semver："${version}"`);
  return version;
}

/** Strict relative-path validation; returns the normalized forward-slash form. */
export function normalizeManifestPath(value) {
  if (typeof value !== "string" || value === "") throw new Error("manifest path 必须是非空字符串");
  if (value.length > 1024) throw new Error("manifest path 过长");
  if (value.includes("\\")) throw new Error(`manifest path 不能含反斜杠：${value}`);
  if (value.includes("\0")) throw new Error("manifest path 不能含 NUL");
  if (value.includes(":")) throw new Error(`manifest path 不能含冒号（Windows 盘符/数据流）：${value}`);
  if (value.includes("?") || value.includes("#")) throw new Error(`manifest path 不能含 URL 分隔符：${value}`);
  if (value.startsWith("/")) throw new Error(`manifest path 必须是相对路径：${value}`);
  const parts = value.split("/");
  for (const part of parts) {
    if (part === "" || part === "." || part === "..") throw new Error(`manifest path 含非法段：${value}`);
  }
  return value;
}

/** sha256 of one file, streaming (the UI tree is small, but this also never loads a huge file). */
export function sha256File(absPath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash("sha256");
    const stream = fs.createReadStream(absPath);
    stream.on("error", reject);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

/** The content-hash rule, in exactly one place. */
export function computeManifestVersion(files) {
  const sorted = files.slice().sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const hash = crypto.createHash("sha256");
  for (const f of sorted) {
    hash.update(f.path, "utf8");
    hash.update("\0");
    hash.update(f.sha256, "utf8");
    hash.update("\n");
  }
  return "u-" + hash.digest("hex").slice(0, 16);
}

/**
 * Validate a manifest object (already parsed from bytes that were signature-checked by the caller).
 * Returns a normalized copy with sorted files. Throws with a human-readable reason on any violation.
 */
export function validateManifest(manifest, { entry } = {}) {
  if (!manifest || typeof manifest !== "object" || Array.isArray(manifest)) throw new Error("manifest 不是对象");
  if (manifest.schema !== MANIFEST_SCHEMA) throw new Error(`不支持的 manifest schema：${manifest.schema}`);
  if (typeof manifest.version !== "string" || !VERSION_RE.test(manifest.version)) {
    throw new Error(`manifest.version 非法：${manifest.version}`);
  }
  if (typeof manifest.entry !== "string") throw new Error("manifest.entry 缺失");
  normalizeManifestPath(manifest.entry);
  if (entry && manifest.entry !== entry) throw new Error(`manifest.entry 与契约配置不一致：${manifest.entry} != ${entry}`);
  if (typeof manifest.minHost !== "string" || parseSemver(manifest.minHost) === null) {
    throw new Error(`manifest.minHost 不是合法 semver：${manifest.minHost}`);
  }
  if (!Array.isArray(manifest.files) || manifest.files.length === 0) throw new Error("manifest.files 为空");
  if (manifest.files.length > MAX_MANIFEST_FILES) throw new Error(`manifest.files 过多：${manifest.files.length}`);
  const seen = new Set();
  let total = 0;
  const files = manifest.files.map((f) => {
    if (!f || typeof f !== "object") throw new Error("manifest.files 含非对象条目");
    const p = normalizeManifestPath(f.path);
    if (seen.has(p)) throw new Error(`manifest.files 路径重复：${p}`);
    seen.add(p);
    if (!Number.isSafeInteger(f.size) || f.size < 0) throw new Error(`manifest 文件 size 非法：${p}`);
    if (typeof f.sha256 !== "string" || !SHA256_RE.test(f.sha256)) throw new Error(`manifest 文件 sha256 非法：${p}`);
    total += f.size;
    if (total > MAX_MANIFEST_BYTES) throw new Error("manifest 声明的大小超过上限");
    return { path: p, size: f.size, sha256: f.sha256 };
  });
  if (!seen.has(manifest.entry)) throw new Error(`manifest 缺少 entry 文件：${manifest.entry}`);
  files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const version = computeManifestVersion(files);
  if (version !== manifest.version) throw new Error(`manifest.version 与内容哈希不一致：${manifest.version} != ${version}`);
  return { schema: MANIFEST_SCHEMA, version, entry: manifest.entry, minHost: manifest.minHost, files };
}

/** Parse and validate manifest bytes; size-capped so a hostile response cannot exhaust memory. */
export function parseManifestBytes(bytes, options) {
  if (!bytes || bytes.length === 0) throw new Error("manifest 是空响应");
  if (bytes.length > MAX_MANIFEST_JSON_BYTES) throw new Error("manifest 响应过大");
  let parsed;
  try {
    parsed = JSON.parse(Buffer.from(bytes).toString("utf8"));
  } catch (e) {
    throw new Error(`manifest 不是合法 JSON：${(e && e.message) || e}`);
  }
  return validateManifest(parsed, options);
}

// ─────────────────────────── exclude patterns ───────────────────────────

/** Tiny glob → RegExp: `*` stays inside one path segment, `**` crosses segments, `?` is one char. */
export function globToRegExp(pattern) {
  let out = "";
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i];
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        out += ".*";
        i++;
      } else {
        out += "[^/]*";
      }
    } else if (c === "?") {
      out += "[^/]";
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  return new RegExp("^" + out + "$");
}

/** Compile the config's exclude list once; a pattern with "/" matches the full relative path,
 *  otherwise the basename — so `*.map` excludes maps at any depth. */
export function compileExcludes(patterns) {
  return (patterns || []).map((pattern) => ({ re: globToRegExp(pattern), full: pattern.includes("/") }));
}

export function isExcludedPath(relativePath, compiled) {
  const base = relativePath.split("/").pop() || relativePath;
  return compiled.some(({ re, full }) => (full ? re.test(relativePath) : re.test(base)));
}

// ─────────────────────────── semver (minHost only) ───────────────────────────

/** Strict X.Y.Z[-prerelease]. The host version and minHost only ever use this shape. */
export function parseSemver(value) {
  const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?$/.exec(String(value || "").trim());
  if (!m) return null;
  return { major: Number(m[1]), minor: Number(m[2]), patch: Number(m[3]), pre: m[4] || "" };
}

function comparePrerelease(a, b) {
  if (a === b) return 0;
  if (a === "") return 1; // a release is newer than any prerelease
  if (b === "") return -1;
  const pa = a.split(".");
  const pb = b.split(".");
  for (let i = 0; i < Math.max(pa.length, pb.length); i++) {
    if (pa[i] === undefined) return -1;
    if (pb[i] === undefined) return 1;
    const na = /^\d+$/.test(pa[i]);
    const nb = /^\d+$/.test(pb[i]);
    if (na && nb) {
      const d = Number(pa[i]) - Number(pb[i]);
      if (d !== 0) return d < 0 ? -1 : 1;
    } else if (na !== nb) {
      return na ? -1 : 1;
    } else if (pa[i] !== pb[i]) {
      return pa[i] < pb[i] ? -1 : 1;
    }
  }
  return 0;
}

export function compareSemver(a, b) {
  const sa = typeof a === "string" ? parseSemver(a) : a;
  const sb = typeof b === "string" ? parseSemver(b) : b;
  if (!sa || !sb) throw new Error("compareSemver 收到非法版本号");
  const major = sa.major - sb.major;
  if (major !== 0) return major < 0 ? -1 : 1;
  const minor = sa.minor - sb.minor;
  if (minor !== 0) return minor < 0 ? -1 : 1;
  const patch = sa.patch - sb.patch;
  if (patch !== 0) return patch < 0 ? -1 : 1;
  return comparePrerelease(sa.pre, sb.pre);
}

/** True when `hostVersion >= minHost`. Unknown versions fail closed. */
export function satisfiesMinHost(hostVersion, minHost) {
  try {
    return compareSemver(hostVersion, minHost) >= 0;
  } catch (e) {
    return false;
  }
}

/** JSON with a trailing newline and sorted keys stable enough for reproducible builds. */
export function serializeManifest(manifest) {
  return JSON.stringify(manifest, null, 2) + "\n";
}
