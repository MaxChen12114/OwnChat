// server/local.mjs — the desktop host: run the OwnChat Cloudflare Worker on plain Node.
//
// This is the supported self-hosted entry (the Tauri shell spawns it as the `host` service on port
// 8787; a developer can also run it by hand). Every binding the worker reads is emulated here:
//   env.ASSETS.fetch(request)   static files from the active UI root (the verified downloaded bundle,
//                               or the installer's public/), GET/HEAD only, with SPA fallback
//   env.TAVERN_SYNC             get/put/delete over a SQLite `sync_kv` table (no list, no TTL)
//   env.TAVERN_EVENTS           D1-ish prepare/bind/all/first/run/batch over the unified schema
//   ctx.waitUntil(promise)      fire-and-forget with error logging
//   .dev.vars / process.env     secrets (process env wins; data-dir .dev.vars beats the app one)
//
// Access gate (no bare server): a CHAT_PASSWORD is mandatory. Resolution order is process env,
// data-dir .dev.vars, app-root .dev.vars, then the persisted `<data dir>/admin-password.txt`; if none
// exists one is generated and written there (0600) on first run. The value is never printed — the
// path is, because a headless start must still be usable. `CHAT_MODE` defaults to `private` here, so
// an unauthenticated POST /api/chat cannot spend the owner's quota by accident.
//
// Data layout: one directory, one SQLite file (`ownchat.db`) shared with the Tauri rusqlite adapter.
// The sidecar owns the `sync_kv` table (the /sync blob) and the migration ledger; `native_kv` belongs
// to the shell's kv_* commands. A legacy `ownchat.sqlite` is renamed into place on first start.
//
// CORS: the page is served either from the app protocol (`tauri://localhost` / `http://tauri.localhost`,
// the installer fallback) or from this server (`http://127.0.0.1:<port>`, the downloaded UI). A
// remote host configured by the user is another origin. Browser calls therefore need CORS headers.
// Origins are reflected because the access gate is a Bearer token, never a cookie: a hostile page can
// send a request but cannot read the answer without the password.
//
// Deliberate limits (fail loud instead of pretending):
//   · no Range requests on static files (Cloudflare assets supports them)
//   · no streaming request bodies (response bodies are streamed)
//   · no CF-only behaviours (cf object, cache API, scheduled events, email)
//
// Usage: node server/local.mjs [--port 8787] [--host 127.0.0.1] [--data-dir ./.local-data]
//                               [--app-root .] [--root <data dir alias, Tauri services.rs contract>]
//   LOCAL_QUIET=1 silences the per-request log (smoke tests use it).

import fs from "node:fs";
import http from "node:http";
import path from "node:path";
import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import { pathToFileURL } from "node:url";
import { Readable } from "node:stream";
import { DatabaseSync } from "node:sqlite";
import { createUiBundleManager, loadHostInfo } from "./ui-bundle.mjs";
import { loadUiBundleConfig } from "./ui-manifest.mjs";

const HERE = import.meta.dirname;
const DEFAULT_APP_ROOT = path.resolve(HERE, "..");
const MAX_REQUEST_BYTES = 32 * 1024 * 1024;
const QUIET = process.env.LOCAL_QUIET === "1";
const HOST_NAME = "node-sidecar";
const ADMIN_PASSWORD_FILE = "admin-password.txt";
/** API prefixes that a cross-origin page may call; the static tree is same-origin only. */
const CORS_PATHS = ["/api/", "/sync", "/img/", "/__ui/"];

// ─────────────────────────── CLI / env ───────────────────────────

function parseArgs(argv) {
  const out = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith("--")) continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next === undefined || next.startsWith("--")) out[key] = true;
    else { out[key] = next; i++; }
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));

function intArg(value, fallback, name) {
  if (value === undefined) return fallback;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 0 || n > 65535) {
    console.error(`[local] invalid ${name}: ${value}`);
    process.exit(1);
  }
  return n;
}

const APP_ROOT = path.resolve(String(args["app-root"] || DEFAULT_APP_ROOT));
const PORT = intArg(args.port ?? process.env.PORT, 8787, "port");
const HOST = String(args.host || process.env.HOST || "127.0.0.1");
// services.rs passes `--root <dir>` to every sidecar; for the main server that directory is the
// writable data home, not the app root (assets come from this script's own location).
const DATA_DIR = path.resolve(String(args["data-dir"] || args.root || process.env.DATA_DIR || path.join(APP_ROOT, ".local-data")));
// The static root is owned by server/ui-bundle.mjs: it returns the verified downloaded version, or
// the installer's public/ as the fallback. There is deliberately no `PUBLIC_DIR` copy here.
// One file for the unified store, shared with src-tauri's rusqlite adapter (same directory, same
// ledger). `ownchat.sqlite` is the spike-era name and is renamed on first start.
const DB_FILE = path.join(DATA_DIR, "ownchat.db");
const LEGACY_DB_FILE = path.join(DATA_DIR, "ownchat.sqlite");
// `--no-plugins` disables the Node-side plugin host for this run. It exists so a plugin that wedges
// its own route (or floods the log) can be bypassed without moving files out of the data dir, which
// is the only other lever an operator has on a headless box.
const NO_PLUGINS = args["no-plugins"] === true || args["no-plugins"] === "" || process.env.NO_PLUGINS === "1";

// ─────────────────────────── .dev.vars ───────────────────────────

/** Minimal .dev.vars parser: KEY=VALUE, `#` comments, optional single/double quotes. */
function parseDevVars(text) {
  const out = {};
  for (const rawLine of String(text || "").split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const eq = line.indexOf("=");
    if (eq <= 0) {
      console.warn(`[local] .dev.vars: ignoring line without KEY=VALUE: ${line.slice(0, 40)}`);
      continue;
    }
    const key = line.slice(0, eq).trim().replace(/^export\s+/, "");
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      console.warn(`[local] .dev.vars: invalid key: ${key.slice(0, 40)}`);
      continue;
    }
    let value = line.slice(eq + 1).trim();
    if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
      value = value.slice(1, -1);
    }
    out[key] = value;
  }
  return out;
}

