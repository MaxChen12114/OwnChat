// server/ui-zip.mjs — the UI bundle zip: write it in CI, read it from a release, verify every entry.
//
// Why a hand-written zip reader: the release channel must fetch `ui-bundle.zip` (one asset) and install
// exactly the files the SIGNED manifest lists. Node has no built-in unzip, and the repository is
// dependency-free by design. This module implements the small, closed subset we produce and accept:
//
//   · STORE (method 0) and DEFLATE (method 8) entries, single disk, no encryption, no ZIP64;
//   · central-directory-driven reading, CRC-32 + size verification before a byte reaches disk;
//   · strict path rules identical to the manifest (relative, forward slashes, no `..`/drive/NUL);
//   · symlink entries are rejected (Unix mode bits), so "unpack" can never create one;
//   · the writer is deterministic: sorted input, fixed DOS timestamp, no extra fields — the same tree
//     always produces the same zip bytes.
//
// The remote reader uses HTTP Range requests against the release asset: only the entries missing from
// the seed/current tree are fetched (the signed manifest's sha256 is the contract, the zip is just
// transport). If the server ignores Range (a 200 instead of a 206), it falls back to reading the whole
// asset once — one code path, two transports.

import fs from "node:fs";
import path from "node:path";
import crypto from "node:crypto";
import zlib from "node:zlib";
import { isTrustedAssetRedirect, normalizeManifestPath } from "./ui-manifest.mjs";

export const BUNDLE_MAX_BYTES = 512 * 1024 * 1024;
const LOCAL_SIG = 0x04034b50;
const CENTRAL_SIG = 0x02014b50;
const EOCD_SIG = 0x06054b50;
const EOCD_MIN = 22;
const EOCD_MAX_COMMENT = 0xffff;
const DOS_TIME = 0; // 00:00:00
const DOS_DATE = 0x21; // 1980-01-01
const FLAG_UTF8 = 0x0800;
const FLAG_ENCRYPTED = 0x0001;
const FLAG_DATA_DESCRIPTOR = 0x0008;

function die(message) {
  throw new Error(`zip: ${message}`);
}

// ─────────────────────────── CRC-32 ───────────────────────────

const CRC_TABLE = (() => {
  const table = new Uint32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c >>> 0;
  }
  return table;
})();

export function crc32(bytes, previous = 0) {
  let crc = (previous ^ 0xffffffff) >>> 0;
  for (let i = 0; i < bytes.length; i++) crc = (CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)) >>> 0;
  return (crc ^ 0xffffffff) >>> 0;
}

// ─────────────────────────── writer ───────────────────────────

/**
 * Write a deterministic STORE-only zip containing exactly `files` (path/size/sha256 as in a
 * manifest). `dir` is the root the relative paths point into.
 * @returns {{ bytes: number, entries: number }}
 */
