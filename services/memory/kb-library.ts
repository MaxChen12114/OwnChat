/**
 * Knowledge-base library: named, folder-backed collections that an agent can search.
 *
 * `services/memory/char-memory.ts` owns the retrieval engine (chunking, trigram index, ranking,
 * injection). This module owns the *collection* above it: a knowledge base is a record with a name,
 * a visibility rule and one bound folder; files under that folder are mirrored into the engine as
 * documents owned by `kb:<id>`, and `sync()` diffs the folder against the mirror so a re-run only
 * touches files that actually changed.
 *
 * Why the engine stays untouched in shape: a document's owner was always an opaque string
 * (`cardId`). Libraries reuse that column with a `kb:` prefix instead of adding a second store, so
 * the retrieval path, the injection budget and the per-character isolation all keep working without
 * a data migration. The character KB keeps owning plain card ids; a library owns `kb:<id>`.
 *
 * Boundaries:
 *   - No DOM, no IndexedDB, no `window`: rows come from {@link KbLibStore}, documents and search from
 *     {@link KbEngine}, folder traversal from {@link KbScan} (the wiring implements all three; tests
 *     a map and a fake).
 *   - Traversal is the environment's job; *policy* is here — which extensions count as text, which
 *     directories are dependency noise, how deep, how many, how large. That split is what makes the
 *     limits testable without a filesystem.
 *   - Sync writes only follow an explicit user action. The agent may search a library, never create
 *     or re-index one (the same ask-gated posture as the character KB).
 *
 * Non-obvious choices worth keeping:
 *   - Metadata first, then content: size+mtime equality skips the read entirely; a content hash
 *     second-guesses the timestamp so a touch without an edit does not re-index a large file.
 *   - A re-index replaces the document (remove + import) rather than patching chunks; chunk ids are
 *     derived from the document id, so a partial patch would leave postings pointing at dead chunks.
 *   - Limits are counted per sync, not per file: a folder that suddenly contains 5,000 files gets a
 *     bounded amount of work and an honest report instead of a frozen tab.
 *
 * @module services/memory/kb-library
 */

/** Visibility: every agent, or only the listed character cards. */
export type KbScope = "all" | "cards";

/** Where the folder came from; decides how a later sync reaches it. */
export type KbSourceKind = "handle" | "native" | "snapshot";

/** One bound folder. `path` is an absolute path for the native (desktop) source only. */
export interface KbSourceInfo {
  kind: KbSourceKind;
  name: string;
  path?: string;
}

/** Per-library counters. `skipped` / `failed` describe the last sync, not the lifetime. */
export interface KbStats {
  docs: number;
  chunks: number;
  chars: number;
  skipped: number;
  failed: number;
}

/** The stored record. Everything here is JSON-serialisable; folder handles live in their own store. */
export interface KbLib {
  id: string;
  name: string;
  desc: string;
  scope: KbScope;
  cardIds: string[];
  source: KbSourceInfo | null;
  createdAt: number;
  updatedAt: number;
  lastSyncAt: number;
  stats: KbStats;
}

/** One mirrored file: the mapping from a path inside the folder to the engine document. */
export interface KbFileRow {
  id: string;
  kbId: string;
  relPath: string;
  docId: string;
  size: number;
  mtime: number;
  hash: string;
  chunks: number;
  chars: number;
  at: number;
}

/** One file found by traversal. `read()` returns decoded text or throws a user-facing reason. */
export interface KbScanEntry {
  relPath: string;
  size: number;
  mtime: number;
  read(): Promise<string>;
}

/** Traversal port: walk the bound folder and hand back every file it contains (no filtering). */
export type KbScan = (source: KbSourceInfo, kbId: string) => Promise<{ entries: KbScanEntry[]; extraExts?: string[] }>;

/** Storage port. `handle` is the browser's directory handle; the library never inspects it. */
export interface KbLibStore {
  listLibs(): Promise<KbLib[]>;
  getLib(id: string): Promise<KbLib | null>;
  putLib(lib: KbLib): Promise<void>;
  deleteLib(id: string): Promise<void>;
  listFiles(kbId: string): Promise<KbFileRow[]>;
  putFile(row: KbFileRow): Promise<void>;
  deleteFile(id: string): Promise<void>;
  getHandle(id: string): Promise<unknown>;
  putHandle(id: string, handle: unknown): Promise<void>;
  deleteHandle(id: string): Promise<void>;
}

