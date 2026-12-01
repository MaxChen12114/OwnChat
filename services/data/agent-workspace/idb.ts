/**
 * The legacy IndexedDB adapter: the fallback for a page whose DbPort or 0003 tables are missing (an
 * older desktop binary, a deployment that has not applied the migration, the vm tests) and the only
 * way to read the pre-SQL data once.
 *
 * It is never the primary store once the tables answer, and the legacy rows it holds are imported on
 * the first run that can reach them (migrate.ts). The database name and version are frozen here: an
 * old page's data lives under exactly this key, and bumping the version would run an upgrade against
 * a schema another tab may still be using.
 * @module services/data/agent-workspace/idb
 */
import type { FileStore, RawRow } from "../agent-workspace";
import type { WorkspaceDeps } from "./deps";
import type { WorkspaceState } from "./state";

/** Legacy database name; frozen (the old page's rows live under it). */
export const IDB_NAME = "cfw_agent_workspace_v1";
/** Current files. */
export const IDB_STORE = "files";
/** Immutable version rows. */
export const IDB_VERSIONS = "versions";
/** Content-addressed snapshot texts. */
export const IDB_BLOBS = "blobs";
/** Schema version; 2 added the version and blob stores. */
export const IDB_VERSION = 2;

/** The three read-all result of the one-time import; null means "could not read". */
export interface LegacyRows {
  files: unknown[];
  versions: unknown[];
  blobs: unknown[];
}

/** The legacy adapter, as the backend choice and the migration use it. */
export interface IdbSlice {
  files: FileStore;
  versions: FileStore;
  blobs: FileStore;
  /** True when the last open created a fresh database (nothing to import). */
  created(): boolean;
  /** Read all three legacy stores; null when the database cannot be read. */
  readAll(): Promise<LegacyRows | null>;
  /** Close our handle, so the database can be dropped. */
  close(): void;
  /** Drop the legacy database; false when absent, blocked or erroring (the marker stays). */
  deleteDatabase(): Promise<boolean>;
}

/** Promise over one IDBRequest; errors resolve null like the old `reqP`. */
function reqP<T>(r: IDBRequest<T>): Promise<T | null> {
  return new Promise<T | null>(function (res) {
    r.onsuccess = function () {
      res(r.result);
    };
    r.onerror = function () {
      res(null);
    };
  });
}

/** An unopened workspace must not read as an empty table (the model would think every file is gone). */
function need(os: IDBObjectStore | null): IDBObjectStore {
  if (!os) throw new Error("工作区不可用(存储未就绪)");
  return os;
}

/**
 * @param deps - the resolved dependency object (the IndexedDB factory and the warning channel).
 * @param state - the workspace's shared state (the open handle and the created flag).
 * @returns The legacy store trio plus the migration hooks.
 */