export function writeZip(dir, files, outPath) {
  const out = fs.openSync(outPath, "w");
  const central = [];
  let offset = 0;
  try {
    for (const file of files) {
      const abs = path.join(dir, ...file.path.split("/"));
      const bytes = fs.readFileSync(abs);
      if (bytes.length !== file.size) die(`${file.path} 大小与清单不符（${bytes.length} != ${file.size}）`);
      const digest = crypto.createHash("sha256").update(bytes).digest("hex");
      if (digest !== file.sha256) die(`${file.path} sha256 与清单不符`);
      const name = Buffer.from(file.path, "utf8");
      const header = Buffer.alloc(30);
      header.writeUInt32LE(LOCAL_SIG, 0);
      header.writeUInt16LE(20, 4); // version needed
      header.writeUInt16LE(FLAG_UTF8, 6);
      header.writeUInt16LE(0, 8); // STORE
      header.writeUInt16LE(DOS_TIME, 10);
      header.writeUInt16LE(DOS_DATE, 12);
      header.writeUInt32LE(crc32(bytes), 14);
      header.writeUInt32LE(bytes.length, 18);
      header.writeUInt32LE(bytes.length, 22);
      header.writeUInt16LE(name.length, 26);
      header.writeUInt16LE(0, 28);
      fs.writeSync(out, header);
      fs.writeSync(out, name);
      fs.writeSync(out, bytes);
      central.push({ name, crc: crc32(bytes), size: bytes.length, offset });
      offset += header.length + name.length + bytes.length;
    }
    const centralOffset = offset;
    for (const entry of central) {
      const header = Buffer.alloc(46);
      header.writeUInt32LE(CENTRAL_SIG, 0);
      header.writeUInt16LE(0x031e, 4); // made by: Unix, version 3.0
      header.writeUInt16LE(20, 6);
      header.writeUInt16LE(FLAG_UTF8, 8);
      header.writeUInt16LE(0, 10); // STORE
      header.writeUInt16LE(DOS_TIME, 12);
      header.writeUInt16LE(DOS_DATE, 14);
      header.writeUInt32LE(entry.crc, 16);
      header.writeUInt32LE(entry.size, 20);
      header.writeUInt32LE(entry.size, 24);
      header.writeUInt16LE(entry.name.length, 28);
      header.writeUInt16LE(0, 30);
      header.writeUInt16LE(0, 32);
      header.writeUInt16LE(0, 34);
      header.writeUInt16LE(0, 36);
      header.writeUInt32LE((0o100644 << 16) >>> 0, 38); // regular file
      header.writeUInt32LE(entry.offset, 42);
      fs.writeSync(out, header);
      fs.writeSync(out, entry.name);
      offset += header.length + entry.name.length;
    }
    const eocd = Buffer.alloc(EOCD_MIN);
    eocd.writeUInt32LE(EOCD_SIG, 0);
    eocd.writeUInt16LE(0, 4);
    eocd.writeUInt16LE(0, 6);
    eocd.writeUInt16LE(central.length, 8);
    eocd.writeUInt16LE(central.length, 10);
    eocd.writeUInt32LE(offset - centralOffset, 12);
    eocd.writeUInt32LE(centralOffset, 16);
    eocd.writeUInt16LE(0, 20);
    fs.writeSync(out, eocd);
    offset += eocd.length;
  } finally {
    fs.closeSync(out);
  }
  return { bytes: offset, entries: central.length };
}

// ─────────────────────────── reader ───────────────────────────

/** Validate an entry name with the same rules as a manifest path; also reject directory entries. */
export function assertSafeEntryName(name) {
  if (typeof name !== "string" || name === "") die("条目名为空");
  if (name.endsWith("/")) die(`拒绝目录条目：${name}`);
  try {
    normalizeManifestPath(name);
  } catch (e) {
    die(`不安全的条目名 ${JSON.stringify(name)}：${(e && e.message) || e}`);
  }
  return name;
}

/** True when the entry's Unix mode says "symbolic link". */
export function isSymlinkEntry(entry) {
  const mode = (entry.externalAttrs >>> 16) & 0xffff;
  return (mode & 0o170000) === 0o120000;
}

/**
 * Parse the end-of-central-directory + central directory of a complete zip buffer.
 * @returns {Map<string, {name:string, method:number, flags:number, crc:number, compSize:number,
 *   uncompSize:number, localOffset:number, externalAttrs:number}>}
 */
