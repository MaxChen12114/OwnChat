/**
 * The Dev Panel's IndexedDB persistence: the record store behind "落盘", the one-time history
 * reload, the clear path and the read-back the `io_*` agent tools use.
 *
 * Why this is its own factory: every operation here is fire-and-forget by contract — persistence
 * must never block or break the chat request it is recording — and all of them share one handle, one
 * self-heal rule and one write path. The caption ring itself lives in services/dev/console.ts; this
 * module only moves entries between that ring and the store.
 *
 * Non-obvious choice kept from the wiring: the store is NOT cloud-synced. Single entries reach
 * hundreds of KB, and pushing them would only burn the KV quota for local debug data.
 * @module services/dev/console/io
 */
import type { DevDeps } from "./deps";
import type { DevLate, DevState } from "./state";
import type { CaptureEntry } from "../console";
import { DEV_CONSOLE_MODE_KEY, IO_KEEP, IO_LOAD, IO_RECORD_KEY, capIoRecord, dropHistoryCaptures, ioRecordEnabled, mergeHistory, shapeIoRecord } from "../console";
import { recOf } from "./values";

const IO_DB = "cfw_dev_io_v1";
const IO_STORE = "entries";

/** The store surface the panel, the `io_*` tools and the clear button share. */
export interface DevIo {
  /** Persistence is doubly gated: dev mode on AND the user's own flag not off. */
  recordOn(): boolean;
  /** Persist one finished entry (fire-and-forget). */
  persist(entry: CaptureEntry | null | undefined): void;
  /** Restore the newest IO_LOAD records into the ring, once per page load. */
  loadHistory(): Promise<void>;
  clear(): Promise<void>;
  /** Newest-first records, capped at `limit`, for the agent's read-back tools. */
  readAll(limit: number): Promise<Record<string, unknown>[]>;
}

function upgrade(db: IDBDatabase): void {
  if (db.objectStoreNames.contains(IO_STORE)) return;
  const os = db.createObjectStore(IO_STORE, { keyPath: "id" });
  try {
    os.createIndex("at", "at");
  } catch (e) {
    /* an existing index is not an error */
  }
}

/**
 * Build the store adapter.
 * @param deps - platform ports (storage for the two switches, timers unused today).
 * @param state - the slice state (`ioErr`, `histLoaded`, the open handle and the mask).
 * @param late - panel re-render and the toast, filled before the first write can run.
 * @returns The store surface.
 */