/** One engine hit, narrowed to what a knowledge base needs to show. */
export interface KbHitLike {
  docId: unknown;
  chunkOrd: unknown;
  score: number;
  text: unknown;
  title: unknown;
  owner?: unknown;
}

/** The retrieval engine, as this module consumes it (a subset of the char-memory instance). */
export interface KbEngine {
  importText(
    owner: string,
    title: string,
    text: string,
    src: string,
    extra?: Record<string, unknown>,
  ): Promise<{ ok: boolean; docId: string; chunks: number; chars: number; entities?: number }>;
  listDocs(owner: string): Promise<Array<Record<string, unknown>>>;
  removeDoc(docId: string): Promise<{ ok: boolean }>;
  searchMany(owners: string[], query: string, topK?: number): Promise<KbHitLike[]>;
}

/** One visible owner plus the human label used in injection blocks and tool output. */
export interface KbScopeOwner {
  owner: string;
  label: string;
}

export interface KbLibraryPorts {
  store: KbLibStore;
  engine: KbEngine;
  scan: KbScan;
  /** Clock and id source are injected so a test can be deterministic. */
  now(): number;
  newId(prefix: string): string;
  /** Called after any mutation so a host can repaint; failures are the host's problem. */
  changed?(): void;
}

/** Scan policy. Defaults are product decisions documented on {@link KB_LIMITS}. */
export interface KbLimits {
  maxFiles: number;
  maxFileBytes: number;
  maxFileChars: number;
  maxTotalChars: number;
  maxDepth: number;
}

/** Defaults: a folder is a knowledge base, not a repository mirror. */
export const KB_LIMITS: Readonly<KbLimits> = {
  maxFiles: 800,
  maxFileBytes: 512 * 1024,
  maxFileChars: 120_000,
  maxTotalChars: 2_000_000,
  maxDepth: 8,
};

/**
 * Text-like extensions, in the order the UI lists them. Binary formats are excluded on purpose:
 * `.docx` / `.xlsx` join only when the environment can extract them (see {@link KbScan}'s
 * `extraExts`), and PDF/images are never indexed — there is no text layer reader in the repo.
 */
export const KB_TEXT_EXTS: readonly string[] = [
  ".md", ".markdown", ".mdx", ".txt", ".text", ".rst",
  ".json", ".jsonl", ".ndjson", ".csv", ".tsv", ".log",
  ".yaml", ".yml", ".toml", ".ini", ".cfg", ".conf", ".env.example",
  ".xml", ".html", ".htm", ".css", ".scss", ".less",
  ".js", ".mjs", ".cjs", ".jsx", ".ts", ".tsx", ".vue", ".svelte",
  ".py", ".rb", ".go", ".rs", ".java", ".kt", ".c", ".h", ".cpp", ".hpp",
  ".cs", ".php", ".swift", ".dart", ".lua", ".sql", ".graphql",
  ".sh", ".bash", ".ps1", ".bat", ".cmd", ".r", ".pl",
];

/** Directories that are generated or vendor noise; a folder sync must never walk into them. */
export const KB_SKIP_DIRS: readonly string[] = [
  "node_modules", "bower_components", "vendor", "dist", "build", "out", "target",
  ".git", ".svn", ".hg", ".next", ".nuxt", ".svelte-kit", ".cache", ".gradle",
  "coverage", "__pycache__", ".venv", "venv", ".mypy_cache", ".pytest_cache",
  ".idea", ".vscode", "bin", "obj", "Pods", "logs", "tmp",
];

/** Files that are lockfiles or build output even when their extension looks like text. */
const KB_SKIP_FILE_RES = [
  /^(?:package-lock\.json|yarn\.lock|pnpm-lock\.yaml|Cargo\.lock|composer\.lock|poetry\.lock|Gemfile\.lock)$/i,
  /\.min\.(?:js|css)$/i,
  /\.map$/i,
];

/** Read-side bridge: unknown → record. Arrays and scalars yield an empty record. */
function recOf(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return {};
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value)) out[k] = v;
  return out;
}

/** Read-side bridge: unknown → array. Anything else yields an empty array. */
function arrOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function strOf(value: unknown): string {
  return value == null ? "" : String(value);
}

/** Message of anything thrown; `Error.message` is not enumerable, so `recOf` alone would lose it. */
function errText(e: unknown): string {
  if (e && typeof e === "object") {
    try {
      const m = Reflect.get(e, "message");
      if (m != null) return String(m);
    } catch (ignored) {
      // hostile getter: fall through to String(e)
    }
  }
  return String(e == null ? "" : e);
}