export function createIdbSlice(deps: WorkspaceDeps, state: WorkspaceState): IdbSlice {
  /** Open (and upgrade) the legacy database, once per page. */
  function idb(): Promise<IDBDatabase | null> {
    if (state.db) return Promise.resolve(state.db);
    return new Promise<IDBDatabase | null>(function (resolve) {
      try {
        const factory = deps.idbFactory();
        if (!factory) {
          resolve(null);
          return;
        }
        const req = factory.open(IDB_NAME, IDB_VERSION);
        req.onupgradeneeded = function (ev) {
          // oldVersion 0 means this open created the database; an upgrade of an existing database
          // (oldVersion > 0) may hold real rows and must still be read/imported.
          state.idbCreated = !ev || !ev.oldVersion;
          const d = req.result;
          if (!d.objectStoreNames.contains(IDB_STORE)) {
            const os = d.createObjectStore(IDB_STORE, { keyPath: "id" });
            try {
              os.createIndex("conv", "convId", { unique: false });
            } catch (e) { swallow("data.agent-workspace.idb", e); }
          }
          if (!d.objectStoreNames.contains(IDB_VERSIONS)) {
            const vs = d.createObjectStore(IDB_VERSIONS, { keyPath: "id" });
            try {
              vs.createIndex("conv", "convId", { unique: false });
            } catch (e) { swallow("data.agent-workspace.idb", e); }
            try {
              vs.createIndex("scope", "scopeKey", { unique: false });
            } catch (e) { swallow("data.agent-workspace.idb", e); }
          }
          if (!d.objectStoreNames.contains(IDB_BLOBS)) {
            const bs = d.createObjectStore(IDB_BLOBS, { keyPath: "id" });
            try {
              bs.createIndex("conv", "convId", { unique: false });
            } catch (e) { swallow("data.agent-workspace.idb", e); }
          }
        };
        req.onsuccess = function () {
          state.db = req.result;
          resolve(state.db);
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

  function makeStore(storeName: string): FileStore {
    return {
      all() {
        return tx(storeName, "readonly")
          .then(function (os) {
            return os ? reqP(os.getAll()) : [];
          })
          .then(function (arr) {
            return Array.isArray(arr) ? arr : [];
          });
      },
      get(id: string) {
        return tx(storeName, "readonly").then(function (os) {
          return os ? reqP(os.get(id)) : null;
        });
      },
      put(row: RawRow) {
        return tx(storeName, "readwrite")
          .then(function (os) {
            return reqP(need(os).put(row));
          })
          .then(function () {});
      },
      remove(id: string) {
        return tx(storeName, "readwrite")
          .then(function (os) {
            return reqP(need(os).delete(id));
          })
          .then(function () {});
      },
      removeWhere(match: (row: RawRow) => boolean) {
        return tx(storeName, "readwrite").then(function (os) {
          if (!os) return Promise.reject(new Error("工作区不可用(存储未就绪)"));
          return new Promise<number>(function (res, rej) {
            let n = 0;
            const r = os.openCursor();
            r.onsuccess = function () {
              const c = r.result;
              if (!c) {
                res(n);
                return;
              }
              if (match(c.value)) {
                n++;
                c.delete();
              }
              c.continue();
            };
            r.onerror = function () {
              rej(new Error("工作区游标读取失败"));
            };
          });
        });
      },
      clear() {
        return tx(storeName, "readwrite")
          .then(function (os) {
            return reqP(need(os).clear());
          })
          .then(function () {});
      },
    };
  }

  const files = makeStore(IDB_STORE);
  const versions = makeStore(IDB_VERSIONS);
  const blobs = makeStore(IDB_BLOBS);

  /** Read all three legacy stores; null means "could not read", which must never be marked done. */
  function readAll(): Promise<LegacyRows | null> {
    // No IndexedDB in this host means no legacy data can exist; that is a definitive empty answer,
    // not a read failure (a headless boot must still be able to use the SQL store).
    if (!deps.idbFactory()) return Promise.resolve({ files: [], versions: [], blobs: [] });
    return idb()
      .then(function (db) {
        if (!db) return null;
        if (state.idbCreated) return { files: [], versions: [], blobs: [] };
        return Promise.all([
          reqP(db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).getAll()),
          reqP(db.transaction(IDB_VERSIONS, "readonly").objectStore(IDB_VERSIONS).getAll()),
          reqP(db.transaction(IDB_BLOBS, "readonly").objectStore(IDB_BLOBS).getAll()),
        ]).then(function (all) {
          const a = all[0];
          const b = all[1];
          const c = all[2];
          return {
            files: Array.isArray(a) ? a : [],
            versions: Array.isArray(b) ? b : [],
            blobs: Array.isArray(c) ? c : [],
          };
        });
      })
      .catch(function (e) {
        deps.warn("旧工作区读取失败", e);
        return null;
      });
  }

  function close(): void {
    if (state.db) {
      try {
        state.db.close();
      } catch (e) { swallow("data.agent-workspace.idb", e); }
      state.db = null;
    }
  }

  /** Close our handle, then drop the legacy database. A blocked delete keeps the marker for retry. */
  function deleteDatabase(): Promise<boolean> {
    return new Promise<boolean>(function (resolve) {
      try {
        close();
        const factory = deps.idbFactory();
        if (!factory || typeof factory.deleteDatabase !== "function") {
          resolve(false);
          return;
        }
        const req = factory.deleteDatabase(IDB_NAME);
        req.onsuccess = function () {
          state.idbCreated = false;
          resolve(true);
        };
        req.onerror = function () {
          deps.warn("旧工作区 IndexedDB 删除失败（旧数据已导入，标记保留；下次启动重试删除）");
          resolve(false);
        };
        req.onblocked = function () {
          deps.warn("旧工作区 IndexedDB 被其他标签页占用，未删除（旧数据已导入；下次启动重试）");
          resolve(false);
        };
      } catch (e) {
        deps.warn("旧工作区 IndexedDB 删除异常", e);
        resolve(false);
      }
    });
  }

  return {
    files: files,
    versions: versions,
    blobs: blobs,
    created() {
      return state.idbCreated;
    },
    readAll: readAll,
    close: close,
    deleteDatabase: deleteDatabase,
  };
}
