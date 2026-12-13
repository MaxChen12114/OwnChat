/* l0-wiring-part: folder sources for the shared IIFE; parsed as part of public/services/memory/kb-library.ts */
/**
 * l0/wiring/kb/10-sources.ts — where the bytes come from.
 *
 * Three folder sources, tried in this order:
 *   1. `native` — the desktop shell (Tauri). It hands back a real path, walks it in Rust and reads
 *      bytes over IPC. Preferred when present: the permission is a one-time OS dialog and later
 *      syncs need no gesture.
 *   2. `handle` — the browser's File System Access API (`showDirectoryPicker`). The handle is
 *      structured-cloneable, so it is stored in IndexedDB and re-scanned after a reload; read
 *      permission may need a click to re-grant.
 *   3. `snapshot` — `<input webkitdirectory>`. Last resort (Firefox / Safari / a WebView without the
 *      API): the files can only be read in the session they were picked in, so the UI says so.
 *
 * Everything here is environment glue: traversal, byte decoding, and the `.docx`/`.xlsx` bridge to
 * the existing extractor. Policy (which files count, how large, how deep) lives in the service.
 */

/** Native scans are name-filtered in Rust so a `node_modules` never crosses the IPC boundary. */
function nativeInvoke() {
  var svc = null;
  try { svc = window.hostApi.service("tauriSvc"); } catch (e) { svc = null; }
  if (!svc || typeof svc.available !== "function" || !svc.available()) return null;
  return svc;
}

function extOfName(name) {
  var base = String(name || "").split(/[\\/]/).pop() || "";
  var i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i).toLowerCase() : "";
}

/** NUL bytes mean binary; UTF-8 first, then GBK (the common Windows Chinese encoding). */
function decodeBytes(input) {
  var bytes = input instanceof Uint8Array ? input : new Uint8Array(input);
  if (!bytes.length) return "";
  var probe = bytes.subarray(0, Math.min(bytes.length, 8192));
  for (var i = 0; i < probe.length; i++) if (probe[i] === 0) throw new Error("二进制内容");
  try { return new TextDecoder("utf-8", { fatal: true }).decode(bytes); } catch (e) { /* try gbk */ }
  try { return new TextDecoder("gbk").decode(bytes); } catch (e) { /* no decoder */ }
  throw new Error("无法识别文本编码（不是 UTF-8 / GBK）");
}

var _extractor; // undefined = not probed, null = unavailable, object = ready

/** The DOCX/XLSX extractor, or null. Probed lazily: doc-extract.js may load after this file. */
function docExtractor() {
  if (_extractor !== undefined) return _extractor;
  try {
    var make = globalThis.createDocExtract;
    var zip = window.hostApi.service("ZipRead");
    _extractor = (typeof make === "function" && zip && typeof zip.readZip === "function")
      ? make({ readZip: function (bytes) { return zip.readZip(bytes); } })
      : null;
  } catch (e) {
    _extractor = null;
  }
  return _extractor;
}

/** Bytes → text, with the office formats routed through the shared extractor. */
async function textFromBytes(bytes, name) {
  var ext = extOfName(name);
  if (ext === ".docx" || ext === ".xlsx") {
    var ex = docExtractor();
    if (!ex) throw new Error("当前环境无法解析 " + ext + "（解析器未加载）");
    var res = await ex.extractBytes(bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes), name);
    if (!res || !res.ok) throw new Error((res && res.message) || ("解析 " + ext + " 失败"));
    return String(res.text || "");
  }
  return decodeBytes(bytes);
}

async function readBrowserFile(file) {
  var buf = await file.arrayBuffer();
  return textFromBytes(buf, file && file.name ? file.name : "");
}

function relWithoutRoot(relPath, rootName) {
  var rel = String(relPath || "").replace(/\\/g, "/");
  var parts = rel.split("/").filter(Boolean);
  if (parts.length && parts[0] === rootName) parts.shift();
  return parts.join("/");
}

function isPrunedDir(name, depth) {
  var lower = String(name || "").toLowerCase();
  if (!lower) return true;
  if (lower.charAt(0) === ".") return true; // hidden dirs (.git / .env / .github) never belong in a KB
  if (depth > KB_LIMITS.maxDepth) return true;
  for (var i = 0; i < KB_SKIP_DIRS.length; i++) {
    if (String(KB_SKIP_DIRS[i]).toLowerCase() === lower) return true;
  }
  return false;
}

async function ensureHandlePermission(handle) {
  var opts = { mode: "read" };
  try {
    if (typeof handle.queryPermission === "function") {
      var now = await handle.queryPermission(opts);
      if (now === "granted") return true;
    }
    if (typeof handle.requestPermission === "function") {
      var next = await handle.requestPermission(opts);
      return next === "granted";
    }
  } catch (e) {
    return false;
  }
  return true; // implementations without the permission surface behave like the old API
}

async function scanHandleSource(source, kbId) {
  var handle = await store.getHandle(kbId);
  if (!handle) throw new Error("找不到文件夹授权，请重新选择文件夹");
  var granted = await ensureHandlePermission(handle);
  if (!granted) throw new Error("文件夹授权已失效：请在详情里重新选择文件夹");
  var out = [];
  async function walk(dir, prefix, depth) {
    var it = dir.values();
    for (;;) {
      var step = await it.next();
      if (step.done) break;
      var entry = step.value;
      var name = String(entry && entry.name ? entry.name : "");
      if (!name) continue;
      if (entry.kind === "directory") {
        if (!isPrunedDir(name, depth + 1)) await walk(entry, prefix + name + "/", depth + 1);
        continue;
      }
      var file;
      try { file = await entry.getFile(); } catch (e) { continue; }
      out.push({
        relPath: prefix + name,
        size: Number(file.size) || 0,
        mtime: Number(file.lastModified) || 0,
        read: (function (f) { return function () { return readBrowserFile(f); }; })(file),
      });
    }
  }
  await walk(handle, "", 0);
  return { entries: out, extraExts: docExtractor() ? [".docx", ".xlsx"] : [] };
}

