/**
 * The attachment storage adapter: the unified SQLite `attachments` table through the DbPort, with
 * the legacy IndexedDB database as the one-time import source and the fallback, plus the boot-time
 * orphan sweep.
 *
 * Why the split from the renderer: everything here is IO against a runtime that may not be up yet
 * (`dbSvc` resolves lazily), and every failure mode has an answer that must be visible — a missing
 * table falls back to IndexedDB, an unreachable port keeps the SQL backend so writes fail loudly
 * instead of silently moving to a second local store. The renderer never sees any of that.
 *
 * Storage split: text attachments live in the `text` column (fileFullText reads them back without a
 * Blob round trip), image bytes live in `body` and travel the DbPort's `{__b64}` wire shape. A row
 * may legally have only one of the two, which is also what makes old rows readable.
 * @module services/ui/attachments/storage
 */
import type { AttachDeps } from "./deps";
import type { AttPending } from "../attachments";
import type { DbPort, DbRow } from "../../../core/db";
import { arrOf, isPlainRecord, recOf, strOf, warn } from "./values";

// The IndexedDB database exists on purpose: reusing cfw_image_gallery needs a version bump
// (conflicts with existing v1 openers, old users read null) and cfw_image_album has a "clear
// gallery" button that would wipe chat blobs. A separate DB is conflict-free. It is now the
// fallback/legacy source, not the primary store.
const IDB_NAME = "cfw_chat_images";
const IDB_STORE = "blobs";
const IMPORT_MARK = "attachments_idb_v1";
// `attachments` is 0002's table; `storage_marks` arrives with 0003. Both are probed together:
// without the ledger the legacy import cannot be recorded, so a half schema must fall back.
const SQL_TABLES = ["attachments", "storage_marks"];
// Small batches: a stray photo can be megabytes and D1's /tx route accepts 4 MB of JSON per
// request. The legacy import writes one row per transaction; this batch size drives the orphan
// sweep only.
const WRITE_CHUNK = 10;

/** The three ports the core consumes plus the sweep the host schedules. */
export interface AttachStorage {
  put(id: string, blob: Blob | null, name?: string): Promise<boolean>;
  get(id: string): Promise<Blob | null>;
  getText(id: string): Promise<string | null>;
  del(id: string): Promise<void>;
  /** Delete rows whose id is not in the keep set; one pass, four seconds after boot. */
  sweepOrphans(): void;
}

/** Either the legacy store or the unified table; chosen lazily, once per page. */
type AttachBackend = { mode: "idb" } | { mode: "sql"; port: DbPort };

/** One statement: SQL plus its bindings. */
interface AttachStatement {
  sql: string;
  params: unknown[];
}

function rowsOf(result: unknown): DbRow[] {
  if (!result || typeof result !== "object" || !("rows" in result)) return [];
  const rows = result.rows;
  if (!Array.isArray(rows)) return [];
  return rows.filter(isPlainRecord);
}

function bytesOf(value: unknown): Uint8Array | null {
  if (value instanceof Uint8Array) return value;
  if (value instanceof ArrayBuffer) return new Uint8Array(value);
  return null;
}

/**
 * Build the storage adapter.
 * @param deps - platform ports (the DbPort getter, the IndexedDB factory, the session read-backs).
 * @param pendingIds - the not-yet-sent attachments, kept alive across the sweep.
 * @returns The four ports and the sweep.
 */