function loadEnv() {
  const env = {};
  // Two locations, data dir last: a packaged app cannot write next to its own resources, so operator
  // overrides live beside the database. Within a location, the later file wins on a duplicate key.
  const candidates = [path.join(APP_ROOT, ".dev.vars"), path.join(DATA_DIR, ".dev.vars")];
  const seen = new Set();
  let fileCount = 0;
  let devVarsPassword = false;
  for (const devVarsPath of candidates) {
    if (!fs.existsSync(devVarsPath)) continue;
    const vars = parseDevVars(fs.readFileSync(devVarsPath, "utf8"));
    Object.assign(env, vars);
    fileCount += Object.keys(vars).length;
    if (String(vars.CHAT_PASSWORD || "").trim()) devVarsPassword = true;
    seen.add(devVarsPath);
  }
  // Container / shell env wins: an operator overriding one key should not have to edit a file.
  for (const [k, v] of Object.entries(process.env)) if (v !== undefined) env[k] = v;
  return { env, fileCount, files: [...seen], devVarsPassword };
}

/**
 * Resolve the admin password, generating and persisting one on first run.
 * @returns {{ password: string, source: "env"|"dev.vars"|"file"|"generated", file: string }}
 */
function resolveAdminPassword(env, devVarsPassword, dataDir) {
  const fromEnv = String(env.CHAT_PASSWORD || "").trim();
  const file = path.join(dataDir, ADMIN_PASSWORD_FILE);
  if (fromEnv) return { password: fromEnv, source: devVarsPassword ? "dev.vars" : "env", file };
  let existing = "";
  try {
    existing = fs.readFileSync(file, "utf8").trim();
  } catch (e) {
    // Absent on first run is the normal path; anything else (permissions) surfaces on write below.
  }
  if (existing) return { password: existing, source: "file", file };
  const generated = crypto.randomBytes(18).toString("base64url");
  fs.mkdirSync(dataDir, { recursive: true });
  fs.writeFileSync(file, generated + "\n", { encoding: "utf8", mode: 0o600 });
  return { password: generated, source: "generated", file };
}

// ─────────────────────────── prompt registries ───────────────────────────

// src/prompts/registry.ts statically imports four generated files (gitignored). wrangler runs the
// generator through [build]; here it is generated on demand so a fresh clone can start with plain
// `node server/local.mjs`.
function ensurePromptRegistries() {
  const generated = [
    path.join(APP_ROOT, "src/prompts/bases/unlocked/index.js"),
    path.join(APP_ROOT, "src/prompts/bases/locked/index.js"),
    path.join(APP_ROOT, "src/prompts/presets/index.js"),
    path.join(APP_ROOT, "src/prompts/skills/index.js"),
  ];
  const missing = generated.filter((p) => !fs.existsSync(p));
  if (!missing.length) return;
  console.log(`[local] generated prompt registries missing (${missing.length}); running tooling/scripts/gen-prompts.mjs`);
  const r = spawnSync(process.execPath, [path.join(APP_ROOT, "tooling/scripts/gen-prompts.mjs")], {
    cwd: APP_ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (r.status !== 0) {
    console.error("[local] tooling/scripts/gen-prompts.mjs failed; cannot start");
    process.exit(r.status || 1);
  }
}

// ─────────────────────────── ASSETS ───────────────────────────

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".md": "text/markdown; charset=utf-8",
  ".xml": "application/xml; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
  ".pdf": "application/pdf",
  ".zip": "application/zip",
  ".bin": "application/octet-stream",
};

function isInside(root, target) {
  return target === root || target.startsWith(root + path.sep);
}

function plain(status, text, extraHeaders = {}) {
  return new Response(text, {
    status,
    headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-cache", ...extraHeaders },
  });
}

/**
 * Static-asset shim. Contract: `fetch(request) -> Response`, GET/HEAD only, path confined to the
 * served tree. The tree is resolved per request because the desktop serves the currently verified
 * UI bundle (server/ui-bundle.mjs) and falls back to the installer's public/ — the Worker itself is
 * unchanged, it just sees env.ASSETS answer from whichever root is active.
 *
 * `options.entry` + `options.spaFallback` implement the desktop static contract: HTML is no-store
 * (a navigation must never reuse a previous shell), everything else is no-cache + ETag, and an
 * unknown extension-less navigation falls back to the entry file. Cloudflare's production assets
 * binding is untouched by this shim.
 */
export function makeAssets(publicDir, options = {}) {
  const resolveDir = typeof publicDir === "function" ? publicDir : () => publicDir;
  const entry = options.entry || "index.html";
  const spaFallback = options.spaFallback !== false;

  return {
    async fetch(request) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return plain(405, "Method Not Allowed", { Allow: "GET, HEAD" });
      }
      const url = new URL(request.url);
      let pathname;
      try {
        pathname = decodeURIComponent(url.pathname);
      } catch {
        return plain(400, "Bad Request");
      }
      // Windows: reject backslashes and colons outright. A backslash is treated as a separator by
      // the OS but not by the URL parser, and `file.txt:stream` opens an NTFS alternate stream.
      if (pathname.includes("\0") || pathname.includes("\\") || pathname.includes(":")) {
        return plain(400, "Bad Request");
      }
      let realRoot;
      try {
        const dir = resolveDir();
        if (!dir || !fs.existsSync(dir) || !fs.statSync(dir).isDirectory()) return plain(503, "UI Unavailable");
        realRoot = fs.realpathSync.native(dir);
      } catch (e) {
        return plain(503, "UI Unavailable");
      }
      const abs = path.resolve(realRoot, "." + pathname);
      if (!isInside(realRoot, abs)) return plain(404, "Not Found");

      let stat;
      try { stat = fs.statSync(abs); } catch { stat = null; }

      if (stat && stat.isDirectory()) {
        if (!pathname.endsWith("/")) {
          const location = pathname + "/" + url.search;
          return new Response(null, { status: 308, headers: { Location: location, "Cache-Control": "no-cache" } });
        }
        return fileResponse(path.join(abs, "index.html"), realRoot, request);
      }
      if (stat && stat.isFile()) return fileResponse(abs, realRoot, request);

      // SPA fallback: a navigation-shaped GET (no file extension, HTML accepted) gets the entry
      // file. A missing .js/.css is still a 404 — hiding a broken asset is worse than showing it.
      if (spaFallback && !pathname.endsWith("/")) {
        const accept = String(request.headers.get("accept") || "");
        const last = pathname.split("/").pop() || "";
        if (accept.includes("text/html") && path.posix.extname(last) === "") {
          return fileResponse(path.join(realRoot, entry), realRoot, request);
        }
      }
      return plain(404, "Not Found");
    },
  };
}