function numOf(value: unknown, def: number): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : def;
}

/** Lowercased extension including the dot; "" when the name has none. */
export function kbExtOf(relPath: string): string {
  const base = String(relPath || "").split("/").pop() || "";
  const i = base.lastIndexOf(".");
  return i > 0 ? base.slice(i).toLowerCase() : "";
}

/** Display name of the last path segment. */
function kbBaseOf(relPath: string): string {
  const parts = String(relPath || "").replace(/\\/g, "/").split("/");
  return parts[parts.length - 1] || "";
}

/**
 * Canonical relative path: forward slashes, no leading slash, no `.`/`..` segments, no duplicate
 * separators. A traversal that hands over an escaping path gets a value that can no longer escape
 * (the store keys on it, so a `..` would otherwise alias two different files).
 */
export function kbNormRel(relPath: unknown): string {
  const raw = String(relPath == null ? "" : relPath).replace(/\\/g, "/");
  const parts: string[] = [];
  for (const part of raw.split("/")) {
    const p = part.trim();
    if (!p || p === ".") continue;
    if (p === "..") {
      parts.pop();
      continue;
    }
    parts.push(p);
  }
  return parts.join("/");
}

/** Characters that must not survive into a stored name (control chars and line breaks). */
const CTRL_RE = /[\u0000-\u001f\u007f]+/g;

export interface KbNameCheck {
  ok: boolean;
  name: string;
  error: string;
}

/** Name rule: 1..50 code points, no control characters, internal spaces collapsed. */
export function kbNormalizeName(raw: unknown): KbNameCheck {
  const name = String(raw == null ? "" : raw)
    .replace(CTRL_RE, " ")
    .replace(/\s+/g, " ")
    .trim();
  if (!name) return { ok: false, name: "", error: "请填写名称" };
  const points = Array.from(name);
  if (points.length > 50) return { ok: false, name: points.slice(0, 50).join(""), error: "名称最多 50 个字符" };
  return { ok: true, name, error: "" };
}

/** 32-bit FNV-1a over UTF-16 code units plus the length; enough to notice a real edit. */
export function kbHashText(text: unknown): string {
  const s = String(text == null ? "" : text);
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return s.length.toString(36) + ":" + h.toString(36);
}

/** Why a path is refused before it is read, or "" when it is indexable. */
export function kbSkipReason(relPath: string, opts: { exts: readonly string[]; limits: KbLimits; extraExts?: readonly string[] }): string {
  const rel = kbNormRel(relPath);
  const parts = rel.split("/").filter(Boolean);
  if (!parts.length) return "空路径";
  if (parts.length > opts.limits.maxDepth) return "目录层级超过 " + opts.limits.maxDepth + " 层";
  for (let i = 0; i < parts.length - 1; i++) {
    const seg = parts[i].toLowerCase();
    if (seg.startsWith(".")) return "跳过隐藏目录 " + parts[i];
    if (KB_SKIP_DIRS.some((d) => d.toLowerCase() === seg)) return "跳过依赖/产物目录 " + parts[i];
  }
  const base = parts[parts.length - 1];
  if (base.startsWith(".")) return "跳过隐藏文件 " + base;
  for (const re of KB_SKIP_FILE_RES) {
    if (re.test(base)) return "跳过锁文件/构建产物 " + base;
  }
  const ext = kbExtOf(base);
  const allowed = opts.exts.concat(opts.extraExts || []);
  if (!ext || !allowed.some((e) => e.toLowerCase() === ext)) return "不支持的格式（" + (ext || "无扩展名") + "）";
  return "";
}

/** One planned read; `prev` is the mirrored row this path already has, if any. */
export interface KbPlanItem {
  entry: KbScanEntry;
  prev: KbFileRow | null;
}

export interface KbPlanSkip {
  relPath: string;
  reason: string;
}

export interface KbPlan {
  reads: KbPlanItem[];
  unchanged: KbScanEntry[];
  removals: KbFileRow[];
  skipped: KbPlanSkip[];
}

/**
 * Diff a traversal against the mirror.
 *
 * Pure and order-stable: entries are sorted by path, the file cap counts only indexable entries, and
 * a removal is any mirrored row whose path disappeared. A row whose size and mtime match is left
 * alone; everything else is read and hashed by the caller.
 */
