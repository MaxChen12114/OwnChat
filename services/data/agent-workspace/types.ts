/**
 * The agent workspace's type surface: the file/version rows, the four ports the tools are built
 * from, and the tool descriptor the model sees.
 *
 * Why the types are their own module: the file operations, the history bookkeeping and the tool
 * registry each implement one side of these contracts, and all three have to agree on what a row is
 * without importing each other. The host re-publishes the ones callers read.
 * @module services/data/agent-workspace/types
 */

/** One stored row, exactly as the store hands it back. */
export type RawRow = Record<string, unknown>;

/** One stored file, exactly as the store hands it back. Legacy rows may miss fields. */
export interface WorkspaceFile {
  path: string;
  bytes: number;
  lines?: number;
  ts: number;
  content: string;
}

/** One immutable version, as `history` returns it (no content). */
export interface WorkspaceVersion {
  version: number;
  ts: number;
  bytes: number;
  lines: number;
  kind: string;
}

/** The stored version row. `hash` is null for a delete; `fromVersion` marks a restore. */
export interface VersionRow {
  id: string;
  scopeKey: string;
  convId: string;
  path: string;
  seq: number;
  ts: number;
  kind: string;
  hash: string | null;
  bytes: number;
  lines: number;
  prevHash: string | null;
  fromVersion?: number;
}

/** File-store port: one flat namespace of rows keyed by `id`. */
export interface FileStore {
  all(): Promise<RawRow[]>;
  get(id: string): Promise<RawRow | null>;
  put(row: RawRow): Promise<void>;
  remove(id: string): Promise<void>;
  /** Delete every row the predicate accepts; resolves with how many were removed. */
  removeWhere(match: (row: RawRow) => boolean): Promise<number>;
  clear(): Promise<void>;
}

/** Line slicing and text search, owned by the text-search module. */
export interface TextSearchPort {
  LIMITS: {
    READ_MAX_BYTES: number;
    SEARCH_HARD_MAX: number;
    SEARCH_DEF_MAX: number;
    SEARCH_CTX_DEF: number;
    SEARCH_OUT_BUDGET: number;
  };
  sliceLines(content: string, offset?: unknown, limit?: unknown): SliceResult;
  searchText(content: string, opts: SearchOpts): SearchResult;
  globToRe(glob: string): RegExp | null;
  fitBlocks(blocks: SearchBlock[], budget: number): FitResult;
}

export interface SliceResult {
  total: number;
  from: number;
  to: number;
  text: string;
  more: boolean;
  clippedLines?: number;
  droppedByBytes?: number;
}

export interface SearchOpts {
  pattern: string;
  regex: boolean;
  ignore_case: boolean;
  context: unknown;
  max_results: number;
}

export interface SearchResult {
  matches: unknown[];
  total: number;
  totalLines: number;
  truncated?: boolean;
  degraded?: string;
}

export interface SearchBlock {
  path: string;
  totalLines: number;
  matchCount: number;
  matches: unknown[];
  truncated?: boolean;
}

export interface FitResult {
  blocks: SearchBlock[];
  truncated: boolean;
}

/** Disk export, already resolved to a platform by the wiring layer (Tauri dialog or download). */
export type ExportOutcome =
  | { ok: true; mode: string; path?: string; filename?: string; bytes: number }
  | { ok: false; error: string };

/** A tool descriptor as the model sees it. `parameters` is JSON Schema, kept opaque here. */
export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  destructive?: boolean;
  run: (args: unknown) => unknown;
}

export interface ToolRegistryPort {
  define(def: ToolDef): void;
}

export interface WorkspacePorts {
  store: FileStore;
  /** Immutable version rows, keyed `${scopeKey}#${seq}`; absent disables history. */
  versions?: FileStore;
  /** Content-addressed text blobs, keyed `${convId}::${hash}`; absent disables history. */
  blobs?: FileStore;
  /** Content hash for dedupe; absent or rejecting disables history, never blocks a file write. */
  digest?: (text: string) => Promise<string>;
  /** Active conversation id; `__none__` when nothing is open. */
  convId(): string;
  /** Current timestamp for the `ts` stamp. */
  now(): number;
  /** Text slicing and search; read on every call because the module may load after this one. */
  text(): TextSearchPort | null;
  /** Write to the real disk and report what actually happened. */
  exportFile(filename: string, content: string): Promise<ExportOutcome>;
  /** A tool failed to register; the duplicate name and the error go to the console. */
  onToolError(name: string, error: unknown): void;
}