function fileResponse(absPath, realRoot, request) {
  // Resolve symlinks/junctions *after* the lexical confinement check: a link inside public/ may
  // point anywhere, and following it out of the tree would be an escape. Fail closed.
  let real, stat;
  try {
    real = fs.realpathSync.native(absPath);
    if (!isInside(realRoot, real)) return plain(404, "Not Found");
    stat = fs.statSync(real);
  } catch { return plain(404, "Not Found"); }
  if (!stat.isFile()) return plain(404, "Not Found");
  const ext = path.extname(real).toLowerCase();
  const isHtml = ext === ".html" || ext === ".htm";
  const etag = `"${stat.size.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`;
  const headers = {
    "Content-Type": MIME[ext] || "application/octet-stream",
    "Content-Length": String(stat.size),
    // HTML must never be reused: the shell is versioned by the bundle pointer, not by HTTP cache.
    "Cache-Control": isHtml ? "no-store" : "no-cache",
  };
  if (!isHtml) {
    headers.ETag = etag;
    if (request.headers.get("if-none-match") === etag) {
      return new Response(null, { status: 304, headers: { ETag: etag, "Cache-Control": "no-cache" } });
    }
  }
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  const stream = Readable.toWeb(fs.createReadStream(real));
  return new Response(stream, { status: 200, headers });
}

// ─────────────────────────── KV ───────────────────────────

/**
 * TAVERN_SYNC over `sync_kv`. The table name is deliberately not `kv`: the shell's settings table
 * lives in `native_kv`, and the spike-era `kv` shape is copied here once (see main()).
 */
export function makeKv(db) {
  const getStmt = db.prepare("SELECT value FROM sync_kv WHERE key = ?");
  const putStmt = db.prepare("INSERT INTO sync_kv (key, value, updated_at) VALUES (?, ?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at");
  const delStmt = db.prepare("DELETE FROM sync_kv WHERE key = ?");
  return {
    async get(key, options) {
      const row = getStmt.get(String(key));
      if (!row) return null;
      if (options && options.type === "json") return JSON.parse(row.value);
      return row.value;
    },
    async put(key, value) {
      // The worker only ever writes strings (JSON blobs). Anything else is a bug here, not a
      // feature request: fail loud instead of silently stringifying an ArrayBuffer.
      if (typeof value !== "string") throw new TypeError("local KV shim only accepts string values");
      putStmt.run(String(key), value, Date.now());
    },
    async delete(key) {
      delStmt.run(String(key));
    },
  };
}

/** Create the sync table and carry rows over from the spike-era three-column `kv` table, once. */
export function ensureSyncKv(db) {
  db.exec("CREATE TABLE IF NOT EXISTS sync_kv (key TEXT PRIMARY KEY, value TEXT NOT NULL, updated_at INTEGER NOT NULL)");
  const tables = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'kv'").all();
  if (!tables.length) return 0;
  const columns = db.prepare("PRAGMA table_info(kv)").all().map((r) => String(r.name));
  // The shell's old settings table is four columns (namespace first); the sidecar's is exactly three.
  const legacy = columns.length === 3 && columns.includes("key") && columns.includes("value");
  if (!legacy) return 0;
  const copied = db
    .prepare("INSERT OR IGNORE INTO sync_kv (key, value, updated_at) SELECT key, value, COALESCE(updated_at, 0) FROM kv")
    .run();
  const moved = Number(copied.changes || 0);
  if (moved > 0) console.log(`[local] migrated ${moved} row(s) from legacy kv → sync_kv`);
  return moved;
}

/**
 * Apply every `migrations/*.sql` in filename order, recording each in `_migrations`.
 * Extracted so test/sidecar-db.test.mjs exercises the real runner (idempotence included) instead of
 * re-implementing the ledger rule.
 * @returns the file names, in application order
 */
export function applyMigrations(db, migrationsDir) {
  if (!fs.existsSync(migrationsDir)) throw new Error(`migrations dir missing: ${migrationsDir}`);
  db.exec("CREATE TABLE IF NOT EXISTS _migrations (name TEXT PRIMARY KEY, ts INTEGER NOT NULL)");
  const applied = new Set(db.prepare("SELECT name FROM _migrations").all().map((r) => String(r.name)));
  const files = fs.readdirSync(migrationsDir).filter((f) => f.endsWith(".sql")).sort();
  for (const file of files) {
    if (applied.has(file)) continue;
    const sql = fs.readFileSync(path.join(migrationsDir, file), "utf8");
    db.exec(sql);
    // INSERT OR IGNORE: the desktop shell may apply the same ledger through rusqlite at the same
    // moment; a duplicate-key race must not take the host down.
    db.prepare("INSERT OR IGNORE INTO _migrations (name, ts) VALUES (?, ?)").run(file, Date.now());
  }
  return files;
}

// ─────────────────────────── D1 ───────────────────────────

class D1Statement {
  constructor(db, sql, params = []) {
    this.db = db;
    this.sql = sql;
    this.params = params;
  }
  bind(...params) {
    return new D1Statement(this.db, this.sql, params);
  }
  async all() {
    const results = this.db.prepare(this.sql).all(...this.params);
    return { results, success: true, meta: {} };
  }
  async first(column) {
    const row = this.db.prepare(this.sql).get(...this.params);
    if (row === undefined || row === null) return null;
    if (column !== undefined) return row[column] ?? null;
    return row;
  }
  async run() {
    const r = this.db.prepare(this.sql).run(...this.params);
    return {
      success: true,
      results: [],
      meta: { changes: Number(r.changes || 0), last_row_id: Number(r.lastInsertRowid || 0) },
    };
  }
}