export function parseZipDirectory(buffer) {
  if (!Buffer.isBuffer(buffer)) die("不是 Buffer");
  if (buffer.length < EOCD_MIN) die("文件太短，不是 zip");
  const min = Math.max(0, buffer.length - EOCD_MIN - EOCD_MAX_COMMENT);
  let eocd = -1;
  for (let i = buffer.length - EOCD_MIN; i >= min; i--) {
    if (buffer.readUInt32LE(i) === EOCD_SIG) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) die("找不到 EOCD（不是 zip 或已损坏）");
  if (buffer.readUInt16LE(eocd + 4) !== 0 || buffer.readUInt16LE(eocd + 6) !== 0) die("不支持分卷 zip");
  let count = buffer.readUInt16LE(eocd + 10);
  const cdSize = buffer.readUInt32LE(eocd + 12);
  const cdOffset = buffer.readUInt32LE(eocd + 16);
  if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) die("不支持 ZIP64");
  if (cdOffset > buffer.length || cdSize > buffer.length || cdOffset + cdSize > buffer.length) {
    die("central directory 越界");
  }
  const entries = new Map();
  let p = cdOffset;
  const end = cdOffset + cdSize;
  for (let i = 0; i < count; i++) {
    if (p + 46 > end || buffer.readUInt32LE(p) !== CENTRAL_SIG) die("central directory 损坏");
    const flags = buffer.readUInt16LE(p + 8);
    const method = buffer.readUInt16LE(p + 10);
    const crc = buffer.readUInt32LE(p + 16);
    let compSize = buffer.readUInt32LE(p + 20);
    let uncompSize = buffer.readUInt32LE(p + 24);
    const nameLen = buffer.readUInt16LE(p + 28);
    const extraLen = buffer.readUInt16LE(p + 30);
    const commentLen = buffer.readUInt16LE(p + 32);
    const diskStart = buffer.readUInt16LE(p + 34);
    const externalAttrs = buffer.readUInt32LE(p + 38);
    const localOffset = buffer.readUInt32LE(p + 42);
    if (p + 46 + nameLen + extraLen + commentLen > end) die("central directory 条目越界");
    if (flags & FLAG_ENCRYPTED) die("不支持加密 zip");
    if (diskStart !== 0) die("不支持分卷 zip");
    if (compSize === 0xffffffff || uncompSize === 0xffffffff || localOffset === 0xffffffff) die("不支持 ZIP64");
    if (method !== 0 && method !== 8) die(`不支持的压缩方法：${method}`);
    const name = assertSafeEntryName(buffer.toString("utf8", p + 46, p + 46 + nameLen));
    if (entries.has(name)) die(`条目重复：${name}`);
    if (uncompSize > BUNDLE_MAX_BYTES) die(`条目过大：${name}`);
    const entry = { name, method, flags, crc, compSize, uncompSize, localOffset, externalAttrs };
    if (isSymlinkEntry(entry)) die(`拒绝符号链接条目：${name}`);
    entries.set(name, entry);
    p += 46 + nameLen + extraLen + commentLen;
  }
  if (entries.size === 0) die("zip 是空的");
  return entries;
}

/**
 * Read one entry out of a complete zip buffer, verifying the local header, method, sizes and CRC.
 * @returns {Buffer}
 */
export function readZipEntry(buffer, entry) {
  if (!Buffer.isBuffer(buffer)) die("不是 Buffer");
  const offset = entry.localOffset;
  if (offset + 30 > buffer.length) die(`${entry.name} 的 local header 越界`);
  if (buffer.readUInt32LE(offset) !== LOCAL_SIG) die(`${entry.name} 的 local header 签名不对`);
  const flags = buffer.readUInt16LE(offset + 6);
  const method = buffer.readUInt16LE(offset + 8);
  const nameLen = buffer.readUInt16LE(offset + 26);
  const extraLen = buffer.readUInt16LE(offset + 28);
  if (flags & FLAG_ENCRYPTED) die(`${entry.name} 是加密条目`);
  if (method !== entry.method) die(`${entry.name} 的压缩方法与目录不符`);
  const name = buffer.toString("utf8", offset + 30, offset + 30 + nameLen);
  if (name !== entry.name) die(`${entry.name} 的 local header 名称不符`);
  const start = offset + 30 + nameLen + extraLen;
  const endOfData = start + entry.compSize;
  if (start > buffer.length || endOfData > buffer.length) die(`${entry.name} 的数据越界`);
  const raw = buffer.subarray(start, endOfData);
  let bytes;
  if (method === 0) {
    bytes = raw;
  } else {
    try {
      bytes = zlib.inflateRawSync(raw);
    } catch (e) {
      die(`${entry.name} 解压失败：${(e && e.message) || e}`);
    }
  }
  if (bytes.length !== entry.uncompSize) die(`${entry.name} 解压后大小不符（${bytes.length} != ${entry.uncompSize}）`);
  const crc = crc32(bytes);
  if (crc !== entry.crc) die(`${entry.name} CRC32 不符`);
  return Buffer.from(bytes);
}

