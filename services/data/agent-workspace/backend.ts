/**
 * The backend choice: SQLite when its four tables answer, the legacy IndexedDB trio otherwise.
 *
 * Two decisions are load-bearing:
 *  - **Lazy, once per page.** `backend()` resolves on the first store call, so boot stays synchronous
 *    and a host without a DbPort can still read an old workspace. Concurrent first calls share one
 *    probe (including the one-time import), which is what keeps two writes from racing the migration.
 *  - **Unreachable is not "schema missing".** A port whose `hasTables` rejects keeps the SQL stores so
 *    writes fail loudly, instead of silently moving to a second local store that would have to be
 *    reconciled later. Only "the tables genuinely are not there" falls back to IndexedDB.
 * @module services/data/agent-workspace/backend
 */
import type { FileStore } from "../agent-workspace";
import type { WorkspaceDeps, WorkspaceDbPort } from "./deps";
import type { IdbSlice } from "./idb";
import type { WorkspaceBackend, WorkspaceState } from "./state";
import { createSqlStores, hasTables } from "./sql";

/** The backend selector the assembly hands to the data layer. */
export interface BackendSelector {
  /** Resolve (once) and return the stores the domain should use. */
  backend(): Promise<WorkspaceBackend>;
  /** A FileStore that resolves the chosen backend per call, so load stays synchronous. */
  routedStore(pick: (b: WorkspaceBackend) => FileStore): FileStore;
}

/**
 * @param deps - the resolved dependency object (the DbPort probe and the warning channel).
 * @param state - the workspace's shared state (the cached backend lives on it).
 * @param idb - the legacy adapter, used as the fallback.
 * @param migrateLegacy - the one-time import, run before a SQL backend is trusted.
 * @returns The selector.
 */
export function createBackendSelector(
  deps: WorkspaceDeps,
  state: WorkspaceState,
  idb: IdbSlice,
  migrateLegacy: (p: WorkspaceDbPort) => Promise<unknown>,
): BackendSelector {
  function fallbackBackend(): WorkspaceBackend {
    return { mode: "idb", files: idb.files, versions: idb.versions, blobs: idb.blobs };
  }

  function sqlBackend(p: WorkspaceDbPort): WorkspaceBackend {
    const stores = createSqlStores(p, state);
    return { mode: "sql", files: stores.files, versions: stores.versions, blobs: stores.blobs };
  }

  function resolveBackend(): Promise<WorkspaceBackend> {
    const p = deps.db();
    if (!p) return Promise.resolve(fallbackBackend());
    return hasTables(p).then(
      function (ok) {
        if (!ok) {
          deps.warn("统一存储缺少 0003 表（workspace_versions / workspace_blobs / storage_marks），本次回退 IndexedDB");
          return fallbackBackend();
        }
        const sql = sqlBackend(p);
        return migrateLegacy(p).then(
          function () {
            return sql;
          },
          function (e) {
            deps.warn("旧 IndexedDB 工作区迁移失败，本次继续用 IndexedDB（旧数据保留，不删库）", e);
            return fallbackBackend();
          },
        );
      },
      function (e) {
        // Unreachable is not "schema missing": keep the SQL stores so writes fail loudly instead of
        // silently moving to a second local store that would have to be reconciled later.
        deps.warn("统一存储不可达，工作区操作将报错而不改写 IndexedDB", e);
        return sqlBackend(p);
      },
    );
  }

  function backend(): Promise<WorkspaceBackend> {
    if (state.backend) return Promise.resolve(state.backend);
    if (!state.backendP) {
      // The `then` wrapper turns a synchronous throw (a hostile port, a missing global) into a
      // rejection: every store method assumes it gets a promise back.
      state.backendP = Promise.resolve()
        .then(resolveBackend)
        .then(function (b) {
          state.backend = b;
          return b;
        });
    }
    return state.backendP;
  }

  function routedStore(pick: (b: WorkspaceBackend) => FileStore): FileStore {
    return {
      all() {
        return backend().then(function (b) {
          return pick(b).all();
        });
      },
      get(id: string) {
        return backend().then(function (b) {
          return pick(b).get(id);
        });
      },
      put(row) {
        return backend().then(function (b) {
          return pick(b).put(row);
        });
      },
      remove(id: string) {
        return backend().then(function (b) {
          return pick(b).remove(id);
        });
      },
      removeWhere(match) {
        return backend().then(function (b) {
          return pick(b).removeWhere(match);
        });
      },
      clear() {
        return backend().then(function (b) {
          return pick(b).clear();
        });
      },
    };
  }

  return { backend: backend, routedStore: routedStore };
}