export function kbPlanSync(
  entries: readonly KbScanEntry[],
  prevRows: readonly KbFileRow[],
  opts: { exts: readonly string[]; limits: KbLimits; extraExts?: readonly string[] },
): KbPlan {
  const byPath = new Map<string, KbFileRow>();
  for (const row of prevRows) byPath.set(kbNormRel(row.relPath), row);
  const sorted = entries
    .map((e) => ({ entry: e, rel: kbNormRel(e.relPath) }))
    .filter((x) => x.rel)
    .sort((a, b) => (a.rel < b.rel ? -1 : a.rel > b.rel ? 1 : 0));
  const reads: KbPlanItem[] = [];
  const unchanged: KbScanEntry[] = [];
  const skipped: KbPlanSkip[] = [];
  const seen = new Set<string>();
  let counted = 0;
  for (const { entry, rel } of sorted) {
    if (seen.has(rel)) continue;
    seen.add(rel);
    const reason = kbSkipReason(rel, opts);
    if (reason) {
      skipped.push({ relPath: rel, reason });
      continue;
    }
    if (counted >= opts.limits.maxFiles) {
      skipped.push({ relPath: rel, reason: "超过单库文件数上限（" + opts.limits.maxFiles + "）" });
      continue;
    }
    counted++;
    if (Number(entry.size) > opts.limits.maxFileBytes) {
      skipped.push({ relPath: rel, reason: "文件超过 " + Math.round(opts.limits.maxFileBytes / 1024) + " KB" });
      continue;
    }
    const prev = byPath.get(rel) || null;
    if (prev && Number(prev.size) === Number(entry.size) && Number(prev.mtime) === Number(entry.mtime) && prev.docId) {
      unchanged.push(entry);
      continue;
    }
    reads.push({ entry, prev });
  }
  const removals: KbFileRow[] = [];
  for (const row of prevRows) {
    const rel = kbNormRel(row.relPath);
    if (!seen.has(rel)) removals.push(row);
  }
  removals.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
  return { reads, unchanged, removals, skipped };
}

export interface KbSyncProgress {
  phase: "scan" | "index" | "cleanup" | "done";
  done: number;
  total: number;
  relPath?: string;
}

export interface KbSyncReport {
  ok: boolean;
  aborted: boolean;
  added: number;
  updated: number;
  removed: number;
  unchanged: number;
  docs: number;
  chunks: number;
  chars: number;
  skipped: KbPlanSkip[];
  failed: Array<{ relPath: string; error: string }>;
  elapsedMs: number;
  error?: string;
}

export interface KbSyncOptions {
  onProgress?: (p: KbSyncProgress) => void;
  shouldStop?: () => boolean;
}

/** A library plus the counters its card shows. `docs` here is the mirrored file count. */
export interface KbLibView extends KbLib {
  files: number;
}

export interface KbCreateInput {
  name: unknown;
  desc?: unknown;
  scope?: unknown;
  cardIds?: unknown;
  source?: unknown;
}

export interface KbSearchHit {
  title: string;
  relPath: string;
  libId: string;
  libName: string;
  docId: string;
  chunkOrd: number;
  score: number;
  text: string;
}

/** Normalise a stored (or corrupt) row; missing fields fall back to safe defaults. */
function libOf(raw: unknown): KbLib {
  const r = recOf(raw);
  const src = recOf(r.source);
  const stats = recOf(r.stats);
  const kind = strOf(src.kind);
  return {
    id: strOf(r.id),
    name: strOf(r.name) || "未命名知识库",
    desc: strOf(r.desc),
    scope: r.scope === "cards" ? "cards" : "all",
    cardIds: arrOf(r.cardIds).map(strOf).filter(Boolean),
    source: (kind === "handle" || kind === "native" || kind === "snapshot")
      ? { kind: kind, name: strOf(src.name) || "文件夹", path: src.path ? strOf(src.path) : undefined }
      : null,
    createdAt: numOf(r.createdAt, 0),
    updatedAt: numOf(r.updatedAt, 0),
    lastSyncAt: numOf(r.lastSyncAt, 0),
    stats: {
      docs: numOf(stats.docs, 0),
      chunks: numOf(stats.chunks, 0),
      chars: numOf(stats.chars, 0),
      skipped: numOf(stats.skipped, 0),
      failed: numOf(stats.failed, 0),
    },
  };
}