async function scanNativeSource(source) {
  var svc = nativeInvoke();
  if (!svc) throw new Error("桌面壳不在线，无法读取本地文件夹");
  if (!source.path) throw new Error("文件夹路径缺失，请重新选择文件夹");
  var res = await svc.invoke("kb_scan_dir", {
    path: String(source.path),
    exclude: KB_SKIP_DIRS.slice(),
    maxFiles: KB_LIMITS.maxFiles,
    maxDepth: KB_LIMITS.maxDepth,
  });
  var list = res && Array.isArray(res.entries) ? res.entries : [];
  var root = String(source.path);
  var entries = list.map(function (row) {
    var rel = String((row && row.rel) || "").replace(/\\/g, "/");
    return {
      relPath: rel,
      size: Number(row && row.size) || 0,
      mtime: Number(row && row.mtime) || 0,
      read: (function (relPath) {
        return function () {
          return svc.invoke("kb_read_file", { root: root, rel: relPath }).then(function (r) {
            var b64 = String((r && r.b64) || "");
            var bin = atob(b64);
            var bytes = new Uint8Array(bin.length);
            for (var i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
            return textFromBytes(bytes, relPath);
          });
        };
      })(rel),
    };
  });
  return { entries: entries, extraExts: docExtractor() ? [".docx", ".xlsx"] : [] };
}

/** Snapshot files live only for this tab; the map keeps them reachable for a re-sync. */
var _snapshotFiles = new Map();

function rememberSnapshot(kbId, files) {
  if (!files || !files.length) return;
  _snapshotFiles.set(String(kbId), files);
}

async function scanSnapshotSource(source, kbId) {
  var files = _snapshotFiles.get(String(kbId));
  if (!files || !files.length) {
    throw new Error("这个知识库是一次性导入（浏览器没有持久文件夹授权），请点「更换文件夹」重新选择后再同步");
  }
  var entries = [];
  for (var i = 0; i < files.length; i++) {
    var f = files[i];
    var rel = relWithoutRoot(f.webkitRelativePath || f.name || "", source.name);
    if (!rel) continue;
    entries.push({
      relPath: rel,
      size: Number(f.size) || 0,
      mtime: Number(f.lastModified) || 0,
      read: (function (file) { return function () { return readBrowserFile(file); }; })(f),
    });
  }
  return { entries: entries, extraExts: docExtractor() ? [".docx", ".xlsx"] : [] };
}

function scanSource(source, kbId) {
  if (!source) return Promise.reject(new Error("还没有绑定文件夹"));
  if (source.kind === "handle") return scanHandleSource(source, kbId);
  if (source.kind === "native") return scanNativeSource(source);
  if (source.kind === "snapshot") return scanSnapshotSource(source, kbId);
  return Promise.reject(new Error("未知的文件夹来源"));
}

function isCancelled(e) {
  return !!e && (e.name === "AbortError" || e.name === "NotAllowedError");
}

function missingNativeCommand(e) {
  var msg = String((e && e.message) || e || "").toLowerCase();
  return msg.indexOf("not found") >= 0 || msg.indexOf("unknown command") >= 0 || msg.indexOf("kb_pick_dir") >= 0;
}

/** `<input webkitdirectory>`: resolves with the picked files, or null on cancel. */
function pickSnapshotFolder() {
  return new Promise(function (resolve) {
    var input = document.createElement("input");
    input.type = "file";
    input.webkitdirectory = true;
    input.multiple = true;
    input.style.display = "none";
    document.body.appendChild(input);
    var settled = false;
    function done(value) {
      if (settled) return;
      settled = true;
      try { input.remove(); } catch (e) { /* detached */ }
      resolve(value);
    }
    input.addEventListener("change", function () {
      var list = input.files ? Array.prototype.slice.call(input.files) : [];
      if (!list.length) { done(null); return; }
      var first = String(list[0].webkitRelativePath || list[0].name || "");
      done({ name: first.split("/")[0] || "文件夹", files: list });
    });
    input.addEventListener("cancel", function () { done(null); });
    input.click();
  });
}

/**
 * Ask the platform for one folder.
 * @returns {Promise<{source:{kind:string,name:string,path?:string}, handle:*, files:*}|null>}
 *          null means the user cancelled; a thrown error is a real failure and reaches the UI.
 */
async function pickFolder() {
  var svc = nativeInvoke();
  if (svc) {
    try {
      var picked = await svc.invoke("kb_pick_dir", {});
      if (picked === null || picked === undefined) return null;
      if (picked && picked.path) {
        return { source: { kind: "native", name: String(picked.name || "文件夹"), path: String(picked.path) }, handle: null, files: null };
      }
    } catch (e) {
      if (!missingNativeCommand(e)) throw e; // a denied dialog / IO error is not "try the browser"
      // Older shell without the command: fall through to the browser pickers.
    }
  }
  if (typeof window.showDirectoryPicker === "function") {
    try {
      var dir = await window.showDirectoryPicker({ id: "ownchat-kb", mode: "read" });
      return { source: { kind: "handle", name: String(dir.name || "文件夹") }, handle: dir, files: null };
    } catch (e) {
      if (isCancelled(e)) return null;
      // Not a cancel: a WebView may expose the name without implementing it, or the iframe policy
      // refused it. The one-shot input is still a usable folder import.
    }
  }
  var snap = await pickSnapshotFolder();
  if (!snap) return null;
  return { source: { kind: "snapshot", name: snap.name }, handle: null, files: snap.files };
}