export function createDevIo(deps: DevDeps, state: DevState, late: DevLate): DevIo {
  function recordOn(): boolean {
    try {
      return ioRecordEnabled(deps.storage.get(DEV_CONSOLE_MODE_KEY) === "1", deps.storage.get(IO_RECORD_KEY));
    } catch (e) {
      return false;
    }
  }

  function panelVisible(): boolean {
    return !!(state.mask && state.mask.style.display !== "none");
  }

  function renderIfOpen(): void {
    try {
      if (panelVisible() && late.renderPanel) late.renderPanel();
    } catch (e) {
      /* a panel that cannot repaint must not break the write path */
    }
  }

  function db(): Promise<IDBDatabase | null> {
    if (state.db) return Promise.resolve(state.db);
    return new Promise(function (res) {
      try {
        const r = indexedDB.open(IO_DB, 1);
        r.onupgradeneeded = function () {
          upgrade(r.result);
        };
        r.onsuccess = function () {
          const handle = r.result;
          // Store missing while the DB exists (interrupted upgrade / another instance created it
          // first): bump the version to re-run the upgrade, otherwise every transaction throws
          // NotFoundError and records are silently dropped.
          if (!handle.objectStoreNames.contains(IO_STORE)) {
            const v = handle.version + 1;
            handle.close();
            const r2 = indexedDB.open(IO_DB, v);
            r2.onupgradeneeded = function () {
              upgrade(r2.result);
            };
            r2.onsuccess = function () {
              state.db = r2.result;
              res(state.db);
            };
            r2.onerror = function () {
              state.ioErr = "IndexedDB 自愈失败,记录只留在内存";
              res(null);
            };
            r2.onblocked = function () {
              state.ioErr = "IndexedDB 自愈被占用(关掉其它标签页再试)";
              res(null);
            };
            return;
          }
          state.db = handle;
          res(state.db);
        };
        r.onerror = function () {
          state.ioErr = "IndexedDB 打不开,记录只留在内存";
          res(null);
        };
        r.onblocked = function () {
          state.ioErr = "IndexedDB 被其它标签页占用";
          res(null);
        };
      } catch (e) {
        state.ioErr = "IndexedDB 不可用:" + String(e);
        res(null);
      }
    });
  }

  function tx(mode: IDBTransactionMode): Promise<IDBObjectStore | null> {
    return db()
      .then(function (handle) {
        return handle ? handle.transaction(IO_STORE, mode).objectStore(IO_STORE) : null;
      })
      .catch(function () {
        return null;
      });
  }

  function reqP<T>(r: IDBRequest<T>): Promise<T | null> {
    return new Promise(function (res) {
      r.onsuccess = function () {
        res(r.result);
      };
      r.onerror = function () {
        res(null);
      };
    });
  }

  // Oldest-first deletion by the `at` index once the store holds more than IO_KEEP.
  function trimOld(os: IDBObjectStore): Promise<unknown> {
    return reqP(os.count()).then(function (n) {
      if (!n || n <= IO_KEEP) return null;
      let drop = n - IO_KEEP;
      return new Promise(function (res) {
        const cur = os.index("at").openCursor();
        cur.onsuccess = function () {
          const c = cur.result;
          if (!c || drop <= 0) {
            res(null);
            return;
          }
          c.delete();
          drop--;
          c.continue();
        };
        cur.onerror = function () {
          res(null);
        };
      });
    });
  }

  function persist(entry: CaptureEntry | null | undefined): void {
    if (!entry || entry.fromHist || !recordOn()) return;
    const rec = capIoRecord(shapeIoRecord(entry));
    tx("readwrite")
      .then(function (os) {
        if (!os) return null;
        return reqP(os.put(rec)).then(function () {
          return trimOld(os);
        });
      })
      .catch(function (err) {
        state.ioErr = "写入失败:" + String((err && err.name) || err);
        renderIfOpen();
      });
  }

  function loadHistory(): Promise<void> {
    if (state.histLoaded) return Promise.resolve();
    state.histLoaded = true;
    return tx("readonly")
      .then(function (os) {
        if (!os) return null;
        return new Promise<unknown[]>(function (res) {
          const out: unknown[] = [];
          const cur = os.index("at").openCursor(null, "prev"); // newest → oldest
          cur.onsuccess = function () {
            const c = cur.result;
            if (!c || out.length >= IO_LOAD) {
              res(out);
              return;
            }
            out.push(c.value);
            c.continue();
          };
          cur.onerror = function () {
            res(out);
          };
        }).then(function (recs) {
          mergeHistory(recs);
          renderIfOpen();
        });
      })
      .catch(function (err) {
        state.ioErr = "读取失败:" + String((err && err.name) || err);
      });
  }

  function clear(): Promise<void> {
    return tx("readwrite")
      .then(function (os) {
        if (!os) return null;
        return reqP(os.clear()).then(function () {
          dropHistoryCaptures();
          renderIfOpen();
          if (late.toast) late.toast("已清空落盘记录(本次会话在内存里的还在)", 1600);
        });
      })
      .catch(function () {
        if (late.toast) late.toast("清空失败", 1600);
      });
  }

  function readAll(limit: number): Promise<Record<string, unknown>[]> {
    return tx("readonly")
      .then(function (os) {
        if (!os) return [];
        return new Promise<Record<string, unknown>[]>(function (res) {
          const out: Record<string, unknown>[] = [];
          const cur = os.index("at").openCursor(null, "prev");
          cur.onsuccess = function () {
            const c = cur.result;
            if (!c || out.length >= limit) {
              res(out);
              return;
            }
            out.push(recOf(c.value));
            c.continue();
          };
          cur.onerror = function () {
            res(out);
          };
        });
      })
      .catch(function () {
        return [];
      });
  }

  return { recordOn: recordOn, persist: persist, loadHistory: loadHistory, clear: clear, readAll: readAll };
}
