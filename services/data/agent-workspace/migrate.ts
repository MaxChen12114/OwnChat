/**
 * The one-time import of the legacy IndexedDB workspace, and the sheet's retry shape.
 *
 * Why a marker row exists (`storage_marks.workspace_idb_v1`): the import may run on the first boot
 * that can reach the SQL tables, and it must run exactly once per browser profile. The marker is
 * written only after the statements commit; a blocked database delete keeps the marker (the rows are
 * already imported — the only thing left is dropping the old file, retried next boot).
 *
 * The statements are REPLACE, not IGNORE: until the marker exists the legacy store is the source of
 * truth (a session that fell back to IndexedDB may have newer content), so a retry must converge on
 * it rather than keep the SQL copy.
 * @module services/data/agent-workspace/migrate
 */
import type { RawRow } from "../agent-workspace";
import type { WorkspaceDeps, WorkspaceDbPort } from "./deps";
import type { IdbSlice, LegacyRows } from "./idb";
import type { WorkspaceState } from "./state";
import { serialWrite, writeChunks, wsNum, wsText } from "./sql";

/** Namespace of the one-time import marker in `storage_marks` (shared table; one row per domain). */
const IMPORT_MARK = "workspace_idb_v1";

/**
 * @param deps - the resolved dependency object (warning channel).
 * @param state - the workspace's shared state (the serial write queue lives on it).
 * @param idb - the legacy adapter (the import source and the delete).
 * @returns The migration entry `resolveBackend` calls before it trusts the SQL stores.
 */
export function createLegacyMigrator(deps: WorkspaceDeps, state: WorkspaceState, idb: IdbSlice): (p: WorkspaceDbPort) => Promise<unknown> {
  function isMarked(p: WorkspaceDbPort): Promise<boolean> {
    return p.exec("SELECT name FROM storage_marks WHERE name = ?", [IMPORT_MARK]).then(function (res) {
      return rowsOf(res).length > 0;
    });
  }

  function markDone(p: WorkspaceDbPort): Promise<void> {
    return serialWrite(state, function () {
      return p.exec("INSERT OR REPLACE INTO storage_marks (name, ts) VALUES (?,?)", [IMPORT_MARK, Date.now()]);
    }).then(function () {});
  }

  function legacyStatements(legacy: LegacyRows): RawRow[] {
    const out: RawRow[] = [];
    for (let i = 0; i < legacy.files.length; i++) {
      const r = recordOf(legacy.files[i]);
      const fileKey = wsText(r["id"]) || wsText(r["convId"]) + "::" + wsText(r["path"]);
      if (!fileKey) continue;
      out.push({
        sql: "INSERT OR REPLACE INTO workspace (path, cid, content, lines, ts) VALUES (?,?,?,?,?)",
        params: [fileKey, wsText(r["convId"]), wsText(r["content"]), wsNum(r["lines"]), wsNum(r["ts"])],
      });
    }
    for (let i = 0; i < legacy.versions.length; i++) {
      const r = recordOf(legacy.versions[i]);
      const versionId = wsText(r["id"]) || wsText(r["scopeKey"]) + "#" + wsNum(r["seq"]);
      if (!versionId) continue;
      out.push({
        sql: "INSERT OR REPLACE INTO workspace_versions (id, scope_key, conv_id, path, seq, ts, kind, hash, bytes, lines, prev_hash, from_version) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)",
        params: [
          versionId,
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
      });
    }
    for (let i = 0; i < legacy.blobs.length; i++) {
      const r = recordOf(legacy.blobs[i]);
      const blobId = wsText(r["id"]) || wsText(r["convId"]) + "::" + wsText(r["hash"]);
      if (!blobId) continue;
      out.push({
        sql: "INSERT OR REPLACE INTO workspace_blobs (id, conv_id, hash, content, bytes) VALUES (?,?,?,?,?)",
        params: [blobId, wsText(r["convId"]), wsText(r["hash"]), wsText(r["content"]), wsNum(r["bytes"])],
      });
    }
    return out;
  }

  function migrateLegacy(p: WorkspaceDbPort): Promise<unknown> {
    return isMarked(p).then(function (done) {
      if (done) return idb.deleteDatabase();
      return idb.readAll().then(function (legacy) {
        if (!legacy) throw new Error("legacy workspace IndexedDB is unreadable");
        const statements = legacyStatements(legacy);
        return writeChunks(state, p, statements)
          .then(function () {
            return markDone(p);
          })
          .then(function () {
            return idb.deleteDatabase();
          });
      });
    });
  }

  return migrateLegacy;
}

/** Rows of one exec result, defensively (the marker query only needs the count). */
function rowsOf(result: unknown): unknown[] {
  if (!result || typeof result !== "object") return [];
  if (!("rows" in result)) return [];
  const rows = result.rows;
  return Array.isArray(rows) ? rows : [];
}

/** A legacy row as a plain record; a hostile store may answer null. */
function recordOf(value: unknown): RawRow {
  const out: RawRow = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) out[k] = v;
  }
  return out;
}
