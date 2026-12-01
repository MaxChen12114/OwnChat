/**
 * The SQLite stores: the primary path once the 0003 tables answer. Rows keep the FileStore shapes,
 * so the data layer above cannot tell which backend it is talking to.
 *
 * Three rules carry the history:
 *  - **One writer at a time.** The node sidecar and the Tauri shell share one SQLite connection, and
 *    two overlapping BEGIN/COMMIT batches abort each other ("cannot start a transaction within a
 *    transaction"). This domain never needs concurrent writes (they would race on the same version
 *    seq anyway), so a local queue is the whole fix; reads stay parallel.
 *  - **Batches stay under the route's caps.** The /api/data/tx route caps a batch at 200 statements
 *    and 4 MB of JSON; the chunker stays well below both so a chunk of long file texts cannot turn a
 *    migration into a 413. A single text larger than the cap still goes alone: splitting a row is
 *    not possible without a second schema.
 *  - **The composite key lives in `path`.** `workspace.path` is the table's primary key, so the
 *    conversation has to live inside it (`<cid>::<path>`); `cid` repeats it for scoped reads, and
 *    the real path is recovered by stripping the prefix this code wrote.
 * @module services/data/agent-workspace/sql
 */
import type { FileStore, RawRow } from "../agent-workspace";
import type { WorkspaceDbPort } from "./deps";
import type { WorkspaceState } from "./state";

/** The four tables the 0002/0003 migrations create; all are probed together. */
export const SQL_TABLES = ["workspace", "workspace_versions", "workspace_blobs", "storage_marks"];
/** Statements per transaction; the route caps at 200. */
const WRITE_CHUNK = 100;
/** Roughly the param text per transaction; the route caps at 4 MB. */
const WRITE_BYTES = 1024 * 1024;

/** A plain object row; a hostile port may answer null or a bare string instead. */
function isRecord(value: unknown): value is RawRow {
  return !!value && typeof value === "object" && !Array.isArray(value);
}

/** Rows of one exec result, defensively. */
function wsRows(result: unknown): unknown[] {
  if (!result || typeof result !== "object") return [];
  if (!("rows" in result)) return [];
  const rows = result.rows;
  return Array.isArray(rows) ? rows : [];
}

/** A column as text, with null/undefined as the empty string (the rows are loose JSON). */
export function wsText(value: unknown): string {
  return value == null ? "" : String(value);
}

/** A column as a finite number, else 0. */
export function wsNum(value: unknown): number {
  const n = Number(value);
  return isFinite(n) ? n : 0;
}

/** True only when all four tables exist; a half-applied schema must fall back, not fail mid-write. */
export function hasTables(p: WorkspaceDbPort): Promise<boolean> {
  return p.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?,?,?,?)", SQL_TABLES).then(function (res) {
    const found: Record<string, boolean> = {};
    wsRows(res).forEach(function (row) {
      found[wsText(isRecord(row) ? row["name"] : "")] = true;
    });
    for (let i = 0; i < SQL_TABLES.length; i++) if (!found[SQL_TABLES[i]]) return false;
    return true;
  });
}

/** One writer at a time; a failed job must not stop the next one. */
export function serialWrite(state: WorkspaceState, job: () => Promise<unknown>): Promise<unknown> {
  const run = state.writeChain.then(job);
  state.writeChain = run.then(
    function () {},
    function () {},
  );
  return run;
}

/** At most WRITE_CHUNK statements and roughly WRITE_BYTES of param text per request. */
function chunkOf(statements: RawRow[], at: number): RawRow[] {
  const batch: RawRow[] = [];
  let bytes = 0;
  for (let i = at; i < statements.length && batch.length < WRITE_CHUNK; i++) {
    const raw = statements[i]["params"];
    const params: unknown[] = Array.isArray(raw) ? raw : [];
    let size = 0;
    for (let j = 0; j < params.length; j++) {
      const value = params[j];
      size += typeof value === "string" ? value.length + 16 : 16;
    }
    if (batch.length && bytes + size > WRITE_BYTES) break;
    batch.push(statements[i]);
    bytes += size;
  }
  return batch;
}

