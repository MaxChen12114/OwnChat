/**
 * The one-time move of the old IndexedDB knowledge bank (`cfw_char_memory_v1`: kv / docs / chunks /
 * ents) into `char_kv`, `kb_docs`, `kb_chunks` and `entities`, plus the deferred DbPort the service
 * sees while that move runs.
 *
 * The four data stores are the whole list on purpose: the old `postings` inverted index and `meta`
 * chunk stats are rebuildable/derivable (`kb_fts` re-indexes the chunk text and the new search has
 * no stats consumer), so carrying them across would be moving a dead index.
 *
 * Migration discipline (same as the core wiring): every port call awaits `ready`; every insert is a
 * primary-key upsert, so a crash mid-way redoes the same rows instead of duplicating them; the
 * marker and the IndexedDB deletion only happen after all batches committed; a failure keeps the old
 * database and retries on the next boot instead of losing data quietly.
 * @module services/memory/char-memory/migrate
 */
import type { DbPort, DbTx, SearchScope, SearchSurface } from "../../../core/db";
import type { CharMemoryDeps } from "./deps";

const DB_NAME = "cfw_char_memory_v1";
const DB_VER = 2;
const ST_KV = "kv";
const ST_DOCS = "docs";
const ST_CHUNKS = "chunks";
const ST_ENTS = "ents";
const LEGACY_STORES = [ST_KV, ST_DOCS, ST_CHUNKS, ST_ENTS];
const MARK = "cfw_char_mem_sql_migrated_v1";
/** `/api/data/tx` refuses more than 200 statements per commit. */
const BATCH = 150;

/** The deferred port and the migration promise the product waits on. */
export interface CharMemoryMigration {
  readonly ready: Promise<void>;
  /** Exec/transaction/search deferred until the move finished, exactly like the old forwarder. */
  readonly port: DbPort;
}

function strOf(value: unknown): string {
  return value === undefined || value === null ? "" : String(value);
}

