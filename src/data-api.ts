/**
 * src/data-api.ts — the three data-plane endpoints shared by the Cloudflare Worker and the Node
 * sidecar: exec / tx / search.
 *
 * Why one module: both runtimes hand in a D1-shaped database object (`prepare().bind().all()`,
 * `batch()`), and the Worker already routes `server/local.mjs` through `worker.fetch`, so the
 * routes only need to exist once. The Node shim (`server/local.mjs`) supplies the same shape over
 * `node:sqlite`.
 *
 * Contract (frozen for the T2 adapters):
 *   POST /api/data/exec   {sql, params?}                → {rows:[...]}
 *   POST /api/data/tx     {statements:[{sql,params?}]}  → {ok:true, changes:n}
 *   GET  /api/data/search ?surface=messages|memory|kb &conv= | cid= &q= &limit=
 *                                                        → {rows:[...]}
 *
 * Transactions: D1 has no interactive transactions, only `batch()`. `tx` therefore collects the
 * statements and commits them once, atomically. Reads inside a transaction are deliberately not
 * supported — scope any read before the call. This is the portable shape for all three runtimes.
 *
 * Card rows: `tx` re-normalizes the `spec` field of every plain `INSERT INTO chars (…, data, …)
 * VALUES (?, …)` row through `normalizeCardSpec` before binding. Studio and the backup importer
 * write cards through this route, so the whitelist has to live here; `saveCard` still normalizes
 * on its own path. Every other statement (and an unparseable `data` value) passes through
 * untouched. UPDATE is deliberately not rewritten: locating its `data` parameter means parsing a
 * SET expression, and a wrong guess would corrupt a card rather than enforce a whitelist.
 *
 * Search: FTS5 with `tokenize='trigram'`. The trigram tokenizer cannot match strings shorter than
 * three characters (SQLite's documented behaviour), so a query with fewer than three Unicode code
 * points falls back to a scope-filtered `LIKE '%q%'` with `ESCAPE '\'`. That is the SQLite-native
 * pattern for substring search, not a hand-rolled index. MATCH queries are always wrapped as a
 * quoted phrase so user text can never become FTS5 syntax.
 *
 * Binary values use one wire shape: `{__b64:"<base64>"}` in params and in result rows. The Worker
 * decodes to Uint8Array before binding (D1 accepts it); the Node shim passes Uint8Array straight
 * to `node:sqlite`. T3-C's attachments table depends on this.
 *
 * Errors return `{error}` with a 4xx/5xx status; SQL text is echoed (self-hosted single-tenant),
 * stack traces are not.
 * @module src/data-api
 */

import { normalizeCardSpec } from "../core/card-spec.ts";

const MAX_SQL_CHARS = 100000;
const MAX_TX_STATEMENTS = 200;
const MAX_SEARCH_LIMIT = 50;
const DEFAULT_SEARCH_LIMIT = 8;
const MAX_QUERY_CHARS = 200;
const MAX_SCOPE_CHARS = 120;
const B64_KEY = "__b64";

/** 一种检索面（messages / memory / kb）的 SQL 与作用域参数。 */
interface SearchSurface {
  scopeParam: string;
  fts: string;
  like: string;
  /** LIKE 回退里同一个 pattern 要绑几次（memory 的 what+terms 是 2）。 */
  likeRepeats?: number;
}

/** 三条数据面端点共用的返回形状：路由层只透传 status 与 json。 */
export interface DataApiResult {
  status: number;
  json: Record<string, unknown>;
}

