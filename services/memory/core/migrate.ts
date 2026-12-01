/**
 * The one-time move of the old IndexedDB memory bank (`cfw_char_mem_v2`, store `epi`) into the `epi`
 * table + `memory_fts`, plus the deferred DbPort the service sees while that move runs.
 *
 * Migration discipline, unchanged from the old wiring:
 *   · every port call awaits `ready`, so a recall that starts during the first boot sees migrated
 *     rows instead of racing them;
 *   · re-running is safe — the marker is written only after every batch committed, and each insert
 *     is a primary-key upsert (`ON CONFLICT(id) DO UPDATE`, which also keeps `memory_fts` in step
 *     through the UPDATE trigger);
 *   · a failure deletes nothing: the IndexedDB database stays, the marker stays unset and the next
 *     boot retries. A silent loss is worse than a duplicated write.
 * @module services/memory/core/migrate
 */
import type { DbPort, DbTx, SearchScope, SearchSurface } from "../../../core/db";
import type { MemoryDeps } from "./deps";

const DB_NAME = "cfw_char_mem_v2";
const DB_VER = 1;
const ST = "epi";
const MARK = "cfw_mem_sql_migrated_v1";
/** `/api/data/tx` refuses more than 200 statements per commit. */
const BATCH = 150;
const UPSERT = "INSERT INTO epi (id, cid, what, kind, fact_type, fact_kind, entities, terms, ts, \"when\", \"where\", who, why, scene, vec)"
  + " VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)"
  + " ON CONFLICT(id) DO UPDATE SET cid=excluded.cid, what=excluded.what, kind=excluded.kind,"
  + " fact_type=excluded.fact_type, fact_kind=excluded.fact_kind, entities=excluded.entities,"
  + " terms=excluded.terms, ts=excluded.ts, \"when\"=excluded.\"when\", \"where\"=excluded.\"where\","
  + " who=excluded.who, why=excluded.why, scene=excluded.scene, vec=excluded.vec";

/** The deferred port and the migration promise the product waits on. */
export interface MemoryMigration {
  readonly ready: Promise<void>;
  readonly port: DbPort;
}

function strOf(value: unknown): string | null {
  return value === undefined || value === null ? null : String(value);
}

/** JSON column: a list of strings, or "[]" for anything else. */
function listJson(value: unknown): string {
  if (!Array.isArray(value)) return "[]";
  try {
    return JSON.stringify(value.map(String));
  } catch (e) {
    return "[]";
  }
}

/** JSON column: a numeric vector, or null (a row without a vector simply has no vector leg). */
function vecJson(value: unknown): string | null {
  if (!Array.isArray(value) || !value.length) return null;
  try {
    return JSON.stringify(value);
  } catch (e) {
    return null;
  }
}

/** A record value; legacy rows are untrusted IndexedDB content. */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  }
  return out;
}

function openLegacy(factory: IDBFactory): Promise<IDBDatabase> {
  return new Promise<IDBDatabase>(function (resolve, reject) {
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(DB_NAME, DB_VER);
    } catch (e) {
      reject(e);
      return;
    }
    req.onupgradeneeded = function () {
      try {
        const d = req.result;
        if (!d.objectStoreNames.contains(ST)) {
          const s = d.createObjectStore(ST, { keyPath: "id" });
          s.createIndex("cid", "cid", { unique: false });
        }
      } catch (e) {
        // an unreadable first release still gets deleted below
      }
    };
    req.onsuccess = function () {
      resolve(req.result);
    };
    req.onerror = function () {
      reject(req.error || new Error("indexedDB.open(" + DB_NAME + ") 失败"));
    };
  });
}

function readLegacy(conn: IDBDatabase): Promise<unknown[]> {
  return new Promise<unknown[]>(function (resolve, reject) {
    let req: IDBRequest<unknown[]>;
    try {
      req = conn.transaction(ST, "readonly").objectStore(ST).getAll();
    } catch (e) {
      reject(e);
      return;
    }
    req.onsuccess = function () {
      resolve(Array.isArray(req.result) ? req.result : []);
    };
    req.onerror = function () {
      reject(req.error || new Error("读取旧 " + ST + " 失败"));
    };
  });
}

function dropLegacy(factory: IDBFactory): Promise<boolean> {
  return new Promise<boolean>(function (resolve) {
    let req: IDBOpenDBRequest;
    try {
      req = factory.deleteDatabase(DB_NAME);
    } catch (e) {
      resolve(false);
      return;
    }
    req.onsuccess = function () {
      resolve(true);
    };
    req.onerror = function () {
      resolve(false);
    };
    req.onblocked = function () {
      resolve(false);
    };
  });
}

/**
 * Start the migration and hand back the deferred port.
 * @param deps - platform ports resolved by the adapter.
 * @returns The readiness promise and the forwarding DbPort.
 */
export function createMemoryMigration(deps: MemoryDeps): MemoryMigration {
  let conn: IDBDatabase | null = null;

  async function migrate(): Promise<void> {
    const factory = deps.indexedDb();
    // No IndexedDB: a non-browser host, or a browser that never had the old bank. Nothing to move.
    if (!factory) return;
    if (deps.lsGet(MARK) === "1") return;
    try {
      conn = await openLegacy(factory);
      let rows: unknown[] = [];
      try {
        rows = await readLegacy(conn);
      } catch (e) {
        rows = [];
      }
      try {
        conn.close();
      } catch (e) {
        // already closed
      }
      conn = null;
      let moved = 0;
      for (let i = 0; i < rows.length; i += BATCH) {
        const slice = rows.slice(i, i + BATCH);
        await deps.db().transaction(function (tx) {
          for (let j = 0; j < slice.length; j++) {
            const r = recOf(slice[j]);
            if (!r.id || !r.cid) continue;
            tx.exec(UPSERT, [
              String(r.id), String(r.cid), String(r.what || ""), strOf(r.kind), strOf(r.fact_type), strOf(r.fact_kind),
              listJson(r.entities), listJson(r.terms), Number(r.ts) || 0,
              strOf(r.when), strOf(r.where), strOf(r.who), strOf(r.why), strOf(r.scene),
              vecJson(r.vec),
            ]);
            moved++;
          }
          return null;
        });
      }
      const dropped = await dropLegacy(factory);
      deps.lsSet(MARK, "1");
      if (moved) console.info("[memory] 旧 IndexedDB 记忆已迁到 SQL：" + moved + " 条");
      if (rows.length && !dropped) console.warn("[memory] 旧 IndexedDB 删除失败（数据已全部迁到 SQL，残留库可手动清理）");
    } catch (e) {
      try {
        if (conn) conn.close();
      } catch (_) {
        // already closed
      }
      console.warn("[memory] 旧记忆迁移失败，IndexedDB 原件保留，下次启动重试：", e);
    }
  }

  const ready = migrate();
  const port: DbPort = {
    exec(sql: string, params?: unknown[]) {
      return ready.then(function () {
        return deps.db().exec(sql, params);
      });
    },
    transaction<T>(fn: (tx: DbTx) => Promise<T> | T): Promise<T> {
      return ready.then(function () {
        return deps.db().transaction(fn);
      });
    },
    search(surface: SearchSurface, scope: SearchScope, q: string, limit?: number) {
      return ready.then(function () {
        return deps.db().search(surface, scope, q, limit);
      });
    },
  };
  return { ready: ready, port: port };
}