// ─────────────────────────── remote (release asset) ───────────────────────────

function messageOf(error) {
  return (error && (error.message || error.reason)) || String(error);
}

/** Bounded body read; a server that lies about sizes cannot make us allocate without limit. */
async function readBounded(response, limit, label) {
  if (!response.body) return Buffer.alloc(0);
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
        throw new Error(`${label} 超过大小上限（${limit} 字节）`);
      }
      chunks.push(Buffer.from(value));
    }
  } catch (e) {
    if (String(e && e.message).includes("大小上限")) throw e;
    throw new Error(`${label} 读取失败：${messageOf(e)}`);
  }
  return Buffer.concat(chunks);
}

/**
 * Open a zip that lives on an HTTP(S) endpoint (GitHub release asset). The object exposes the same
 * central-directory map and can read single entries via Range requests; if the server ignores Range
 * the whole asset is read once and entries are sliced from memory.
 *
 * @param {string} url
 * @param {{fetchImpl?:Function, timeoutMs?:number, maxBytes?:number, log?:object}} options
 */
export async function openRemoteZip(url, options = {}) {
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const timeoutMs = Number(options.timeoutMs || 30000);
  const maxBytes = Number(options.maxBytes || BUNDLE_MAX_BYTES);
  const log = options.log || console;
  const signal = () => {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") return AbortSignal.timeout(timeoutMs);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), timeoutMs).unref?.();
    return controller.signal;
  };
  const initialUrl = String(url);
  let assetUrl = initialUrl; // follows GitHub's release-asset redirect once, then reuses it
  let full = null; // Buffer when the server cannot/will not serve ranges
  let total = null;

  async function fetchRange(start, end) {
    let response;
    try {
      response = await fetchImpl(assetUrl, {
        method: "GET",
        redirect: "follow",
        cache: "no-store",
        signal: signal(),
        headers: { range: `bytes=${start}-${end}`, accept: "application/octet-stream" },
      });
    } catch (e) {
      throw new Error(`zip 请求失败：${messageOf(e)}`);
    }
    if (!response || !response.ok) throw new Error(`zip 返回 HTTP ${response ? response.status : "无响应"}`);
    const finalUrl = response.url ? new URL(response.url) : new URL(assetUrl);
    if (!isTrustedAssetRedirect(initialUrl, finalUrl)) throw new Error(`zip 被重定向到不受信任的源（${finalUrl.origin}）`);
    assetUrl = finalUrl.href;
    if (response.status === 206 || response.status === 200) {
      const declared = Number(response.headers.get("content-length") || 0);
      if (declared > maxBytes && response.status === 200) throw new Error("zip 超过大小上限");
      const bytes = await readBounded(response, maxBytes, "zip");
      if (response.status === 200) {
        // Range ignored: this is the whole asset; keep it and use the memory path from now on.
        full = bytes;
        total = bytes.length;
        return bytes.subarray(start, end + 1);
      }
      const range = response.headers.get("content-range") || "";
      const m = /^bytes (\d+)-(\d+)\/(\d+|\*)$/.exec(range.trim());
      if (!m) throw new Error(`zip 的 Content-Range 不可解析：${JSON.stringify(range)}`);
      if (Number(m[1]) !== start || Number(m[2]) !== end) {
        throw new Error(`zip 的 Content-Range 与请求不符：${range}`);
      }
      if (m[3] !== "*") total = Number(m[3]);
      if (bytes.length !== end - start + 1) throw new Error("zip 分片长度不符");
      return bytes;
    }
    throw new Error(`zip 返回 HTTP ${response.status}`);
  }

  async function readFrom(start, length) {
    if (full) return full.subarray(start, start + length);
    return fetchRange(start, start + length - 1);
  }

  // Probe the asset size with HEAD; fall back to a one-byte range (some CDNs reject HEAD).
  let head = null;
  try {
    head = await fetchImpl(initialUrl, { method: "HEAD", redirect: "follow", cache: "no-store", signal: signal() });
    if (head && head.ok && head.url && isTrustedAssetRedirect(initialUrl, head.url)) assetUrl = head.url;
  } catch (e) {
    head = null;
  }
  if (head && head.ok) {
    const length = Number(head.headers.get("content-length") || 0);
    if (length > 0) {
      if (length > maxBytes) throw new Error("zip 超过大小上限");
      total = length;
    }
  }
  if (!total) {
    // A tiny range tells us the total size via Content-Range; a 200 hands us the whole asset.
    const probe = await fetchRange(0, 0);
    if (full) total = full.length;
    else if (!total) throw new Error("zip 大小未知（服务器既没有 Content-Length 也没有 Content-Range）");
    if (!full && probe.length !== 1) throw new Error("zip 探测分片长度不符");
  }

  let entries;
  if (full) {
    entries = parseZipDirectory(full);
  } else {
    if (total < EOCD_MIN) throw new Error("zip 太短");
    const tailLength = Math.min(total, EOCD_MIN + EOCD_MAX_COMMENT);
    const tailStart = total - tailLength;
    const tail = await readFrom(tailStart, tailLength);
    const min = 0;
    let eocd = -1;
    for (let i = tail.length - EOCD_MIN; i >= min; i--) {
      if (tail.readUInt32LE(i) === EOCD_SIG) { eocd = i; break; }
    }
    if (eocd < 0) throw new Error("zip 找不到 EOCD");
    if (tail.readUInt16LE(eocd + 4) !== 0 || tail.readUInt16LE(eocd + 6) !== 0) throw new Error("不支持分卷 zip");
    const count = tail.readUInt16LE(eocd + 10);
    const cdSize = tail.readUInt32LE(eocd + 12);
    const cdOffset = tail.readUInt32LE(eocd + 16);
    if (count === 0xffff || cdSize === 0xffffffff || cdOffset === 0xffffffff) throw new Error("不支持 ZIP64");
    if (cdOffset + cdSize > total) throw new Error("zip 的 central directory 越界");
    let cd;
    if (cdOffset >= tailStart) {
      cd = tail.subarray(cdOffset - tailStart, cdOffset - tailStart + cdSize);
    } else {
      cd = await readFrom(cdOffset, cdSize);
    }
    // Reuse the buffer parser by faking a tiny EOCD only for the directory part.
    const pseudo = Buffer.alloc(cd.length + EOCD_MIN);
    cd.copy(pseudo, 0);
    pseudo.writeUInt32LE(EOCD_SIG, cd.length);
    pseudo.writeUInt16LE(0, cd.length + 4);
    pseudo.writeUInt16LE(0, cd.length + 6);
    pseudo.writeUInt16LE(count, cd.length + 8);
    pseudo.writeUInt16LE(count, cd.length + 10);
    pseudo.writeUInt32LE(cdSize, cd.length + 12);
    pseudo.writeUInt32LE(0, cd.length + 16);
    pseudo.writeUInt16LE(0, cd.length + 20);
    entries = parseZipDirectory(pseudo);
    // localHeaderOffset was written relative to the real file, not the pseudo buffer; restore offsets
    // by parsing the real central directory bytes with absolute offsets. parseZipDirectory already used
    // cdOffset=0, so each entry.localOffset is correct (central dir stores absolute offsets).
  }

  async function readEntry(name) {
    const entry = entries.get(name);
    if (!entry) throw new Error(`zip 缺少条目：${name}`);
    if (full) return readZipEntry(full, entry);
    if (entry.localOffset + 30 > total || entry.localOffset + 30 + entry.compSize > total) {
      throw new Error(`zip: ${name} 的条目越界`);
    }
    // Local header first (30 bytes + name), then exactly the data (STORE: compSize bytes).
    const header = await readFrom(entry.localOffset, 30);
    if (header.readUInt32LE(0) !== LOCAL_SIG) throw new Error(`${name} 的 local header 签名不对`);
    const flags = header.readUInt16LE(6);
    const method = header.readUInt16LE(8);
    const nameLen = header.readUInt16LE(26);
    const extraLen = header.readUInt16LE(28);
    if (flags & FLAG_ENCRYPTED) throw new Error(`${name} 是加密条目`);
    if (method !== entry.method) throw new Error(`${name} 的压缩方法与目录不符`);
    if (flags & FLAG_DATA_DESCRIPTOR) {
      // Our writer never sets it; reading sizes would need the trailing descriptor. Fail closed.
      throw new Error(`${name} 使用了 data descriptor（不支持）`);
    }
    const start = entry.localOffset + 30 + nameLen + extraLen;
    if (nameLen > 0) {
      const nameBytes = await readFrom(entry.localOffset + 30, nameLen);
      if (nameBytes.toString("utf8") !== entry.name) throw new Error(`${name} 的 local header 名称不符`);
    }
    const data = await readFrom(start, entry.compSize);
    return decompressEntryData(name, entry, data);
  }

  return {
    entries,
    get totalBytes() { return total; },
    readEntry,
    /** Force the whole asset into memory (used by the full-zip fallback / tests). */
    async readAll() {
      if (!full) full = await readFrom(0, total);
      return full;
    },
    close() {},
  };
}