const SEARCH_SURFACES: Record<string, SearchSurface> = {
  messages: {
    scopeParam: "conv",
    fts: "SELECT m.* FROM messages_fts JOIN messages m ON m.rowid = messages_fts.rowid WHERE messages_fts MATCH ? AND m.conv_id = ? ORDER BY bm25(messages_fts) LIMIT ?",
    like: "SELECT m.* FROM messages m WHERE m.conv_id = ? AND m.content LIKE ? ESCAPE '\\' ORDER BY m.seq DESC LIMIT ?",
  },
  memory: {
    scopeParam: "cid",
    fts: "SELECT e.* FROM memory_fts JOIN epi e ON e.rowid = memory_fts.rowid WHERE memory_fts MATCH ? AND e.cid = ? ORDER BY bm25(memory_fts) LIMIT ?",
    // 2026-11-28（0004）：`terms` 也进 LIKE 回退 —— 旧 BM25 是 what+terms 一起算分，只有 what 的
    // 2 字回退会把「关键词只写在 terms 里」的事实漏掉。占位符因此是两份 pattern。
    like: "SELECT e.* FROM epi e WHERE e.cid = ? AND (e.what LIKE ? ESCAPE '\\' OR e.terms LIKE ? ESCAPE '\\') ORDER BY e.ts DESC LIMIT ?",
    likeRepeats: 2,
  },
  kb: {
    scopeParam: "cid",
    fts: "SELECT c.id, c.doc_id, c.cid, c.chunk, c.offset, c.ord, d.title FROM kb_fts JOIN kb_chunks c ON c.rowid = kb_fts.rowid JOIN kb_docs d ON d.id = c.doc_id WHERE kb_fts MATCH ? AND c.cid = ? ORDER BY bm25(kb_fts) LIMIT ?",
    like: "SELECT c.id, c.doc_id, c.cid, c.chunk, c.offset, c.ord, d.title FROM kb_chunks c JOIN kb_docs d ON d.id = c.doc_id WHERE c.cid = ? AND c.chunk LIKE ? ESCAPE '\\' ORDER BY c.ord DESC LIMIT ?",
  },
};

/** A 4xx/5xx answer as a plain object; the caller turns it into a Response. */
function fail(status: number, error: unknown): DataApiResult {
  return { status, json: { error: String(error || "bad request") } };
}

function ok(status: number, json: Record<string, unknown>): DataApiResult {
  return { status, json };
}

function isPlainObject(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

/** Head of the one statement shape a card row is written with (`studio` and the backup importer). */
const CHARS_INSERT_HEAD = /^\s*INSERT\s+INTO\s+(?:"chars"|`chars`|\[chars\]|chars)\s*\(([^()]*)\)\s*VALUES\s*/i;

/** First index at or past `from` that is not whitespace. */
function skipSqlSpace(sql: string, from: number): number {
  let i = from;
  while (i < sql.length && /\s/.test(sql[i])) i++;
  return i;
}

/** Lowercased, unquoted column identifier; `"data"`, `` `data` `` and `[data]` are accepted too. */
function columnNameOf(raw: string): string {
  let name = raw.trim();
  if (name.length >= 2) {
    const first = name.charAt(0);
    const last = name.charAt(name.length - 1);
    if ((first === '"' && last === '"') || (first === "`" && last === "`") || (first === "[" && last === "]")) {
      name = name.slice(1, -1).trim();
    }
  }
  return name.toLowerCase();
}

/**
 * Parameter indexes of the `data` column in a plain `INSERT INTO chars (…) VALUES (?, …)` statement,
 * one per row. Returns an empty list for every shape this parser cannot map with certainty — an
 * UPDATE, a column list without `data`, an expression inside the VALUES list, a placeholder after
 * the VALUES list (an upsert SET), or a parameter-count mismatch — so the statement is left
 * byte-identical instead of being guessed at.
 */
function charsInsertDataIndexes(sql: string, params: unknown[]): number[] {
  const head = CHARS_INSERT_HEAD.exec(sql);
  if (head === null) return [];
  const names = head[1].split(",");
  let dataAt = -1;
  for (let i = 0; i < names.length; i++) {
    if (columnNameOf(names[i]) === "data") dataAt = i;
  }
  if (dataAt < 0) return [];
  let i = head[0].length;
  let rows = 0;
  for (;;) {
    i = skipSqlSpace(sql, i);
    if (sql.charAt(i) !== "(") break;
    i++;
    let seen = 0;
    for (;;) {
      i = skipSqlSpace(sql, i);
      if (sql.charAt(i) !== "?") return [];
      i++;
      seen++;
      i = skipSqlSpace(sql, i);
      const sep = sql.charAt(i);
      i++;
      if (sep === ",") continue;
      if (sep === ")") break;
      return [];
    }
    if (seen !== names.length) return [];
    rows++;
    i = skipSqlSpace(sql, i);
    if (sql.charAt(i) !== ",") break;
    i++;
  }
  if (rows === 0) return [];
  // Any placeholder after the VALUES list would shift every later index.
  if (sql.indexOf("?", i) >= 0) return [];
  if (params.length !== rows * names.length) return [];
  const out: number[] = [];
  for (let r = 0; r < rows; r++) out.push(r * names.length + dataAt);
  return out;
}

/**
 * Normalize the `spec` field of every card row in a `chars` INSERT. A `data` value that is not a
 * JSON object is kept byte-identical on purpose: this is a constraint on card rows, not a parser
 * for arbitrary payloads, and a corrupt row must not turn a write into a 500.
 */
function normalizeCharsInsertParams(sql: string, params: unknown[]): unknown[] {
  const indexes = charsInsertDataIndexes(sql, params);
  if (indexes.length === 0) return params;
  let next: unknown[] | null = null;
  for (let k = 0; k < indexes.length; k++) {
    const at = indexes[k];
    const value = params[at];
    if (typeof value !== "string" || value === "") continue;
    let parsed: unknown;
    try {
      parsed = JSON.parse(value);
    } catch {
      // Not JSON: keep the row exactly as written; the database still decides whether `data` is legal.
      continue;
    }
    if (!isPlainObject(parsed)) continue;
    parsed["spec"] = normalizeCardSpec(parsed["spec"]);
    if (next === null) next = params.slice();
    next[at] = JSON.stringify(parsed);
  }
  return next === null ? params : next;
}

function bytesToBase64(bytes: Uint8Array): string {
  let out = "";
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    // Array.from：Uint8Array 不能直接喂给 Function.apply 的 number[] 形参（原写法在 TS 下不成立，
    // 结果逐字节一致）。
    out += String.fromCharCode.apply(null, Array.from(bytes.subarray(i, i + CHUNK)));
  }
  return btoa(out);
}