/** D1 shim limited to prepare/bind/all/first/run/batch — the surface src/worker.ts uses. */
export function makeD1(db) {
  // 2026-11-28: one connection, many concurrent HTTP requests. Two overlapping batch() calls used
  // to interleave BEGIN/COMMIT on the same connection ("cannot start a transaction within a
  // transaction"). Serialise the batches through a promise chain; single statements stay
  // auto-commit and need no lock.
  let txChain = Promise.resolve();
  return {
    prepare(sql) {
      return new D1Statement(db, sql);
    },
    async batch(statements) {
      const run = async () => {
        const out = [];
        db.exec("BEGIN");
        try {
          for (const stmt of statements) out.push(await stmt.run());
          db.exec("COMMIT");
        } catch (e) {
          db.exec("ROLLBACK");
          throw e;
        }
        return out;
      };
      const next = txChain.then(run, run);
      txChain = next.then(
        () => undefined,
        () => undefined,
      );
      return next;
    },
  };
}

// ─────────────────────────── request / response bridge ───────────────────────────

function nodeHeadersToWeb(req) {
  const headers = new Headers();
  for (const [name, value] of Object.entries(req.headers)) {
    if (value === undefined) continue;
    if (Array.isArray(value)) for (const v of value) headers.append(name, v);
    else headers.set(name, value);
  }
  return headers;
}

async function readRequestBody(req) {
  const chunks = [];
  let size = 0;
  for await (const chunk of req) {
    size += chunk.length;
    if (size > MAX_REQUEST_BYTES) {
      const err = new Error("request body too large");
      err.code = "E_TOO_LARGE";
      throw err;
    }
    chunks.push(chunk);
  }
  return chunks.length ? Buffer.concat(chunks) : null;
}

/** Whether a path is part of the API surface a cross-origin page may call. */
function isCorsPath(pathname) {
  const p = String(pathname || "");
  for (const prefix of CORS_PATHS) {
    // "/sync" is both a path of its own (the main blob GET/PUT) and a prefix (/sync/chat/events).
    if (prefix === "/sync") {
      if (p === "/sync" || p.startsWith("/sync/")) return true;
      continue;
    }
    if (p.startsWith(prefix)) return true;
  }
  return false;
}

/** CORS headers for one reflected origin; a worker route that set its own ACAO keeps it. */
function addCors(headers, origin) {
  if (!origin) return;
  const has = Object.keys(headers).some((k) => k.toLowerCase() === "access-control-allow-origin");
  if (has) return;
  headers["Access-Control-Allow-Origin"] = origin;
  headers["Vary"] = headers["Vary"] ? headers["Vary"] + ", Origin" : "Origin";
  headers["Access-Control-Allow-Methods"] = "GET, HEAD, POST, PUT, DELETE, OPTIONS";
  headers["Access-Control-Allow-Headers"] = "authorization, content-type";
  headers["Access-Control-Max-Age"] = "600";
}

function writeWebResponse(res, response, origin) {
  const headers = {};
  for (const [name, value] of response.headers) {
    if (name.toLowerCase() === "set-cookie") continue;
    headers[name] = value;
  }
  const cookies = typeof response.headers.getSetCookie === "function" ? response.headers.getSetCookie() : [];
  if (cookies.length) headers["set-cookie"] = cookies;
  addCors(headers, origin);

  // `writeHead(status, undefined, headers)` would treat `undefined` as the headers argument in
  // some Node versions; branch instead of relying on that overload.
  if (response.statusText) res.writeHead(response.status, response.statusText, headers);
  else res.writeHead(response.status, headers);
  if (!response.body) { res.end(); return; }  const body = Readable.fromWeb(response.body);
  body.on("error", (e) => {
    console.error("[local] response stream error:", e && e.message);
    res.destroy(e);
  });
  body.pipe(res);
}

// ─────────────────────────── boot ───────────────────────────