function fileOf(raw: unknown): KbFileRow {
  const r = recOf(raw);
  return {
    id: strOf(r.id),
    kbId: strOf(r.kbId),
    relPath: kbNormRel(r.relPath),
    docId: strOf(r.docId),
    size: numOf(r.size, 0),
    mtime: numOf(r.mtime, 0),
    hash: strOf(r.hash),
    chunks: numOf(r.chunks, 0),
    chars: numOf(r.chars, 0),
    at: numOf(r.at, 0),
  };
}

function sourceOf(raw: unknown): KbSourceInfo | null {
  const r = recOf(raw);
  const kind = strOf(r.kind);
  if (kind !== "handle" && kind !== "native" && kind !== "snapshot") return null;
  const name = strOf(r.name).trim();
  if (!name) return null;
  return { kind: kind, name: name, path: r.path ? String(r.path) : undefined };
}

function cardIdsOf(raw: unknown): string[] {
  const out: string[] = [];
  for (const id of arrOf(raw)) {
    const s = strOf(id).trim();
    if (s && out.indexOf(s) < 0) out.push(s);
  }
  return out;
}

/** Owner id used in the engine for a library's documents. */
export function kbOwnerOf(kbId: string): string {
  return "kb:" + String(kbId || "");
}

/** True when this owner string names a library rather than a character card. */
export function kbIsLibraryOwner(owner: unknown): boolean {
  return String(owner || "").indexOf("kb:") === 0;
}

/**
 * Fold a folder's text into the engine.
 *
 * The engine's chunking, id scheme and index stay authoritative; this function only decides what to
 * feed it. CRLF is normalised before hashing so a Windows checkout does not look edited on every
 * sync; a NUL byte means the file is binary despite its extension and is refused.
 */
export function kbCleanText(raw: unknown): { text: string; error: string } {
  const text = String(raw == null ? "" : raw).replace(/\r\n?/g, "\n");
  if (text.indexOf("\u0000") >= 0) return { text: "", error: "二进制内容" };
  const trimmed = text.trim();
  if (!trimmed) return { text: "", error: "空文件" };
  return { text: trimmed, error: "" };
}