/** Walk the statements in serialized, capped transactions. */
export function writeChunks(state: WorkspaceState, p: WorkspaceDbPort, statements: RawRow[]): Promise<void> {
  let at = 0;
  function step(): Promise<void> {
    if (at >= statements.length) return Promise.resolve();
    const batch = chunkOf(statements, at);
    at += batch.length;
    return serialWrite(state, function () {
      return p.transaction(function (t) {
        for (let i = 0; i < batch.length; i++) {
          const raw = batch[i]["params"];
          const params: unknown[] = Array.isArray(raw) ? raw : [];
          t.exec(wsText(batch[i]["sql"]), params);
        }
      });
    }).then(step);
  }
  return step();
}

/** Delete every row the predicate accepts; resolves with how many were removed. */
function removeMatching(
  state: WorkspaceState,
  p: WorkspaceDbPort,
  table: string,
  keyColumn: string,
  selectSql: string,
  mapRow: (row: unknown) => RawRow,
  match: (row: RawRow) => boolean,
): Promise<number> {
  return p.exec(selectSql).then(function (res) {
    const rows = wsRows(res).map(mapRow);
    const hits: RawRow[] = [];
    for (let i = 0; i < rows.length; i++) if (match(rows[i])) hits.push(rows[i]);
    if (!hits.length) return 0;
    const statements: RawRow[] = [];
    for (let j = 0; j < hits.length; j++) {
      statements.push({ sql: "DELETE FROM " + table + " WHERE " + keyColumn + " = ?", params: [hits[j]["id"]] });
    }
    return writeChunks(state, p, statements).then(function () {
      return hits.length;
    });
  });
}

const FILES_SELECT = "SELECT path, cid, content, lines, ts FROM workspace";

/** One `workspace` row → the FileStore shape; the `<cid>::` prefix this code wrote is stripped. */
function mapFileRow(row: unknown): RawRow {
  const r = isRecord(row) ? row : {};
  const key = wsText(r["path"]);
  const cid = wsText(r["cid"]);
  const content = wsText(r["content"]);
  const prefix = cid + "::";
  return {
    id: key,
    convId: cid,
    path: cid && key.indexOf(prefix) === 0 ? key.slice(prefix.length) : key,
    content: content,
    bytes: content.length,
    lines: wsNum(r["lines"]),
    ts: wsNum(r["ts"]),
  };
}

const VERSIONS_SELECT = "SELECT id, scope_key, conv_id, path, seq, ts, kind, hash, bytes, lines, prev_hash, from_version FROM workspace_versions";

/** One `workspace_versions` row → the FileStore shape (snake_case → camelCase). */
function mapVersionRow(row: unknown): RawRow {
  const r = isRecord(row) ? row : {};
  return {
    id: wsText(r["id"]),
    scopeKey: wsText(r["scope_key"]),
    convId: wsText(r["conv_id"]),
    path: wsText(r["path"]),
    seq: wsNum(r["seq"]),
    ts: wsNum(r["ts"]),
    kind: wsText(r["kind"]),
    hash: r["hash"] == null ? null : wsText(r["hash"]),
    bytes: wsNum(r["bytes"]),
    lines: wsNum(r["lines"]),
    prevHash: r["prev_hash"] == null ? null : wsText(r["prev_hash"]),
    fromVersion: r["from_version"] == null ? undefined : wsNum(r["from_version"]),
  };
}

const BLOBS_SELECT = "SELECT id, conv_id, hash, content, bytes FROM workspace_blobs";

/** One `workspace_blobs` row → the FileStore shape. */
function mapBlobRow(row: unknown): RawRow {
  const r = isRecord(row) ? row : {};
  return {
    id: wsText(r["id"]),
    convId: wsText(r["conv_id"]),
    hash: wsText(r["hash"]),
    content: wsText(r["content"]),
    bytes: wsNum(r["bytes"]),
  };
}

/** The three row sets a SQL backend offers. */
export interface SqlStores {
  files: FileStore;
  versions: FileStore;
  blobs: FileStore;
}

/**
 * @param p - the resolved DbPort.
 * @param state - the workspace's shared state (the serial write queue lives on it).
 * @returns The three stores over the 0003 tables.
 */