function base64ToBytes(text: unknown): Uint8Array {
  const bin = atob(String(text));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

/** Decode a wire value into what the driver binds: `{__b64}` → Uint8Array. Unknown shapes pass through. */
export function decodeWireValue(value: unknown): unknown {
  if (value instanceof Uint8Array || value instanceof ArrayBuffer) return value;
  if (isPlainObject(value) && typeof value[B64_KEY] === "string") return base64ToBytes(value[B64_KEY]);
  if (Array.isArray(value)) return value.map(decodeWireValue);
  return value;
}

/** Encode one driver value for the wire: bytes → `{__b64}`. Everything else passes through. */
export function encodeWireValue(value: unknown): unknown {
  if (value instanceof Uint8Array) return { [B64_KEY]: bytesToBase64(value) };
  if (value instanceof ArrayBuffer) return { [B64_KEY]: bytesToBase64(new Uint8Array(value)) };
  return value;
}

/** Encode a whole row without trusting its shape (D1 may hand over null-prototype objects). */
export function encodeRow(row: unknown): Record<string, unknown> {
  if (!isPlainObject(row)) return {};
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(row)) out[key] = encodeWireValue(row[key]);
  return out;
}

function validScope(value: unknown): string {
  if (typeof value !== "string") return "";
  const v = value.trim();
  if (!v || v.length > MAX_SCOPE_CHARS) return "";
  return v;
}

function clampLimit(value: unknown): number {
  if (value === null || value === undefined || String(value).trim() === "") return DEFAULT_SEARCH_LIMIT;
  const n = Number(value);
  if (!Number.isFinite(n)) return DEFAULT_SEARCH_LIMIT;
  return Math.max(1, Math.min(MAX_SEARCH_LIMIT, Math.floor(n)));
}

/** Escape LIKE wildcards so a literal `%` or `_` stays literal. Paired with `ESCAPE '\'`. */
export function likePattern(q: unknown): string {
  return "%" + String(q).replace(/[\\%_]/g, (c) => "\\" + c) + "%";
}