export function createKbLibrary(ports: KbLibraryPorts) {
  const store = ports.store;
  const engine = ports.engine;

  function touch(): void {
    try {
      if (ports.changed) ports.changed();
    } catch (e) {
      // A repaint hook is a nicety; a broken one must not fail the write that called it.
    }
  }

  async function listLibs(): Promise<KbLibView[]> {
    const libs = (await store.listLibs()).map(libOf);
    const out: KbLibView[] = [];
    for (const lib of libs) {
      let files = 0;
      try {
        files = (await store.listFiles(lib.id)).length;
      } catch (e) {
        files = 0;
      }
      out.push(Object.assign({}, lib, { files: files }));
    }
    out.sort((a, b) => b.updatedAt - a.updatedAt);
    return out;
  }

  async function getLib(id: unknown): Promise<KbLibView | null> {
    const lib = libOf(await store.getLib(String(id || "")));
    if (!lib.id) return null;
    const files = await store.listFiles(lib.id);
    return Object.assign({}, lib, { files: files.length });
  }

  /** Recompute counters from the mirror and persist them; returns the fresh view. */
  async function refreshStats(id: unknown): Promise<KbLibView | null> {
    const lib = libOf(await store.getLib(String(id || "")));
    if (!lib.id) return null;
    const files = (await store.listFiles(lib.id)).map(fileOf);
    let chunks = 0;
    let chars = 0;
    for (const f of files) {
      chunks += f.chunks;
      chars += f.chars;
    }
    const next: KbLib = Object.assign({}, lib, {
      stats: {
        docs: files.length,
        chunks: chunks,
        chars: chars,
        skipped: lib.stats.skipped,
        failed: lib.stats.failed,
      },
    });
    await store.putLib(next);
    return Object.assign({}, next, { files: files.length });
  }

  async function create(input: KbCreateInput): Promise<KbLibView> {
    const name = kbNormalizeName(input.name);
    if (!name.ok) throw new Error(name.error);
    const now = ports.now();
    const src = sourceOf(input.source);
    const cardIds = cardIdsOf(input.cardIds);
    const scope: KbScope = input.scope === "cards" ? "cards" : "all";
    if (scope === "cards" && !cardIds.length) throw new Error("选「仅指定角色」时至少要选一个角色");
    const lib: KbLib = {
      id: ports.newId("kbl"),
      name: name.name,
      desc: String(input.desc == null ? "" : input.desc).trim().slice(0, 200),
      scope: scope,
      cardIds: scope === "cards" ? cardIds : [],
      source: src,
      createdAt: now,
      updatedAt: now,
      lastSyncAt: 0,
      stats: { docs: 0, chunks: 0, chars: 0, skipped: 0, failed: 0 },
    };
    await store.putLib(lib);
    touch();
    return Object.assign({}, lib, { files: 0 });
  }

  async function patch(id: unknown, fn: (lib: KbLib) => KbLib): Promise<KbLibView | null> {
    const lib = libOf(await store.getLib(String(id || "")));
    if (!lib.id) return null;
    const next = fn(lib);
    next.updatedAt = ports.now();
    await store.putLib(next);
    touch();
    return Object.assign({}, next, { files: (await store.listFiles(next.id)).length });
  }

  async function rename(id: unknown, rawName: unknown): Promise<KbLibView | null> {
    const name = kbNormalizeName(rawName);
    if (!name.ok) throw new Error(name.error);
    return patch(id, (lib) => Object.assign({}, lib, { name: name.name }));
  }

  async function setScope(id: unknown, rawScope: unknown, rawCards: unknown): Promise<KbLibView | null> {
    const scope: KbScope = rawScope === "cards" ? "cards" : "all";
    const cards = cardIdsOf(rawCards);
    if (scope === "cards" && !cards.length) throw new Error("选「仅指定角色」时至少要选一个角色");
    return patch(id, (lib) => Object.assign({}, lib, { scope: scope, cardIds: scope === "cards" ? cards : [] }));
  }

  async function setDesc(id: unknown, rawDesc: unknown): Promise<KbLibView | null> {
    return patch(id, (lib) => Object.assign({}, lib, { desc: String(rawDesc == null ? "" : rawDesc).trim().slice(0, 200) }));
  }

  /** Bind (or clear) the folder. The caller stores the handle separately, right after this call. */
  async function setSource(id: unknown, rawSource: unknown): Promise<KbLibView | null> {
    const src = sourceOf(rawSource);
    const next = await patch(id, (lib) => Object.assign({}, lib, { source: src }));
    if (next && !src) {
      try { await store.deleteHandle(next.id); } catch (e) { /* nothing bound */ }
    }
    return next;
  }

  /** Remove one library: every mirrored document, then the rows, the handle and the record. */
  async function remove(id: unknown): Promise<{ ok: boolean; removedDocs: number; error?: string }> {
    const lib = libOf(await store.getLib(String(id || "")));
    if (!lib.id) return { ok: false, removedDocs: 0, error: "知识库不存在" };
    const files = (await store.listFiles(lib.id)).map(fileOf);
    let removed = 0;
    for (const f of files) {
      if (f.docId) {
        try { await engine.removeDoc(f.docId); removed++; } catch (e) { /* already gone */ }
      }
      try { await store.deleteFile(f.id); } catch (e) { /* already gone */ }
    }
    try { await store.deleteHandle(lib.id); } catch (e) { /* none bound */ }
    await store.deleteLib(lib.id);
    touch();
    return { ok: true, removedDocs: removed };
  }

  /** Character-deletion cascade: drop the id from every scope list. */
  async function detachCard(cardId: unknown): Promise<number> {
    const cid = String(cardId || "");
    if (!cid) return 0;
    let touched = 0;
    for (const lib of (await store.listLibs()).map(libOf)) {
      if (lib.cardIds.indexOf(cid) < 0) continue;
      const next = Object.assign({}, lib, { cardIds: lib.cardIds.filter((x) => x !== cid), updatedAt: ports.now() });
      await store.putLib(next);
      touched++;
    }
    if (touched) touch();
    return touched;
  }

  /** Libraries visible to a speaking card ("" / null = the main agent). */
  async function visibleLibs(cardId: unknown): Promise<KbLibView[]> {
    const cid = String(cardId || "");
    const all = await listLibs();
    return all.filter((lib) => lib.scope === "all" || (!!cid && lib.cardIds.indexOf(cid) >= 0));
  }

  /** Owner ids + labels handed to the engine for one request. */
  async function scopesFor(cardId: unknown): Promise<KbScopeOwner[]> {
    // Deliberately not `visibleLibs`: that joins file counts per library (fine for the manager, an
    // N+1 read on every chat turn). Scope resolution only needs the registry rows.
    const cid = String(cardId || "");
    const libs = (await store.listLibs()).map(libOf);
    return libs
      .filter((lib) => lib.scope === "all" || (!!cid && lib.cardIds.indexOf(cid) >= 0))
      .map((lib) => ({ owner: kbOwnerOf(lib.id), label: lib.name }));
  }

  /** Reverse lookup used to label hits that came back from a library owner. */
  async function labelOf(owner: unknown): Promise<string> {
    const s = String(owner || "");
    if (!kbIsLibraryOwner(s)) return "";
    const lib = libOf(await store.getLib(s.slice(3)));
    return lib.id ? lib.name : "";
  }

  async function docs(id: unknown): Promise<KbFileRow[]> {
    const rows = (await store.listFiles(String(id || ""))).map(fileOf);
    rows.sort((a, b) => (a.relPath < b.relPath ? -1 : a.relPath > b.relPath ? 1 : 0));
    return rows;
  }

  async function removeDoc(id: unknown, relPath: unknown): Promise<{ ok: boolean; error?: string }> {
    const lib = libOf(await store.getLib(String(id || "")));
    if (!lib.id) return { ok: false, error: "知识库不存在" };
    const rel = kbNormRel(relPath);
    const row = (await store.listFiles(lib.id)).map(fileOf).find((f) => f.relPath === rel);
    if (!row) return { ok: false, error: "文件不在索引里：" + rel };
    try { await engine.removeDoc(row.docId); } catch (e) { /* already gone */ }
    await store.deleteFile(row.id);
    await refreshStats(lib.id);
    touch();
    return { ok: true };
  }

  async function search(id: unknown, query: unknown, topK?: unknown): Promise<KbSearchHit[]> {
    const lib = libOf(await store.getLib(String(id || "")));
    if (!lib.id) return [];
    const hits = await engine.searchMany([kbOwnerOf(lib.id)], String(query == null ? "" : query), Number(topK) || undefined);
    return hits.map((h) => ({
      title: strOf(h.title),
      relPath: strOf(h.title),
      libId: lib.id,
      libName: lib.name,
      docId: strOf(h.docId),
      chunkOrd: numOf(h.chunkOrd, 0),
      score: numOf(h.score, 0),
      text: strOf(h.text),
    }));
  }

  /** Where the progress hook currently is; sync reports through it and never blocks on it. */
  function emitProgress(opts: KbSyncOptions, p: KbSyncProgress): void {
    try {
      if (opts.onProgress) opts.onProgress(p);
    } catch (e) {
      // A throwing UI callback must not abort an index that is already writing documents.
    }
  }

  /**
   * Bring the mirror in line with the folder.
   *
   * Reads are sequential on purpose: IndexedDB writes serialise anyway, and one file at a time keeps
   * peak memory to a single document. Every per-file failure is collected — one unreadable file does
   * not cancel the other 300 — and a stop request ends the run with `aborted` plus the work already
   * committed.
   */
  async function sync(id: unknown, opts?: KbSyncOptions): Promise<KbSyncReport> {
    const started = ports.now();
    const options: KbSyncOptions = opts || {};
    const report: KbSyncReport = {
      ok: false, aborted: false, added: 0, updated: 0, removed: 0, unchanged: 0,
      docs: 0, chunks: 0, chars: 0, skipped: [], failed: [], elapsedMs: 0,
    };
    const lib = libOf(await store.getLib(String(id || "")));
    if (!lib.id) return Object.assign(report, { ok: false, error: "知识库不存在", elapsedMs: ports.now() - started });
    if (!lib.source) return Object.assign(report, { ok: false, error: "还没有绑定文件夹", elapsedMs: ports.now() - started });

    emitProgress(options, { phase: "scan", done: 0, total: 0 });
    let scanned: { entries: KbScanEntry[]; extraExts?: string[] };
    try {
      scanned = await ports.scan(lib.source, lib.id);
    } catch (e) {
      const msg = errText(e);
      return Object.assign(report, { ok: false, error: "扫描文件夹失败：" + msg, elapsedMs: ports.now() - started });
    }
    const entries = Array.isArray(scanned.entries) ? scanned.entries : [];
    const extraExts = arrOf(scanned.extraExts).map(strOf).filter(Boolean);
    const prevRows = (await store.listFiles(lib.id)).map(fileOf);
    const plan = kbPlanSync(entries, prevRows, { exts: KB_TEXT_EXTS, limits: KB_LIMITS, extraExts: extraExts });
    report.skipped = plan.skipped.slice();
    report.unchanged = plan.unchanged.length;

    const total = plan.reads.length + plan.removals.length;
    let done = 0;
    let charsUsed = 0;
    const owner = kbOwnerOf(lib.id);

    for (const item of plan.reads) {
      if (options.shouldStop && options.shouldStop()) {
        report.aborted = true;
        break;
      }
      const rel = kbNormRel(item.entry.relPath);
      done++;
      emitProgress(options, { phase: "index", done: done, total: total, relPath: rel });
      let text = "";
      try {
        text = await item.entry.read();
      } catch (e) {
        const msg = errText(e);
        report.failed.push({ relPath: rel, error: msg || "读取失败" });
        continue;
      }
      const clean = kbCleanText(text);
      if (clean.error) {
        report.failed.push({ relPath: rel, error: clean.error });
        continue;
      }
      let body = clean.text;
      if (body.length > KB_LIMITS.maxFileChars) body = body.slice(0, KB_LIMITS.maxFileChars);
      if (charsUsed + body.length > KB_LIMITS.maxTotalChars) {
        report.skipped.push({ relPath: rel, reason: "本次同步总字数超过 " + Math.round(KB_LIMITS.maxTotalChars / 10000) + " 万字上限" });
        continue;
      }
      const hash = kbHashText(body);
      if (item.prev && item.prev.hash === hash && item.prev.docId) {
        // Same bytes, newer timestamp: refresh the stamp so the next run takes the fast path.
        await store.putFile(Object.assign({}, item.prev, { size: Number(item.entry.size), mtime: Number(item.entry.mtime), at: ports.now() }));
        report.unchanged++;
        continue;
      }
      try {
        if (item.prev && item.prev.docId) {
          try { await engine.removeDoc(item.prev.docId); } catch (e) { /* the chunk rows are the truth */ }
        }
        const imported = await engine.importText(owner, rel, body, "folder", {
          libId: lib.id,
          libName: lib.name,
          relPath: rel,
          size: Number(item.entry.size),
          mtime: Number(item.entry.mtime),
          hash: hash,
          noEntities: true,
        });
        const row: KbFileRow = {
          id: lib.id + "::" + rel,
          kbId: lib.id,
          relPath: rel,
          docId: strOf(imported.docId),
          size: Number(item.entry.size),
          mtime: Number(item.entry.mtime),
          hash: hash,
          chunks: numOf(imported.chunks, 0),
          chars: numOf(imported.chars, body.length),
          at: ports.now(),
        };
        await store.putFile(row);
        charsUsed += body.length;
        if (item.prev) report.updated++;
        else report.added++;
      } catch (e) {
        const msg = errText(e);
        report.failed.push({ relPath: rel, error: msg || "写入索引失败" });
      }
    }

    if (!report.aborted) {
      for (const row of plan.removals) {
        if (options.shouldStop && options.shouldStop()) {
          report.aborted = true;
          break;
        }
        done++;
        emitProgress(options, { phase: "cleanup", done: done, total: total, relPath: row.relPath });
        try { await engine.removeDoc(row.docId); } catch (e) { /* already gone */ }
        try { await store.deleteFile(row.id); } catch (e) { /* already gone */ }
        report.removed++;
      }
    }

    const files = (await store.listFiles(lib.id)).map(fileOf);
    let chunks = 0;
    let chars = 0;
    for (const f of files) {
      chunks += f.chunks;
      chars += f.chars;
    }
    report.docs = files.length;
    report.chunks = chunks;
    report.chars = chars;
    const next: KbLib = Object.assign({}, lib, {
      updatedAt: ports.now(),
      lastSyncAt: report.aborted ? lib.lastSyncAt : ports.now(),
      stats: { docs: files.length, chunks: chunks, chars: chars, skipped: report.skipped.length, failed: report.failed.length },
    });
    await store.putLib(next);
    report.elapsedMs = ports.now() - started;
    report.ok = !report.aborted && !report.failed.length;
    emitProgress(options, { phase: "done", done: total, total: total });
    touch();
    return report;
  }

  return {
    list: listLibs,
    get: getLib,
    create: create,
    rename: rename,
    setDesc: setDesc,
    setScope: setScope,
    setSource: setSource,
    remove: remove,
    detachCard: detachCard,
    visible: visibleLibs,
    scopesFor: scopesFor,
    labelOf: labelOf,
    docs: docs,
    removeDoc: removeDoc,
    refreshStats: refreshStats,
    search: search,
    sync: sync,
  };
}

export type KbLibrary = ReturnType<typeof createKbLibrary>;
