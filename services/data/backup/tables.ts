/**
 * The owned tables and their SQL spellings.
 *
 * Insert order matters: `session_events` first (the truth), parents before children (`kb_docs`
 * before `kb_chunks`), and the two projections last (legacy rows only). The reserved-word table is
 * constants only — `sqlIdent` never sees user text.
 * @module services/data/backup/tables
 */

export const DEFAULT_LIMITS: { maxTableRows: number; maxTableBytes: number } = {
  maxTableRows: 500000,
  maxTableBytes: 200 * 1024 * 1024,
};

/**
 * One statement may carry at most 256 bindings on the Worker route, but Cloudflare D1 itself caps
 * a query at 100 bound parameters — the strictest runtime wins, or a backup that works on the Node
 * sidecar fails on the deployed Worker.
 */
export const MAX_PARAMS = 100;
/** One `/api/data/tx` carries at most 200 statements; 120 leaves headroom for the clear batch. */
export const MAX_STATEMENTS_PER_TX = 120;
/** Keep one INSERT statement's payload small (a 2 MB attachment becomes ~2.7 MB of base64). */
export const MAX_STATEMENT_BYTES = 4 * 1024 * 1024;
/** Keep one transaction's request body well under the Workers/D1 request ceiling. */
export const MAX_TX_BYTES = 8 * 1024 * 1024;
/** Rows read per SELECT page. */
export const PAGE_ROWS = 2000;
/** ZIP entries: manifest + the tables below. */
export const MAX_ENTRIES = 64;

export interface BackupTableSpec {
  name: string;
  /** Plain column names; `sqlIdent` quotes the reserved ones for both SELECT and INSERT. */
  columns: readonly string[];
  /** Deterministic page order (raw SQL expressions, constants only). */
  order: readonly string[];
  /** Only dumped when explicitly requested (native_kv) and preserved otherwise. */
  optional?: boolean;
  /** Projection of the event log: exported, but not trusted on import. */
  projection?: boolean;
  /** Columns allowed to carry the `{__b64}` wire shape. */
  blobs?: readonly string[];
}

/**
 * The owned tables. Insert order matters: `session_events` first (the truth), parents before
 * children (`kb_docs` before `kb_chunks`), and the two projections last (legacy rows only).
 */
export const TABLES: readonly BackupTableSpec[] = [
  {
    name: "session_events",
    columns: ["id", "conv_id", "seq", "type", "payload", "ts"],
    order: ["conv_id ASC", "seq ASC"],
  },
  {
    name: "chars",
    columns: ["id", "name", "data"],
    order: ["id ASC"],
  },
  {
    name: "epi",
    columns: ["id", "cid", "what", "kind", "fact_type", "fact_kind", "entities", "terms", "ts", "when", "where", "who", "why", "scene", "vec"],
    order: ["cid ASC", "ts ASC", "id ASC"],
  },
  {
    name: "kb_docs",
    columns: ["id", "cid", "title", "size", "chars", "ts"],
    order: ["cid ASC", "id ASC"],
  },
  {
    name: "kb_chunks",
    columns: ["id", "doc_id", "cid", "chunk", "offset", "ord"],
    order: ["doc_id ASC", "ord ASC", "id ASC"],
  },
  {
    name: "entities",
    columns: ["cid", "name", "kind", "ref_id"],
    order: ["cid ASC", "name ASC", "kind ASC", "ref_id ASC"],
  },
  {
    name: "char_kv",
    columns: ["cid", "key", "value", "ts"],
    order: ["cid ASC", "key ASC"],
  },
  {
    name: "workspace",
    columns: ["path", "cid", "content", "lines", "ts"],
    order: ["path ASC"],
  },
  {
    name: "workspace_versions",
    columns: ["id", "scope_key", "conv_id", "path", "seq", "ts", "kind", "hash", "bytes", "lines", "prev_hash", "from_version"],
    order: ["scope_key ASC", "seq ASC", "id ASC"],
  },
  {
    name: "workspace_blobs",
    columns: ["id", "conv_id", "hash", "content", "bytes"],
    order: ["conv_id ASC", "hash ASC", "id ASC"],
  },
  {
    name: "attachments",
    columns: ["id", "name", "mime", "size", "body", "text", "ts"],
    order: ["id ASC"],
    blobs: ["body"],
  },
  {
    name: "gallery",
    columns: ["url", "source", "ts"],
    order: ["url ASC"],
  },
  {
    name: "native_kv",
    columns: ["namespace", "key", "value", "updated_at"],
    order: ["namespace ASC", "key ASC"],
    optional: true,
  },
  {
    name: "messages",
    columns: ["id", "conv_id", "seq", "role", "content", "tool_calls", "tool_call_id", "reasoning_content", "sc", "speaker_name", "ts"],
    order: ["conv_id ASC", "seq ASC"],
    projection: true,
  },
  {
    name: "summaries",
    columns: ["conv_id", "text", "ts"],
    order: ["conv_id ASC"],
    projection: true,
  },
];

/** Reserved words this schema actually uses as column names. */
const RESERVED_IDENTS: Record<string, 1> = {
  key: 1, when: 1, where: 1, offset: 1, order: 1, group: 1, values: 1, index: 1,
};

/** `key` → `"key"`; everything else passes through. Constants only — never user text. */
export function sqlIdent(name: string): string {
  return Object.prototype.hasOwnProperty.call(RESERVED_IDENTS, name) ? '"' + name + '"' : name;
}

export function selectList(spec: BackupTableSpec): string {
  return spec.columns.map(sqlIdent).join(", ");
}

export function insertHead(spec: BackupTableSpec): string {
  return "INSERT INTO " + spec.name + " (" + spec.columns.map(sqlIdent).join(", ") + ") VALUES ";
}

export function specOf(name: string): BackupTableSpec | null {
  for (let i = 0; i < TABLES.length; i++) if (TABLES[i].name === name) return TABLES[i];
  return null;
}