/** FTS5 phrase quoting: the whole query is one quoted token, internal quotes doubled. */
export function ftsPhrase(q: unknown): string {
  return '"' + String(q).replace(/"/g, '""') + '"';
}

/** Number of Unicode code points; FTS5 trigram needs at least three. */
export function codePointLength(q: unknown): number {
  return Array.from(String(q)).length;
}

async function allRows(stmt: D1PreparedStatement): Promise<Array<Record<string, unknown>>> {
  const r = await stmt.all();
  return Array.isArray(r && r.results) ? r.results : [];
}

/** POST /api/data/exec — one statement, rows out. */
export async function dataExec(db: D1Database, body: unknown): Promise<DataApiResult> {
  if (!db || typeof db.prepare !== "function") return fail(503, "database is not bound");
  if (!isPlainObject(body)) return fail(400, "body must be an object");
  const sql = typeof body.sql === "string" ? body.sql : "";
  if (!sql.trim()) return fail(400, "sql is required");
  if (sql.length > MAX_SQL_CHARS) return fail(413, "sql too large");
  const params = body.params === undefined ? [] : body.params;
  if (!Array.isArray(params)) return fail(400, "params must be an array");
  if (params.length > 256) return fail(400, "too many params");
  try {
    let stmt = db.prepare(sql);
    if (params.length) stmt = stmt.bind(...params.map(decodeWireValue));
    const rows = await allRows(stmt);
    return ok(200, { rows: rows.map(encodeRow) });
  } catch (e) {
    return fail(400, (e && e.message) || "exec failed");
  }
}

/** POST /api/data/tx — collect-then-commit; the portable transaction shape. */
export async function dataTx(db: D1Database, body: unknown): Promise<DataApiResult> {
  if (!db || typeof db.prepare !== "function") return fail(503, "database is not bound");
  if (!isPlainObject(body)) return fail(400, "body must be an object");
  const statements = body.statements;
  if (!Array.isArray(statements) || !statements.length) return fail(400, "statements is required");
  if (statements.length > MAX_TX_STATEMENTS) return fail(400, "too many statements");
  const prepared: D1PreparedStatement[] = [];
  for (const item of statements) {
    if (!isPlainObject(item)) return fail(400, "statement must be an object");
    const sql = typeof item.sql === "string" ? item.sql : "";
    if (!sql.trim()) return fail(400, "statement.sql is required");
    if (sql.length > MAX_SQL_CHARS) return fail(413, "statement.sql too large");
    const params = item.params === undefined ? [] : item.params;
    if (!Array.isArray(params)) return fail(400, "statement.params must be an array");
    if (params.length > 256) return fail(400, "too many params");
    // Card rows are normalized before binding; every other statement comes back as the same array.
    const bound = normalizeCharsInsertParams(sql, params);
    try {
      prepared.push(bound.length ? db.prepare(sql).bind(...bound.map(decodeWireValue)) : db.prepare(sql));
    } catch (e) {
      return fail(400, (e && e.message) || "statement failed to prepare");
    }
  }
  try {
    let changes = 0;
    if (typeof db.batch === "function") {
      const results = await db.batch(prepared);
      for (const r of results || []) {
        const c = r && r.meta && Number(r.meta.changes);
        if (Number.isFinite(c)) changes += c;
      }
    } else {
      for (const stmt of prepared) {
        const r = await stmt.run();
        const c = r && r.meta && Number(r.meta.changes);
        if (Number.isFinite(c)) changes += c;
      }
    }
    return ok(200, { ok: true, changes });
  } catch (e) {
    return fail(400, (e && e.message) || "transaction failed");
  }
}

/** GET /api/data/search — FTS5 phrase, or scope-filtered LIKE for <3 code points. */
export async function dataSearch(db: D1Database, params: URLSearchParams | string | null | undefined): Promise<DataApiResult> {
  if (!db || typeof db.prepare !== "function") return fail(503, "database is not bound");
  const p = params instanceof URLSearchParams ? params : new URLSearchParams(params || "");
  const surface = String(p.get("surface") || "").trim();
  const spec = SEARCH_SURFACES[surface];
  if (!spec) return fail(400, "surface must be messages|memory|kb");
  const q = String(p.get("q") || "").trim();
  if (!q) return fail(400, "q is required");
  if (q.length > MAX_QUERY_CHARS) return fail(413, "q too long");
  const scope = validScope(p.get(spec.scopeParam));
  if (!scope) return fail(400, spec.scopeParam + " is required");
  const limit = clampLimit(p.get("limit"));
  const useFts = codePointLength(q) >= 3;
  const sql = useFts ? spec.fts : spec.like;
  const pattern = likePattern(q);
  const likeBindings = spec.likeRepeats === 2 ? [scope, pattern, pattern, limit] : [scope, pattern, limit];
  const bindings = useFts ? [ftsPhrase(q), scope, limit] : likeBindings;
  try {
    const rows = await allRows(db.prepare(sql).bind(...bindings));
    return ok(200, { rows: rows.map(encodeRow), surface, mode: useFts ? "fts" : "like", limit });
  } catch (e) {
    return fail(400, (e && e.message) || "search failed");
  }
}