function decompressEntryData(name, entry, raw) {
  let bytes;
  if (entry.method === 0) bytes = raw;
  else {
    try {
      bytes = zlib.inflateRawSync(raw);
    } catch (e) {
      throw new Error(`zip: ${name} 解压失败：${(e && e.message) || e}`);
    }
  }
  if (bytes.length !== entry.uncompSize) throw new Error(`zip: ${name} 解压后大小不符`);
  if (crc32(bytes) !== entry.crc) throw new Error(`zip: ${name} CRC32 不符`);
  return Buffer.from(bytes);
}

/**
 * Install the zip's entries that are missing from `targetDir`, verifying every fetched entry against
 * the signed manifest (size + sha256). `entries` comes from openRemoteZip/parseZipDirectory.
 *
 * The path set must match the manifest exactly: an extra entry is an unrequested file, a missing one
 * is a corrupt bundle. Entries already composed from seed/current are not fetched (the signed
 * manifest's hash is the authority for those).
 */
export async function extractZipForManifest(entries, manifest, targetDir, options = {}) {
  const skip = options.skip || new Set();
  const write = options.writeFileSync || fs.writeFileSync;
  const source = options.source;
  const want = new Set(manifest.files.map((f) => f.path));
  for (const name of entries.keys()) {
    if (!want.has(name)) throw new Error(`zip: 多余的条目不在清单里：${name}`);
  }
  for (const file of manifest.files) {
    if (!entries.has(file.path)) throw new Error(`zip: 缺少清单文件：${file.path}`);
  }
  let fetched = 0;
  for (const file of manifest.files) {
    if (skip.has(file.path)) continue;
    const bytes = await source.readEntry(file.path);
    if (bytes.length !== file.size) throw new Error(`zip: ${file.path} 大小不符（${bytes.length} != ${file.size}）`);
    const digest = crypto.createHash("sha256").update(bytes).digest("hex");
    if (digest !== file.sha256) throw new Error(`zip: ${file.path} sha256 不符`);
    const abs = path.join(targetDir, ...file.path.split("/"));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    write(abs, bytes);
    fetched++;
  }
  return { fetched, skipped: manifest.files.length - fetched };
}