async function main() {
  ensurePromptRegistries();

  fs.mkdirSync(DATA_DIR, { recursive: true });
  // Spike-era file name: rename rather than ignore, so a user who already ran the sidecar keeps the
  // /sync blob. A failed rename (file locked) falls through to a fresh database only after a warning.
  if (!fs.existsSync(DB_FILE) && fs.existsSync(LEGACY_DB_FILE)) {
    try {
      fs.renameSync(LEGACY_DB_FILE, DB_FILE);
      for (const suffix of ["-wal", "-shm"]) {
        const from = LEGACY_DB_FILE + suffix;
        if (fs.existsSync(from)) fs.renameSync(from, DB_FILE + suffix);
      }
      console.log(`[local] renamed legacy ${path.basename(LEGACY_DB_FILE)} → ${path.basename(DB_FILE)}`);
    } catch (e) {
      console.warn(`[local] could not rename ${LEGACY_DB_FILE}: ${(e && e.message) || e}`);
    }
  }

  const db = new DatabaseSync(DB_FILE);
  db.exec("PRAGMA journal_mode = WAL");
  db.exec("PRAGMA busy_timeout = 5000");

  // 2026-11-28（T1）：按文件名顺序应用 migrations/*.sql，用 _migrations 留痕。
  // 每个文件自身也是幂等的（IF NOT EXISTS），账本只是省掉重复执行与给出可查的历史。
  const migrationsDir = path.join(APP_ROOT, "migrations");
  const files = applyMigrations(db, migrationsDir);
  ensureSyncKv(db);

  const loaded = loadEnv();
  const env = loaded.env;
  const auth = resolveAdminPassword(env, loaded.devVarsPassword, DATA_DIR);
  env.CHAT_PASSWORD = auth.password;
  // Safe default for a self-hosted box: without an access token there is no chat. An operator can
  // still opt into CHAT_MODE=byo/open explicitly.
  const mode = String(env.CHAT_MODE || "").trim().toLowerCase();
  if (!mode) env.CHAT_MODE = "private";

  // ── Downloadable UI bundle ───────────────────────────────────────────────────────────────────
  //
  // The desktop serves the currently verified UI bundle; the installer's public/ is the fallback.
  // All state lives in server/ui-bundle.mjs; this file only wires the HTTP surface and points the
  // Worker's ASSETS binding at whatever root is active, so /api, /sync, /config.js and the old-path
  // redirects keep flowing through the Worker exactly as before.
  let uiConfig = null;
  try {
    uiConfig = loadUiBundleConfig(APP_ROOT);
  } catch (e) {
    console.error(`[local] UI 包契约配置不可用（继续以安装包内页面运行）：${(e && e.message) || e}`);
  }
  const hostInfo = loadHostInfo(APP_ROOT, uiConfig);
  if (hostInfo.error) console.warn(`[local] UI 包宿主信息：${hostInfo.error}`);
  if (hostInfo.uiSourceError) console.warn(`[local] UI 包渠道：${hostInfo.uiSourceError}`);
  const uiBundle = createUiBundleManager({
    appRoot: APP_ROOT,
    dataDir: DATA_DIR,
    config: uiConfig,
    hostInfo,
    manifestUrl: String(args["ui-manifest-url"] || process.env.OWNCHAT_UI_MANIFEST_URL || "").trim() || undefined,
    log: {
      info: (m) => console.log(m),
      warn: (m) => console.warn(m),
      error: (m) => console.error(m),
    },
  });
  try {
    const uiStatus = await uiBundle.init();
    console.log(`[local] ui bundle: source=${uiStatus.source || "-"} version=${uiStatus.version || "-"} origin=${uiStatus.origin} ready=${uiStatus.ready} seed=${uiStatus.seedVersion || "-"}`);
  } catch (e) {
    console.error(`[local] UI 包初始化失败（继续以安装包内页面运行）：${(e && e.stack) || e}`);
  }

  env.ASSETS = makeAssets(() => uiBundle.currentRoot(), {
    entry: (uiConfig && uiConfig.entry) || uiBundle.entryName(),
    spaFallback: true,
  });
  env.TAVERN_SYNC = makeKv(db);
  env.TAVERN_EVENTS = makeD1(db);

  const pending = new Set();
  const ctx = {
    waitUntil(promise) {
      const p = Promise.resolve(promise).catch((e) => console.error("[local] waitUntil:", e && e.message));
      pending.add(p);
      p.finally(() => pending.delete(p));
    },
    passThroughOnException() {},
  };

  const worker = (await import("../src/worker.ts")).default;
  if (!worker || typeof worker.fetch !== "function") throw new Error("src/worker.ts has no fetch handler");

  // ── Node-side plugin host (2026-12-05) ────────────────────────────────────────────────────────
  //
  // Opt-in by directory existence, never by a feature flag being on. The plugins dir lives under the
  // DATA dir (not the app tree) so an installed plugin survives an app update; `--no-plugins` turns
  // the subsystem off for a run. With no directory the host mounts nothing and matchPluginRoute()
  // answers null for every path, which is why an install that has never installed a plugin behaves
  // exactly as it did before this batch.
  //
  // Failure policy: boot() never throws, and a throw around it is caught here too. A plugin must not
  // be able to take the desktop host down; a broken package is reported and the server keeps serving.
  let pluginHost = null;
  // Declared beside pluginHost, not inside the try: the request handler below needs it, and the
  // handler is defined in the outer scope. A `const` inside the try would make both /api/plugins/tools
  // branches a TDZ error rather than a working route.
  let pluginTools = null;
  if (!NO_PLUGINS) {
    try {
      const { createNodePluginHost } = await import("../services/plugin/node-host.ts");
      const { createDshServices } = await import("../services/plugin/dsh-services.ts");
      const { createLocalLlmStream } = await import("../services/plugin/llm-local.ts");
      const { createHostSettings } = await import("../services/plugin/host-settings.ts");
      const { createHostTools } = await import("../services/plugin/host-tools.ts");
      // The shim's home resolution reads this, so a plugin's files land under OUR data dir next to
      // ownchat.db instead of ~/.dsh (which belongs to a real DSH install, not to us).
      process.env.OWNCHAT_DATA_DIR = DATA_DIR;
      // Credential lookup delegates to the host's own secret store: a plugin asking for an API key
      // gets the same value the Worker would use, from the same .dev.vars / process env.
      const dshServices = createDshServices({
        credentials: { lookup: (name) => { const v = env[name]; return typeof v === "string" && v !== "" ? v : undefined; } },
        // The `llm` backend is this host's OWN /api/chat — the same path the page uses, with the same
        // prompt assembly and the same channel resolution. A plugin that asks for a completion gets
        // an answer produced by our Worker, not by a second, divergent model path.
        llm: {
          stream: createLocalLlmStream({
            baseUrl: () => `http://${HOST}:${PORT}`,
            password: () => String(env.CHAT_PASSWORD || ""),
            // There is no separate unlock token on the desktop host: the access gate IS the password,
            // and the content-tier unlock is a page concept. Leaving this absent keeps the request on
            // the locked tier, which is the correct default (no persona base is injected).
            selection: () => ({ provider: "", model: "" }),
          }),
        },
        defaultModel: () => ({ provider: "", model: "" }),
      });
      // ── tools / settings: the two stateful services ─────────────────────────────────────────
      //
      // They are NOT part of createDshServices because each needs configuration this host owns:
      //
      //   settings  → a directory. One JSON file per plugin namespace under <dataDir>/plugin-settings/,
      //               deliberately beside ownchat.db rather than in it: a plugin's config must survive a
      //               schema migration, and a plugin that corrupts its own namespace must not reach the
      //               conversation store. Three sampled packages inject this service (mobile ×41 update
      //               calls, workbuddy, perm-gate) and none of them activates without it.
      //
      //   tools     → the app's real tool registry. `register` is left unset here on purpose: the
      //               agent's ToolRegistry lives in the PAGE bundle (services/tools/agent/), not in this
      //               Node sidecar, so wiring it from here would be a lie. The page pulls this service's
      //               tool list over HTTP and forwards the call back (see /api/plugins/tools/*).
      //
      //               `waterfall` IS wired, and it is not optional: without it every call is allowed,
      //               so a permission plugin like dsh-perm-gate would install itself, subscribe to
      //               `tools/pre-execute`, and never be asked. The bus below is the SAME instance the
      //               plugin host hands to every plugin view — a second bus would recreate that bug
      //               from the other side, and the failure would again be silence rather than an error.
      const { createEventBus } = await import("../core/cordis-compat.ts");
      const { waterfallFromBus } = await import("../services/plugin/host-tools.ts");
      const pluginBus = createEventBus();
      const pluginSettings = createHostSettings({
        dir: path.join(DATA_DIR, "plugin-settings"),
        onError: (ns, e) => console.error("[local] 插件设置 " + ns + " 出错：" + ((e && e.message) || e)),
      });
      const pluginToolsCreated = createHostTools({
        waterfall: waterfallFromBus(pluginBus),
        onError: (name, e) => console.error("[local] 工具 " + name + " 出错：" + ((e && e.message) || e)),
      });
      // Hand the request handler the same instance the plugins registered into.
      pluginTools = pluginToolsCreated;
      const pluginServices = {
        ...dshServices,
        settings: pluginSettings,
        tools: pluginTools,
      };
      pluginHost = createNodePluginHost({
        pluginsDir: path.join(DATA_DIR, "plugins"),
        port: () => PORT,
        origin: () => `http://${HOST}:${PORT}`,
        services: pluginServices,
        bus: pluginBus,
        // A real DSH plugin declares real dependencies (`yaml`, `@deepseek-ai/schemastery`,
        // `chokidar`) and expects them in the profile's node_modules. Our layout has no pnpm, so the
        // host installs them once per boot. `--ignore-scripts` because a plugin's postinstall is
        // arbitrary code from an untrusted package.
        installDependencies: process.env.OWNCHAT_PLUGIN_INSTALL !== "0",
        runProgram: (command, args, cwd) => {
          const result = spawnSync(command, [...args], {
            cwd: cwd,
            encoding: "utf8",
            // npm on Windows is a .cmd shim, which spawnSync cannot exec directly.
            shell: process.platform === "win32",
            timeout: 180000,
          });
          return {
            status: result.status,
            stderr: String(result.stderr || "") + (result.error ? String(result.error.message || result.error) : ""),
          };
        },
        log: (level, message) => {
          if (level === "error") console.error("[local] " + message);
          else if (!QUIET) console.log("[local] " + message);
        },
      });
      const pluginStatus = await pluginHost.boot();
      if (pluginStatus.plugins.length > 0) {
        console.log(`[local] plugins: ${pluginStatus.plugins.length} 个已挂载 · ${pluginStatus.routes} 条路由 · ${pluginStatus.commands.length} 条命令`);
        for (const p of pluginStatus.plugins) {
          if (p.status === "error" || p.status === "skipped" || p.missingInject.length > 0) {
            const why = p.error === null ? "" : "（" + p.error + "）";
            const gap = p.missingInject.length === 0 ? "" : " 缺 " + p.missingInject.join(", ");
            console.log(`[local]   · ${p.id}: ${p.status}${why}${gap}`);
          }
        }
      }
    } catch (e) {
      console.error("[local] 插件宿主启动失败（继续以无插件模式运行）：", (e && e.message) || e);
      pluginHost = null;
    }
  }

  /** Resolve a request to a plugin route, or null. Consulted BEFORE the Worker forward so a plugin
   *  prefix never falls through to the Worker's router (which would 404 it). */
  function matchPluginRoute(pathname) {
    if (pluginHost === null) return null;
    return pluginHost.webServer.match(pathname);
  }

  /** Run one matched plugin route. The invoker is imported lazily with the host so this file does
   *  not carry the plugin service's code when plugins are off. */
  let invokePluginRoute = async () => {};
  if (pluginHost !== null) {
    const webServerModule = await import("../services/plugin/host-web-server.ts");
    invokePluginRoute = (route, req, res) => webServerModule.invokeRoute(route, req, res, (routePath, e) => {
      console.error("[local] 插件路由 " + routePath + " 抛错：", (e && e.message) || e);
    });
  }

  const server = http.createServer(async (req, res) => {
    const started = Date.now();
    let status = 0;
    const origin = String(req.headers.origin || "");
    try {
      const host = req.headers.host || `${HOST}:${PORT}`;
      let url;
      try { url = new URL(req.url || "/", `http://${host}`); }
      catch { res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" }); res.end("Bad Request"); return; }

      // Preflight never reaches the worker: the worker has no OPTIONS route and would 404, which a
      // browser reads as a CORS failure for every JSON POST from the app origin.
      if (req.method === "OPTIONS" && origin && isCorsPath(url.pathname)) {
        const headers = { "Cache-Control": "no-cache" };
        addCors(headers, origin);
        res.writeHead(204, headers);
        res.end();
        status = 204;
        return;
      }

      // ── UI bundle control surface ──────────────────────────────────────────────────────────
      //
      // Local-loopback-only by construction (the server binds 127.0.0.1), but still CORS-reflected
      // because the bundled fallback page lives on the tauri scheme: it asks /__ui/status before
      // deciding whether to navigate to the downloaded UI. These routes are matched BEFORE static
      // assets and before the Worker so a UI file can never shadow them.
      //
      // Responses are always HTTP 200 with an `ok` field: the gate needs to read *why* an update
      // failed, and a 500 would make it treat a version refusal as a transport error.
      if (url.pathname === "/__ui/status" || url.pathname.startsWith("/__ui/")) {
        const sendJson = (payload, code = 200) => {
          const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
          addCors(headers, origin);
          res.writeHead(code, headers);
          res.end(JSON.stringify(payload));
          status = code;
        };
        if (req.method === "GET" && url.pathname === "/__ui/status") {
          sendJson(uiBundle.status());
          return;
        }
        if (req.method === "POST" && (url.pathname === "/__ui/update" || url.pathname === "/__ui/rollback")) {
          let force = url.searchParams.get("force") === "1" || url.searchParams.get("force") === "true";
          let body = null;
          try { body = await readRequestBody(req); } catch (e) {
            sendJson({ ok: false, error: "读取请求体失败" }, 413);
            return;
          }
          if (body && body.length) {
            try {
              const parsed = JSON.parse(body.toString("utf8"));
              if (parsed && typeof parsed === "object" && parsed.force === true) force = true;
            } catch (e) {
              /* an empty/invalid body is the common case; force stays from the query string */
            }
          }
          const result = url.pathname === "/__ui/update"
            ? await uiBundle.update({ force })
            : await uiBundle.rollback();
          sendJson({ ...uiBundle.status(), update: result });
          return;
        }
        sendJson({ ok: false, error: `未知的 UI 端点：${url.pathname}` }, 404);
        return;
      }

      // Sidecar-only capability report (not part of the worker surface): the first-run steps and the
      // host provider read it to tell "host is up, auth configured, node version" apart from "the
      // worker answered". No secret, no filesystem path.
      if (req.method === "GET" && url.pathname === "/api/host") {
        const body = JSON.stringify({
          ok: true,
          host: HOST_NAME,
          profile: "desktop",
          version: 1,
          node: process.version,
          port: PORT,
          auth: { configured: true, source: auth.source },
          chatMode: env.CHAT_MODE,
          storage: { engine: "node:sqlite", migrations: files.length },
        });
        const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
        addCors(headers, origin);
        res.writeHead(200, headers);
        res.end(body);
        status = 200;
        return;
      }

      // ── Plugin routes ──────────────────────────────────────────────────────────────────────
      //
      // Consulted AFTER the sidecar's own /api/host (a plugin must not be able to shadow the
      // capability probe) and BEFORE the Worker forward (a plugin prefix must never reach the
      // Worker's router, which would 404 it).
      //
      // The body is NOT pre-read here: a plugin handler is written against raw Node req/res and
      // reads its own body (dsh-pet's readBody does exactly that, including its own size cap). Pre-
      // reading it would leave the stream consumed and the handler would hang waiting for "end".
      //
      // `/api/plugins/catalog` is a SIDECAR route, not a plugin route: it answers "which installed
      // packages have a browser half", which is the one question the page needs to mount a DSH
      // client plugin with no configuration. It sits here rather than behind a plugin prefix because
      // the page must be able to ask before it knows any plugin ids.
      if (req.method === "GET" && url.pathname === "/api/plugins/catalog") {
        const catalog = pluginHost === null ? { v: 1, plugins: [] } : pluginHost.clientCatalog();
        const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
        addCors(headers, origin);
        res.writeHead(200, headers);
        res.end(JSON.stringify(catalog));
        status = 200;
        return;
      }

      // ── Plugin tools: the model-facing list, and execution ─────────────────────────────────
      //
      // Why these live in the sidecar rather than in the plugin packages: a DSH package registers
      // tools on the HOST (`ctx.tools.register`), because in real DSH the host owns the agent loop.
      // Here the agent loop is the page, so the sidecar is the only place that holds the registry —
      // the page asks for the list and calls back to execute. Two endpoints, both under /api/ so the
      // page's global fetch wrapper attaches its Bearer token automatically.
      //
      // The list is the RESTRICTED projection (`schemas()`), not `get()`: a tool a permission plugin
      // has hidden must not be advertised to the model at all. A hidden name that the model remembers
      // from an earlier turn is stopped by dispatch's own restriction layer, which is the second half
      // of the same rule.
      if (req.method === "GET" && url.pathname === "/api/plugins/tools") {
        const tools = pluginTools === null
          ? { v: 1, tools: [] }
          : { v: 1, tools: pluginTools.schemas() };
        const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
        addCors(headers, origin);
        res.writeHead(200, headers);
        res.end(JSON.stringify(tools));
        status = 200;
        return;
      }

      // `POST /api/plugins/tools/<name>` with `{ arguments: {...} }`. The response is always a
      // dispatch outcome (`ok` / `deny` / `ask` / `cancel`), never an HTTP error: a denied call is a
      // NORMAL answer the model has to read and react to, and turning it into 403 would make the
      // agent loop treat a policy decision as a transport failure and retry it.
      if (req.method === "POST" && url.pathname.startsWith("/api/plugins/tools/")) {
        const name = decodeURIComponent(url.pathname.slice("/api/plugins/tools/".length));
        let outcome;
        if (pluginTools === null) {
          outcome = { kind: "deny", reason: "插件宿主未启用（--no-plugins）" };
        } else if (name === "") {
          outcome = { kind: "deny", reason: "缺少工具名" };
        } else {
          let payload = null;
          try { payload = await readRequestBody(req); } catch (e) { payload = null; }
          let args = {};
          if (payload !== null && payload.length > 0) {
            try {
              const parsed = JSON.parse(payload.toString("utf8"));
              const given = parsed === null || typeof parsed !== "object" ? undefined : parsed["arguments"];
              if (given !== null && typeof given === "object" && !Array.isArray(given)) {
                args = Object.fromEntries(Object.entries(given));
              }
            } catch (e) {
              outcome = { kind: "deny", reason: "请求体不是合法 JSON" };
            }
          }
          if (outcome === undefined) {
            try {
              outcome = await pluginTools.dispatch(name, args, { sessionId: undefined, cwd: process.cwd() });
            } catch (e) {
              // A throwing tool body is reported to the model as a failed call, not as a 500: the
              // agent loop can only recover from an outcome it can read.
              outcome = { kind: "deny", reason: "工具执行抛错：" + ((e && e.message) || String(e)) };
            }
          }
        }
        const headers = { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" };
        addCors(headers, origin);
        res.writeHead(200, headers);
        res.end(JSON.stringify(outcome));
        status = 200;
        return;
      }

      // ── Plugin static files (`/plugins/<dir>/<rel>`) ───────────────────────────────────────
      //
      // The browser half of a DSH plugin is a SCRIPT the page appends: `<base>/<clientEntry>`, where
      // base is `/plugins/<dir>`. Nothing else in the host serves that path — the Worker's assets root
      // is `public/` — so without this branch every admitted client half 404s and the one-key mount
      // cannot work in a real install.
      //
      // The host resolves the path (containment, extension allowlist, realpath check are all in
      // `resolvePluginFile`); this branch only moves bytes. GET/HEAD only, because this route must not
      // become a way to write into a plugin directory.
      if ((req.method === "GET" || req.method === "HEAD") && url.pathname.startsWith("/plugins/")) {
        const resolved = pluginHost === null
          ? { kind: "reject", reason: "插件宿主未启用" }
          : pluginHost.resolveFile(url.pathname);
        if (resolved.kind !== "file") {
          // A 404 with the reason in a header, not in the body: the body of a script request is
          // parsed by the browser, and an error string there produces a confusing syntax error.
          const headers = { "Content-Type": "text/plain; charset=utf-8", "X-Plugin-File-Reject": resolved.reason };
          addCors(headers, origin);
          res.writeHead(404, headers);
          res.end("Not Found");
          status = 404;
          return;
        }
        let payload;
        try {
          payload = fs.readFileSync(resolved.path);
        } catch (e) {
          const headers = { "Content-Type": "text/plain; charset=utf-8" };
          addCors(headers, origin);
          res.writeHead(500, headers);
          res.end("Read Failed");
          status = 500;
          return;
        }
        const headers = {
          "Content-Type": resolved.contentType,
          "Content-Length": String(payload.length),
          // No caching beyond the session: a plugin is replaced by re-installing, and a stale client
          // half against a new server half is the one mismatch that produces silent UI breakage.
          "Cache-Control": "no-cache",
          // A client half is a script from an untrusted package. `nosniff` stops the browser from
          // reinterpreting a .txt/.json as executable, which is the classic upload-to-XSS trick.
          "X-Content-Type-Options": "nosniff",
        };
        addCors(headers, origin);
        res.writeHead(200, headers);
        if (req.method === "HEAD") res.end();
        else res.end(payload);
        status = 200;
        return;
      }

      const pluginRoute = matchPluginRoute(url.pathname);
      if (pluginRoute !== null) {
        status = 200;
        await invokePluginRoute(pluginRoute, req, res);
        return;
      }

      let body = null;
      if (req.method !== "GET" && req.method !== "HEAD") {
        try { body = await readRequestBody(req); }
        catch (e) {
          if (e.code === "E_TOO_LARGE") {
            res.writeHead(413, { "Content-Type": "text/plain; charset=utf-8" });
            res.end("Payload Too Large");
            status = 413;
            return;
          }
          throw e;
        }
      }

      const request = new Request(url, {
        method: req.method,
        headers: nodeHeadersToWeb(req),
        body: body && body.length ? body : undefined,
        redirect: "manual",
      });
      const response = await worker.fetch(request, env, ctx);
      status = response.status;
      writeWebResponse(res, response, origin);
    } catch (e) {
      status = 500;
      console.error("[local] unhandled:", (e && e.stack) || e);
      if (!res.headersSent) {
        const headers = { "Content-Type": "text/plain; charset=utf-8" };
        addCors(headers, origin);
        res.writeHead(500, headers);
      }
      if (!res.writableEnded) res.end("Internal Server Error");
    } finally {
      if (!QUIET) console.log(`[local] ${req.method} ${req.url} -> ${status} (${Date.now() - started}ms)`);
    }
  });

  server.on("clientError", (err, socket) => {
    if (socket.writable) socket.end("HTTP/1.1 400 Bad Request\r\n\r\n");
  });

  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(PORT, HOST, resolve);
  });

  console.log(`[local] listening on http://${HOST}:${PORT}`);
  console.log(`[local] app root: ${APP_ROOT}`);
  console.log(`[local] data dir: ${DATA_DIR}`);
  console.log(`[local] database: ${DB_FILE}`);
  console.log(`[local] secrets: ${loaded.files.length} .dev.vars file(s), process env on top`);
  console.log(`[local] access gate: configured (source=${auth.source}); chat mode: ${env.CHAT_MODE}`);
  if (auth.source === "generated") {
    console.log(`[local] first run: an admin password was generated and written to ${auth.file}`);
    console.log(`[local]            enter it in the app's first-run step (it is never printed here)`);
  }

  // Background UI update. Only in the packaged host (host-info.json exists): a developer running
  // `node server/local.mjs` must not have .local-data silently populated from the public site.
  // The check is throttled to once per process start and its failure is non-fatal — the current
  // version stays served, and the next launch retries.
  if (uiConfig && hostInfo.version && fs.existsSync(path.join(APP_ROOT, "host-info.json")) && process.env.OWNCHAT_UI_AUTOUPDATE !== "0") {
    const timer = setTimeout(() => {
      uiBundle.update({ reason: "boot" }).catch((e) => console.warn(`[local] UI 后台更新失败：${(e && e.message) || e}`));
    }, 4000);
    timer.unref?.();
  }

  let closing = false;
  const shutdown = async (signal, code = 0) => {
    if (closing) return;
    closing = true;
    console.log(`[local] ${signal}: shutting down`);
    // Cap the drain: a keep-alive socket from the shell must not keep the process alive.
    const hard = setTimeout(() => {
      try { db.close(); } catch (e) {}
      process.exit(code);
    }, 3000);
    hard.unref?.();
    // Unmount plugins first: their effects own timers and open handles, and closing the HTTP server
    // while a plugin interval is still running would let it fire into a half-dead host.
    try { pluginHost?.dispose(); } catch (e) { console.error("[local] 插件宿主关闭失败：", (e && e.message) || e); }
    try { server.close(); } catch (e) {}
    try { server.closeIdleConnections?.(); } catch (e) {}
    await Promise.allSettled([...pending]);
    try { server.closeAllConnections?.(); } catch (e) {}
    try { db.close(); } catch (e) {}
    clearTimeout(hard);
    process.exit(code);
  };
  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
  process.on("uncaughtException", (e) => {
    console.error("[local] uncaught exception:", (e && e.stack) || e);
    shutdown("uncaughtException", 1);
  });
  process.on("unhandledRejection", (e) => {
    // Logged, not fatal: a rejected background promise must not take the host down mid-turn.
    console.error("[local] unhandled rejection:", (e && (e.stack || e.message)) || e);
  });
}

// Import-safe: the module exports its shims for test/sidecar-db.test.mjs, so only the CLI invocation
// starts a server. `process.argv[1]` is undefined under `node -e`, hence the guard.
const invokedDirectly = (() => {
  try {
    return Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;
  } catch (e) {
    return false;
  }
})();

if (invokedDirectly) {
  main().catch((e) => {
    console.error("[local] fatal:", (e && e.stack) || e);
    process.exit(1);
  });
}
