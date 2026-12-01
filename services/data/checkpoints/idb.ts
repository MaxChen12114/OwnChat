/**
 * The IndexedDB side of the checkpoint store: the `cfw_checkpoints_v1` database with its two stores
 * (`checkpoints` for rows, `blobs` for content-addressed payloads), the request-to-promise bridge and
 * the SHA-256 digest.
 *
 * Everything here is the old `tooling/l0/wiring/checkpoints.js` body with its platform reads routed
 * through {@link CheckpointDeps}. Kept verbatim: the upgrade creates the `scope`/`scopeId` indexes
 * (they are what a future per-scope cursor repair reads), a failed open resolves `null` instead of
 * throwing so the store degrades to "storage unavailable", and the digest promise rejects with the
 * same sentence when WebCrypto/TextEncoder are missing.
 *
 * The cached handle (`_db`) is per product instance, exactly like the old module-level variable: an
 * open failure is not cached, so a later call retries the open.
 * @module services/data/checkpoints/idb
 */
import type { FileStore } from "../checkpoints";
import type { CheckpointDeps } from "./deps";

/** The database name the roleplay/work/sandbox scopes share. */
export const CHECKPOINT_IDB_NAME = "cfw_checkpoints_v1";
export const CHECKPOINT_IDB_STORE = "checkpoints";
export const CHECKPOINT_IDB_BLOBS = "blobs";

/** A store row as IndexedDB hands it back; the store layer narrows each field. */
export type IdbRow = Record<string, unknown>;

export interface CheckpointIdbPorts {
  readonly store: FileStore;
  readonly blobs: FileStore;
  /** SHA-256 of UTF-8 text, `sha256:<hex>`; rejects when the platform has no digest. */
  digest(text: string): Promise<string>;
}

/**
 * Build the two store ports and the digest over one dependency object.
 * @param deps Platform probes (indexedDB / subtle / TextEncoder).
 * @returns The `FileStore` pair and the content digest.
 */
export function createCheckpointIdbPorts(deps: CheckpointDeps): CheckpointIdbPorts {
  let _db: IDBDatabase | null = null;

  function idb(): Promise<IDBDatabase | null> {
    if (_db) return Promise.resolve(_db);
    return new Promise(function (resolve) {
      try {
        const factory = deps.indexedDB();
        if (!factory) {
          resolve(null);
          return;
        }
        const req = factory.open(CHECKPOINT_IDB_NAME, 1);
        req.onupgradeneeded = function () {
          const d = req.result;
          if (!d.objectStoreNames.contains(CHECKPOINT_IDB_STORE)) {
            const os = d.createObjectStore(CHECKPOINT_IDB_STORE, { keyPath: "id" });
            try {
              os.createIndex("scope", "scope", { unique: false });
            } catch (e) {
              /* an index that already exists is not an error */
            }
            try {
              os.createIndex("scopeId", "scopeId", { unique: false });
            } catch (e) {
              /* same */
            }
          }
          if (!d.objectStoreNames.contains(CHECKPOINT_IDB_BLOBS)) {
            const bs = d.createObjectStore(CHECKPOINT_IDB_BLOBS, { keyPath: "id" });
            try {
              bs.createIndex("scope", "scope", { unique: false });
            } catch (e) {
              /* same */
            }
            try {
              bs.createIndex("scopeId", "scopeId", { unique: false });
            } catch (e) {
              /* same */
            }
          }
        };
        req.onsuccess = function () {
          _db = req.result;
          resolve(_db);
        };
        req.onerror = function () {
          resolve(null);
        };
        req.onblocked = function () {
          resolve(null);
        };
      } catch (e) {
        resolve(null);
      }
    });
  }

  function tx(storeName: string, mode: IDBTransactionMode): Promise<IDBObjectStore | null> {
    return idb().then(function (db) {
      return db ? db.transaction(storeName, mode).objectStore(storeName) : null;
    });
  }

  function reqP<T>(req: IDBRequest<T>): Promise<T | null> {
    return new Promise(function (resolve) {
      req.onsuccess = function () {
        resolve(req.result);
      };
      req.onerror = function () {
        resolve(null);
      };
    });
  }

  function need(os: IDBObjectStore | null): IDBObjectStore {
    if (!os) throw new Error("checkpoint 存储不可用(IndexedDB 打不开)");
    return os;
  }

  function makeStore(storeName: string): FileStore {
    return {
      all(): Promise<Record<string, unknown>[]> {
        return tx(storeName, "readonly")
          .then(function (os) {
            return os ? reqP(os.getAll()) : [];
          })
          .then(function (arr) {
            return Array.isArray(arr) ? arr : [];
          });
      },
      get(id: string): Promise<Record<string, unknown> | null> {
        return tx(storeName, "readonly").then(function (os) {
          return os ? reqP(os.get(id)) : null;
        });
      },
      put(row: Record<string, unknown>): Promise<void> {
        return tx(storeName, "readwrite")
          .then(function (os) {
            return reqP(need(os).put(row));
          })
          .then(function () {
            return undefined;
          });
      },
      remove(id: string): Promise<void> {
        return tx(storeName, "readwrite")
          .then(function (os) {
            return reqP(need(os).delete(id));
          })
          .then(function () {
            return undefined;
          });
      },
      removeWhere(match: (row: Record<string, unknown>) => boolean): Promise<number> {
        return tx(storeName, "readwrite").then(function (os) {
          if (!os) return Promise.reject(new Error("checkpoint 存储不可用(IndexedDB 打不开)"));
          return new Promise<number>(function (resolve, reject) {
            let n = 0;
            const cursorReq = os.openCursor();
            cursorReq.onsuccess = function () {
              const cursor = cursorReq.result;
              if (!cursor) {
                resolve(n);
                return;
              }
              if (match(cursor.value)) {
                n++;
                cursor.delete();
              }
              cursor.continue();
            };
            cursorReq.onerror = function () {
              reject(new Error("checkpoint 游标读取失败"));
            };
          });
        });
      },
      clear(): Promise<void> {
        return tx(storeName, "readwrite")
          .then(function (os) {
            return reqP(need(os).clear());
          })
          .then(function () {
            return undefined;
          });
      },
    };
  }

  /** SHA-256 of UTF-8 text; the same contract as agent-workspace's digest. */
  function digest(text: string): Promise<string> {
    const subtle = deps.subtle();
    const bytes = deps.encodeText(String(text == null ? "" : text));
    if (!subtle || !bytes) {
      return Promise.reject(new Error("crypto.subtle/TextEncoder 不可用"));
    }
    return subtle.digest("SHA-256", bytes).then(function (buf) {
      const arr = new Uint8Array(buf);
      let hex = "";
      for (let i = 0; i < arr.length; i++) hex += (arr[i] < 16 ? "0" : "") + arr[i].toString(16);
      return "sha256:" + hex;
    });
  }

  return { store: makeStore(CHECKPOINT_IDB_STORE), blobs: makeStore(CHECKPOINT_IDB_BLOBS), digest: digest };
}