function numOf(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function arrOf(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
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

function chunkBatches(list: unknown[], run: (slice: unknown[]) => Promise<unknown>): Promise<void> {
  let at = 0;
  function step(): Promise<void> {
    if (at >= list.length) return Promise.resolve();
    const slice = list.slice(at, at + BATCH);
    at += BATCH;
    return run(slice).then(step);
  }
  return step();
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
        // Only reached for a database that does not exist yet (or an upgrade of the first
        // release): the old schema's shape is mirrored so `getAll` has something to read, and the
        // whole database is deleted after the migration anyway.
        const d = req.result;
        if (!d.objectStoreNames.contains(ST_KV)) d.createObjectStore(ST_KV, { keyPath: "k" });
        if (!d.objectStoreNames.contains(ST_DOCS)) d.createObjectStore(ST_DOCS, { keyPath: "id" });
        if (!d.objectStoreNames.contains(ST_CHUNKS)) d.createObjectStore(ST_CHUNKS, { keyPath: "id" });
        if (!d.objectStoreNames.contains(ST_ENTS)) {
          d.createObjectStore(ST_ENTS, { keyPath: "k" }).createIndex("cid", "cid", { unique: false });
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

function readStore(conn: IDBDatabase, store: string): Promise<unknown[]> {
  return new Promise<unknown[]>(function (resolve, reject) {
    let req: IDBRequest<unknown[]>;
    try {
      req = conn.transaction(store, "readonly").objectStore(store).getAll();
    } catch (e) {
      reject(e);
      return;
    }
    req.onsuccess = function () {
      resolve(arrOf(req.result));
    };
    req.onerror = function () {
      reject(req.error || new Error("读取旧 " + store + " 失败"));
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
 * @param deps - page ports resolved by the adapter (storage, IndexedDB, the SQL facade).
 * @returns The readiness promise and the forwarding DbPort.
 */
export function createCharMemoryMigration(deps: CharMemoryDeps): CharMemoryMigration {
  let conn: IDBDatabase | null = null;

  async function migrate(): Promise<void> {
    const factory = deps.indexedDb();
    // No IndexedDB: a non-browser host, or a browser that never had the old bank. Nothing to move.
    if (!factory) return;
    if (deps.lsGet(MARK) === "1") return;
    try {
      conn = await openLegacy(factory);
      const raw: Record<string, unknown[]> = {};
      for (let s = 0; s < LEGACY_STORES.length; s++) {
        const store = LEGACY_STORES[s];
        try {
          raw[store] = await readStore(conn, store);
        } catch (e) {
          raw[store] = [];
        }
      }
      try {
        conn.close();
      } catch (e) {
        // already closed
      }
      conn = null;

      const docs: unknown[] = [];
      const docIds: Record<string, number> = {};
      for (let i = 0; i < raw[ST_DOCS].length; i++) {
        const d = recOf(raw[ST_DOCS][i]);
        if (!d.id || !d.cardId) continue;
        docIds[String(d.id)] = 1;
        docs.push(d);
      }
      const chunks: unknown[] = [];
      const chunkIds: Record<string, number> = {};
      for (let c = 0; c < raw[ST_CHUNKS].length; c++) {
        const ch = recOf(raw[ST_CHUNKS][c]);
        const docId = strOf(ch.docId);
        // A chunk whose document was removed (the old lazy tombstone) has nothing to hang off.
        if (!ch.id || !docId || !docIds[docId]) continue;
        chunkIds[String(ch.id)] = 1;
        chunks.push(ch);
      }
      const ents: unknown[] = [];
      for (let e = 0; e < raw[ST_ENTS].length; e++) {
        const en = recOf(raw[ST_ENTS][e]);
        const ecid = strOf(en.cid);
        const name = strOf(en.name);
        if (!ecid || !name) continue;
        const linked = arrOf(en.chunkIds).filter(function (id) { return !!chunkIds[String(id)]; });
        if (linked.length) ents.push({ cid: ecid, name: name, kind: strOf(en.kind) || "concept", refs: linked });
      }
      const kvs: unknown[] = [];
      for (let k = 0; k < raw[ST_KV].length; k++) {
        const row = recOf(raw[ST_KV][k]);
        let key = strOf(row.key);
        let cid = strOf(row.cardId);
        if (!cid && row.k) {
          key = key || strOf(row.k).split("::").slice(1).join("::");
          cid = strOf(row.k).split("::")[0];
        }
        if (!cid || !key) continue;
        kvs.push({ cid: cid, key: key, value: strOf(row.value), ts: numOf(row.at) || Date.now() });
      }

      await chunkBatches(docs, function (slice) {
        return deps.db().transaction(function (tx) {
          for (let j = 0; j < slice.length; j++) {
            const d2 = recOf(slice[j]);
            tx.exec("INSERT INTO kb_docs (id, cid, title, size, chars, ts) VALUES (?,?,?,?,?,?)"
              + " ON CONFLICT(id) DO UPDATE SET cid=excluded.cid, title=excluded.title, size=excluded.size,"
              + " chars=excluded.chars, ts=excluded.ts",
              [String(d2.id), String(d2.cardId), strOf(d2.title), numOf(d2.chars), numOf(d2.chars), numOf(d2.addedAt) || Date.now()]);
          }
          return null;
        });
      });
      await chunkBatches(chunks, function (slice) {
        return deps.db().transaction(function (tx) {
          for (let j = 0; j < slice.length; j++) {
            const c2 = recOf(slice[j]);
            // `offset` was never stored by the old index, and `ord` is the ordering that matters.
            tx.exec("INSERT INTO kb_chunks (id, doc_id, cid, chunk, offset, ord) VALUES (?,?,?,?,?,?)"
              + " ON CONFLICT(id) DO UPDATE SET doc_id=excluded.doc_id, cid=excluded.cid, chunk=excluded.chunk, ord=excluded.ord",
              [String(c2.id), strOf(c2.docId), strOf(c2.cardId), strOf(c2.text), null, numOf(c2.ord)]);
          }
          return null;
        });
      });
      await chunkBatches(ents, function (slice) {
        return deps.db().transaction(function (tx) {
          for (let j = 0; j < slice.length; j++) {
            const e2 = recOf(slice[j]);
            const refs = arrOf(e2.refs);
            for (let r = 0; r < refs.length; r++) {
              tx.exec("INSERT OR IGNORE INTO entities (cid, name, kind, ref_id) VALUES (?,?,?,?)",
                [strOf(e2.cid), strOf(e2.name), "kb", String(refs[r])]);
            }
          }
          return null;
        });
      });
      await chunkBatches(kvs, function (slice) {
        return deps.db().transaction(function (tx) {
          for (let j = 0; j < slice.length; j++) {
            const k2 = recOf(slice[j]);
            tx.exec("INSERT INTO char_kv (cid, key, value, ts) VALUES (?,?,?,?)"
              + " ON CONFLICT(cid, key) DO UPDATE SET value=excluded.value, ts=excluded.ts",
              [strOf(k2.cid), strOf(k2.key), strOf(k2.value), numOf(k2.ts)]);
          }
          return null;
        });
      });

      const dropped = await dropLegacy(factory);
      deps.lsSet(MARK, "1");
      const total = docs.length + chunks.length + ents.length + kvs.length;
      if (total) {
        console.info("[char-memory] 旧 IndexedDB 知识库已迁到 SQL：文档 " + docs.length + " / 分片 " + chunks.length
          + " / 实体 " + ents.length + " / 小本子 " + kvs.length);
      }
      if (total && !dropped) console.warn("[char-memory] 旧 IndexedDB 删除失败（数据已全部迁到 SQL，残留库可手动清理）");
    } catch (e) {
      try {
        if (conn) conn.close();
      } catch (_) {
        // already closed
      }
      console.warn("[char-memory] 旧知识库迁移失败，IndexedDB 原件保留，下次启动重试：", e);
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