export function createSqlStores(p: WorkspaceDbPort, state: WorkspaceState): SqlStores {
  function makeFiles(): FileStore {
    return {
      all() {
        return p.exec(FILES_SELECT).then(function (res) {
          return wsRows(res).map(mapFileRow);
        });
      },
      get(id: string) {
        return p.exec(FILES_SELECT + " WHERE path = ?", [id]).then(function (res) {
          const rows = wsRows(res);
          return rows.length ? mapFileRow(rows[0]) : null;
        });
      },
      put(row: RawRow) {
        const r = row || {};
        const key = wsText(r["id"]) || wsText(r["convId"]) + "::" + wsText(r["path"]);
        const content = wsText(r["content"]);
        return serialWrite(state, function () {
          return p.exec("INSERT OR REPLACE INTO workspace (path, cid, content, lines, ts) VALUES (?,?,?,?,?)", [
            key,
            wsText(r["convId"]),
            content,
            wsNum(r["lines"]),
            wsNum(r["ts"]),
          ]);
        }).then(function () {});
      },
      remove(id: string) {
        return serialWrite(state, function () {
          return p.exec("DELETE FROM workspace WHERE path = ?", [id]);
        }).then(function () {});
      },
      removeWhere(match: (row: RawRow) => boolean) {
        return removeMatching(state, p, "workspace", "path", FILES_SELECT, mapFileRow, match);
      },
      clear() {
        return serialWrite(state, function () {
          return p.exec("DELETE FROM workspace");
        }).then(function () {});
      },
    };
  }

  function makeVersions(): FileStore {
    return {
      all() {
        return p.exec(VERSIONS_SELECT).then(function (res) {
          return wsRows(res).map(mapVersionRow);
        });
      },
      get(id: string) {
        return p.exec(VERSIONS_SELECT + " WHERE id = ?", [id]).then(function (res) {
          const rows = wsRows(res);
          return rows.length ? mapVersionRow(rows[0]) : null;
        });
      },
      put(row: RawRow) {
        const r = row || {};
        return serialWrite(state, function () {
          return p.exec(
            "INSERT OR REPLACE INTO workspace_versions (id, scope_key, conv_id, path, seq, ts, kind, hash, bytes, lines, prev_hash, from_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
            [
              wsText(r["id"]),
              wsText(r["scopeKey"]),
              wsText(r["convId"]),
              wsText(r["path"]),
              wsNum(r["seq"]),
              wsNum(r["ts"]),
              wsText(r["kind"]),
              r["hash"] == null ? null : wsText(r["hash"]),
              wsNum(r["bytes"]),
              wsNum(r["lines"]),
              r["prevHash"] == null ? null : wsText(r["prevHash"]),
              r["fromVersion"] == null ? null : wsNum(r["fromVersion"]),
            ],
          );
        }).then(function () {});
      },
      remove(id: string) {
        return serialWrite(state, function () {
          return p.exec("DELETE FROM workspace_versions WHERE id = ?", [id]);
        }).then(function () {});
      },
      removeWhere(match: (row: RawRow) => boolean) {
        return removeMatching(state, p, "workspace_versions", "id", VERSIONS_SELECT, mapVersionRow, match);
      },
      clear() {
        return serialWrite(state, function () {
          return p.exec("DELETE FROM workspace_versions");
        }).then(function () {});
      },
    };
  }

  function makeBlobs(): FileStore {
    return {
      all() {
        return p.exec(BLOBS_SELECT).then(function (res) {
          return wsRows(res).map(mapBlobRow);
        });
      },
      get(id: string) {
        return p.exec(BLOBS_SELECT + " WHERE id = ?", [id]).then(function (res) {
          const rows = wsRows(res);
          return rows.length ? mapBlobRow(rows[0]) : null;
        });
      },
      put(row: RawRow) {
        const r = row || {};
        return serialWrite(state, function () {
          return p.exec("INSERT OR REPLACE INTO workspace_blobs (id, conv_id, hash, content, bytes) VALUES (?,?,?,?,?)", [
            wsText(r["id"]),
            wsText(r["convId"]),
            wsText(r["hash"]),
            wsText(r["content"]),
            wsNum(r["bytes"]),
          ]);
        }).then(function () {});
      },
      remove(id: string) {
        return serialWrite(state, function () {
          return p.exec("DELETE FROM workspace_blobs WHERE id = ?", [id]);
        }).then(function () {});
      },
      removeWhere(match: (row: RawRow) => boolean) {
        return removeMatching(state, p, "workspace_blobs", "id", BLOBS_SELECT, mapBlobRow, match);
      },
      clear() {
        return serialWrite(state, function () {
          return p.exec("DELETE FROM workspace_blobs");
        }).then(function () {});
      },
    };
  }

  return { files: makeFiles(), versions: makeVersions(), blobs: makeBlobs() };
}