export function createAttachStorage(deps: AttachDeps, pendingIds: () => AttPending[]): AttachStorage {
  let db: IDBDatabase | null = null;
  let idbCreated = false;
  let backendChosen: AttachBackend | null = null;
  let backendP: Promise<AttachBackend> | null = null;
  // One writer at a time: the node sidecar and the Tauri shell share one SQLite connection, and two
  // overlapping BEGIN/COMMIT batches abort each other. Reads stay parallel.
  let writeChain: Promise<unknown> = Promise.resolve();

  function serialWrite(job: () => Promise<unknown>): Promise<unknown> {
    const run = writeChain.then(job);
    writeChain = run.then(function () {}, function () {});
    return run;
  }

  function idb(): Promise<IDBDatabase | null> {
    if (db) return Promise.resolve(db);
    return new Promise(function (resolve) {
      const factory = deps.idb();
      if (!factory) {
        resolve(null);
        return;
      }
      try {
        const req = factory.open(IDB_NAME, 1);
        req.onupgradeneeded = function (ev) {
          // oldVersion 0 means this open created the database; an upgrade of an existing database
          // (oldVersion > 0) may hold real blobs and must still be read/imported.
          idbCreated = !ev || !ev.oldVersion;
          try {
            req.result.createObjectStore(IDB_STORE);
          } catch (e) {
            /* an existing store is not an error */
          }
        };
        req.onsuccess = function () {
          db = req.result;
          resolve(db);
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

  function idbPut(id: string, blob: Blob): Promise<boolean> {
    return idb()
      .then(function (handle) {
        if (!handle || !blob) return false;
        return new Promise<boolean>(function (res) {
          try {
            const tx = handle.transaction(IDB_STORE, "readwrite");
            tx.objectStore(IDB_STORE).put(blob, id);
            tx.oncomplete = function () {
              res(true);
            };
            tx.onerror = function () {
              res(false);
            };
            tx.onabort = function () {
              res(false);
            };
          } catch (e) {
            res(false);
          }
        });
      })
      .catch(function () {
        return false;
      });
  }

  function idbGet(id: string): Promise<Blob | null> {
    return idb()
      .then(function (handle) {
        if (!handle) return null;
        return new Promise<Blob | null>(function (res) {
          try {
            const r = handle.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(id);
            r.onsuccess = function () {
              const value: unknown = r.result;
              res(value instanceof Blob ? value : null);
            };
            r.onerror = function () {
              res(null);
            };
          } catch (e) {
            res(null);
          }
        });
      })
      .catch(function () {
        return null;
      });
  }

  function idbDelete(id: string): Promise<void> {
    return idb()
      .then(function (handle) {
        if (!handle) return;
        try {
          handle.transaction(IDB_STORE, "readwrite").objectStore(IDB_STORE).delete(id);
        } catch (e) {
          /* a missing store loses the delete, not the caller */
        }
      })
      .catch(function () {});
  }

  function hasTables(p: DbPort): Promise<boolean> {
    return p.exec("SELECT name FROM sqlite_master WHERE type = 'table' AND name IN (?,?)", SQL_TABLES).then(function (res) {
      const found: Record<string, boolean> = {};
      rowsOf(res).forEach(function (row) {
        found[strOf(row.name)] = true;
      });
      for (let i = 0; i < SQL_TABLES.length; i++) if (!found[SQL_TABLES[i]]) return false;
      return true;
    });
  }

  function writeChunks(p: DbPort, statements: AttachStatement[]): Promise<unknown> {
    let at = 0;
    function step(): Promise<unknown> {
      if (at >= statements.length) return Promise.resolve();
      const batch = statements.slice(at, at + WRITE_CHUNK);
      at += WRITE_CHUNK;
      return serialWrite(function () {
        return p.transaction(function (t) {
          for (let i = 0; i < batch.length; i++) t.exec(batch[i].sql, batch[i].params);
        });
      }).then(step);
    }
    return step();
  }

  function isMarked(p: DbPort): Promise<boolean> {
    return p.exec("SELECT name FROM storage_marks WHERE name = ?", [IMPORT_MARK]).then(function (res) {
      return rowsOf(res).length > 0;
    });
  }

  function markDone(p: DbPort): Promise<void> {
    return serialWrite(function () {
      return p.exec("INSERT OR REPLACE INTO storage_marks (name, ts) VALUES (?,?)", [IMPORT_MARK, deps.win.now()]);
    }).then(function () {});
  }

  /** One row shape for both writes and the legacy import: text goes to `text`, bytes to `body`. */
  function statFor(id: string, name: string, mime: string, size: number, body: unknown, text: string | null): AttachStatement {
    return {
      sql: "INSERT OR REPLACE INTO attachments (id, name, mime, size, body, text, ts) VALUES (?,?,?,?,?,?,?)",
      params: [id, name, mime || null, size, body, text, deps.win.now()],
    };
  }

  /** Blob → statement. Text blobs keep their text so fileFullText never reconstructs a Blob. */
  function statementFromBlob(id: string, name: string, blob: Blob): Promise<AttachStatement> {
    const mime = String(blob.type || "");
    const label = name ? String(name) : id;
    const isText = /^text\//i.test(mime);
    const read: Promise<string | Uint8Array> = isText
      ? blob.text()
      : blob.arrayBuffer().then(function (buf) {
          return new Uint8Array(buf);
        });
    return read.then(function (value) {
      const text = isText && typeof value === "string" ? value : null;
      const body = isText ? null : value;
      const size = typeof blob.size === "number" ? blob.size : isText ? String(text).length : (value instanceof Uint8Array ? value.length : 0);
      return statFor(id, label, mime, size, body, text);
    });
  }

  function sqlPut(p: DbPort, id: string, blob: Blob, name?: string): Promise<boolean> {
    return statementFromBlob(id, name || "", blob).then(function (statement) {
      // A single statement still goes through `transaction`: D1's /exec route caps the JSON body
      // at 1 MB while /tx caps it at 4 MB, and an attachment is the only binary payload here.
      return serialWrite(function () {
        return p.transaction(function (t) {
          t.exec(statement.sql, statement.params);
        });
      }).then(function () {
        return true;
      });
    });
  }

  function sqlGet(p: DbPort, id: string): Promise<Blob | null> {
    return p.exec("SELECT body, text, mime FROM attachments WHERE id = ?", [id]).then(function (res) {
      const row = rowsOf(res)[0];
      if (!row) return null;
      const mime = row.mime == null ? "" : String(row.mime);
      const bytes = bytesOf(row.body);
      if (bytes) return new Blob([new Uint8Array(bytes)], { type: mime });
      if (row.body != null) return null; // malformed body is "not on this device", never a fake blob
      if (row.text != null) return new Blob([String(row.text)], { type: mime || "text/plain" });
      return null;
    });
  }

  function sqlGetText(p: DbPort, id: string): Promise<string | null> {
    return p.exec("SELECT text FROM attachments WHERE id = ?", [id]).then(function (res) {
      const row = rowsOf(res)[0];
      return row && row.text != null ? String(row.text) : null;
    });
  }

  function sqlDelete(p: DbPort, id: string): Promise<void> {
    return serialWrite(function () {
      return p.exec("DELETE FROM attachments WHERE id = ?", [id]);
    }).then(function () {});
  }

  function fallbackBackend(): AttachBackend {
    return { mode: "idb" };
  }

  /** Read every [key, Blob] pair from the legacy store; null means unreadable (never mark done). */
  function readLegacy(): Promise<Array<[string, Blob]> | null> {
    // No IndexedDB in this host means no legacy data can exist; that is a definitive empty answer,
    // not a read failure (a headless boot must still be able to use the SQL store).
    if (!deps.idb()) return Promise.resolve([]);
    return idb()
      .then(function (handle) {
        if (!handle) return null;
        if (idbCreated) return [];
        return new Promise<Array<[string, Blob]> | null>(function (resolve) {
          try {
            const entries: Array<[string, Blob]> = [];
            const cursor = handle.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).openCursor();
            cursor.onsuccess = function () {
              const c = cursor.result;
              if (!c) {
                resolve(entries);
                return;
              }
              const value: unknown = c.value;
              if (value instanceof Blob) entries.push([String(c.key), value]);
              c.continue();
            };
            cursor.onerror = function () {
              resolve(null);
            };
          } catch (e) {
            resolve(null);
          }
        });
      })
      .catch(function (e) {
        warn("旧附件读取失败", e);
        return null;
      });
  }

  /** Close our handle, then drop the legacy database. A blocked delete keeps the marker for retry. */
  function deleteLegacyDb(): Promise<boolean> {
    return new Promise(function (resolve) {
      try {
        if (db) {
          try {
            db.close();
          } catch (e) {
            /* already closed */
          }
          db = null;
        }
        const factory = deps.idb();
        if (!factory) return resolve(false);
        const req = factory.deleteDatabase(IDB_NAME);
        if (!req) return resolve(false);
        req.onsuccess = function () {
          idbCreated = false;
          resolve(true);
        };
        req.onerror = function () {
          warn("旧附件 IndexedDB 删除失败（旧数据已导入，标记保留；下次启动重试删除）");
          resolve(false);
        };
        req.onblocked = function () {
          warn("旧附件 IndexedDB 被其他标签页占用，未删除（旧数据已导入；下次启动重试）");
          resolve(false);
        };
      } catch (e) {
        warn("旧附件 IndexedDB 删除异常", e);
        resolve(false);
      }
    });
  }

  // REPLACE, not IGNORE: until the marker exists the legacy store is the source of truth (a session
  // that fell back to IndexedDB may have newer blobs), so a retry must converge on it. One row per
  // transaction: a photo can be megabytes, and converting every blob before writing would hold the
  // whole legacy database in memory.
  function migrateLegacy(p: DbPort): Promise<boolean> {
    return isMarked(p).then(function (done) {
      if (done) return deleteLegacyDb();
      return readLegacy().then(function (entries) {
        if (!entries) throw new Error("legacy attachment IndexedDB is unreadable");
        let at = 0;
        function step(): Promise<unknown> {
          if (at >= entries.length) return Promise.resolve();
          const entry = entries[at++];
          const id = String(entry[0]);
          const blob = entry[1];
          if (!id || !blob || typeof blob.arrayBuffer !== "function") return step();
          return statementFromBlob(id, id, blob)
            .then(function (statement) {
              return serialWrite(function () {
                return p.transaction(function (t) {
                  t.exec(statement.sql, statement.params);
                });
              });
            })
            .then(step);
        }
        return step()
          .then(function () {
            return markDone(p);
          })
          .then(deleteLegacyDb);
      });
    });
  }

  function resolveBackend(): Promise<AttachBackend> {
    const p = deps.services.db();
    if (!p) return Promise.resolve(fallbackBackend());
    return hasTables(p).then(
      function (ok) {
        if (!ok) {
          warn("统一存储缺少 attachments/storage_marks 表，本次回退 IndexedDB");
          return fallbackBackend();
        }
        return migrateLegacy(p).then(
          function () {
            return { mode: "sql", port: p };
          },
          function (e) {
            warn("旧附件 IndexedDB 迁移失败，本次继续用 IndexedDB（旧数据保留，不删库）", e);
            return fallbackBackend();
          },
        );
      },
      function (e) {
        // Unreachable is not "schema missing": keep the SQL backend so writes fail loudly instead of
        // silently moving to a second local store that would have to be reconciled later.
        warn("统一存储不可达，附件操作将报错而不改写 IndexedDB", e);
        return { mode: "sql", port: p };
      },
    );
  }

  function backend(): Promise<AttachBackend> {
    if (backendChosen) return Promise.resolve(backendChosen);
    if (!backendP) {
      // The `then` wrapper turns a synchronous throw (a hostile port, a missing global) into a
      // rejection: every caller assumes it gets a promise back.
      backendP = Promise.resolve()
        .then(resolveBackend)
        .then(function (b) {
          backendChosen = b;
          return b;
        });
    }
    return backendP;
  }

  function put(id: string, blob: Blob | null, name?: string): Promise<boolean> {
    if (!blob) return Promise.resolve(false);
    return backend()
      .then(function (b) {
        // Fallback mode means the SQL path was never tried; if the local write also fails, the caller
        // gets false and the in-page memo still covers this send.
        return b.mode === "sql" ? sqlPut(b.port, id, blob, name) : idbPut(id, blob);
      })
      .catch(function (e) {
        warn("写入附件失败", e);
        return false;
      });
  }

  function get(id: string): Promise<Blob | null> {
    return backend()
      .then(function (b) {
        return b.mode === "sql" ? sqlGet(b.port, id) : idbGet(id);
      })
      .catch(function (e) {
        warn("读取附件失败", e);
        return null;
      });
  }

  /** Text fast path: null means "no text row"; the service then falls back to getBlob(). */
  function getText(id: string): Promise<string | null> {
    return backend()
      .then(function (b) {
        return b.mode === "sql" ? sqlGetText(b.port, id) : null;
      })
      .catch(function () {
        return null;
      });
  }

  function del(id: string): Promise<void> {
    return backend()
      .then(function (b) {
        return b.mode === "sql" ? sqlDelete(b.port, id) : idbDelete(id);
      })
      .catch(function (e) {
        warn("删除附件失败", e);
      });
  }

  // One orphan sweep 4s after boot (blobs left behind by deleted messages): the keep set cannot be
  // the current session alone — the sweep runs once at startup, and collecting only the live
  // session's ids would delete every other conversation's blobs (symptom: switching back shows
  // unusable images / empty documents). Walk every slot of the session store, then union the
  // in-memory session and the not-yet-sent attachments (when history is off the live session never
  // lands in storage and the pending list is the safety net). It waits for the backend probe so a
  // migration in flight is never half-swept.
  function collectKeepIds(): Record<string, boolean> {
    const keep: Record<string, boolean> = {};
    function keepMsg(m: unknown): void {
      const msg = recOf(m);
      arrOf(msg.images).forEach(function (im) {
        const id = recOf(im).id;
        if (id) keep[String(id)] = true;
      });
      // Document full texts also live in storage (message files carry an id) — leaving them out
      // would GC them as orphans (symptom: texts vanish after refresh / empty docs on send).
      arrOf(msg.files).forEach(function (f) {
        const id = recOf(f).id;
        if (id) keep[String(id)] = true;
      });
    }
    try {
      // T3-D: localStorage only carries the hot window now; the full arrays (hot + cold projection)
      // come from the session store mirror, so archived messages keep their blobs. Fall back to the
      // legacy blob when the mirror is not up yet (early boot).
      let all: unknown = deps.services.allSessionMessages();
      if (!all || typeof all !== "object") {
        all = JSON.parse(deps.storage.get("cfw_chat_session_v1") || "{}") || {};
      }
      if (Array.isArray(all)) {
        const wrapped: Record<string, unknown> = { __none__: all };
        all = wrapped;
      }
      if (isPlainRecord(all)) {
        Object.keys(all).forEach(function (slot) {
          arrOf(all[slot]).forEach(keepMsg);
        });
      }
    } catch (e) {
      /* an unreadable session store must not lose the live session's blobs */
    }
    arrOf(deps.services.sessionMessages()).forEach(keepMsg);
    // Not-yet-sent attachments must survive too.
    try {
      pendingIds().forEach(function (p) {
        if (p && p.id) keep[p.id] = true;
      });
    } catch (e) {
      /* the pending list is a safety net, not a requirement */
    }
    return keep;
  }

  function sweepOrphans(): void {
    try {
      const keep = collectKeepIds();
      backend()
        .then(function (b) {
          if (b.mode === "sql") {
            return b.port.exec("SELECT id FROM attachments").then(function (res) {
              const statements: AttachStatement[] = [];
              rowsOf(res).forEach(function (row) {
                const id = String(row.id);
                if (id && !keep[id]) statements.push({ sql: "DELETE FROM attachments WHERE id = ?", params: [id] });
              });
              return writeChunks(b.port, statements);
            });
          }
          return idb().then(function (handle) {
            if (!handle) return;
            try {
              const os = handle.transaction(IDB_STORE, "readwrite").objectStore(IDB_STORE);
              const cur = os.openCursor();
              cur.onsuccess = function () {
                const c = cur.result;
                if (!c) return;
                if (!keep[String(c.key)]) {
                  try {
                    c.delete();
                  } catch (e) {
                    /* one lost delete is retried next boot */
                  }
                }
                c.continue();
              };
            } catch (e) {
              /* a missing store means nothing to sweep */
            }
          });
        })
        .catch(function (e) {
          warn("附件孤儿清理失败", e);
        });
    } catch (e) {
      /* the sweep is best-effort by contract */
    }
  }

  return { put: put, get: get, getText: getText, del: del, sweepOrphans: sweepOrphans };
}
