/* l0-wiring-part: opens the shared IIFE; parsed as part of public/services/memory/kb-library.js */
/**
 * l0/wiring/kb/00-core.js — browser adapter for services/memory/kb-library.ts.
 *
 * Three ports, all environment-specific:
 *   - `store`: a dedicated IndexedDB database (`cfw_kb_lib_v1`). It is separate from the KB engine's
 *     `cfw_char_memory_v1` on purpose: library metadata grows independently, and the storage layer
 *     under the engine is being replaced wholesale (T3-A moves documents to SQLite). Keeping the
 *     registry out of that database means that migration never has to touch a second schema.
 *   - `engine`: the already-mounted char-memory facade (`hostApi.get("charMemory")`). Documents are
 *     owned by `kb:<libraryId>`, so the engine's chunking/ranking keeps working without a new store.
 *   - `scan`: folder traversal (10-sources.ts); it is the only piece that differs per platform.
 *
 * The facade this file ends up publishing is the `lib` member of charMemory — no new `window.__*`
 * name, so the frozen-contract ledger does not move.
 */
(function (g) {
  "use strict";

  var DB_NAME = "cfw_kb_lib_v1";
  var DB_VERSION = 1;
  var ST_LIBS = "libs";
  var ST_FILES = "files";
  var ST_HANDLES = "handles";

  var _dbPromise = null;

  function openDb() {
    if (_dbPromise) return _dbPromise;
    _dbPromise = new Promise(function (resolve, reject) {
      var factory = window.indexedDB;
      if (!factory) { reject(new Error("IndexedDB 不可用")); return; }
      var q;
      try { q = factory.open(DB_NAME, DB_VERSION); } catch (e) { reject(e); return; }
      q.onupgradeneeded = function () {
        var d = q.result;
        if (!d.objectStoreNames.contains(ST_LIBS)) d.createObjectStore(ST_LIBS, { keyPath: "id" });
        if (!d.objectStoreNames.contains(ST_FILES)) {
          var files = d.createObjectStore(ST_FILES, { keyPath: "id" });
          files.createIndex("kbId", "kbId", { unique: false });
        }
        if (!d.objectStoreNames.contains(ST_HANDLES)) d.createObjectStore(ST_HANDLES, { keyPath: "id" });
      };
      q.onsuccess = function () { resolve(q.result); };
      q.onerror = function () { reject(q.error || new Error("打开知识库数据库失败")); };
    }).catch(function (e) { _dbPromise = null; throw e; });
    return _dbPromise;
  }

  function reqP(req) {
    return new Promise(function (resolve, reject) {
      req.onsuccess = function () { resolve(req.result); };
      req.onerror = function () { reject(req.error || new Error("IndexedDB 请求失败")); };
    });
  }

  // Writes resolve on commit, not on the request: a read issued right after would otherwise still
  // see the previous value (the same rule the memory engine learned the hard way).
  function write(storeName, fn) {
    return openDb().then(function (db) {
      return new Promise(function (resolve, reject) {
        var tx;
        try { tx = db.transaction([storeName], "readwrite"); } catch (e) { reject(e); return; }
        try { fn(tx.objectStore(storeName)); } catch (e) { reject(e); return; }
        tx.oncomplete = function () { resolve(true); };
        tx.onerror = function () { reject(tx.error || new Error("写入失败")); };
        tx.onabort = function () { reject(tx.error || new Error("写入被中止")); };
      });
    });
  }

  var store = {
    listLibs: function () {
      return openDb().then(function (db) {
        return reqP(db.transaction([ST_LIBS], "readonly").objectStore(ST_LIBS).getAll());
      }).then(function (rows) { return Array.isArray(rows) ? rows : []; });
    },
    getLib: function (id) {
      if (!id) return Promise.resolve(null);
      return openDb().then(function (db) {
        return reqP(db.transaction([ST_LIBS], "readonly").objectStore(ST_LIBS).get(String(id)));
      }).then(function (row) { return row || null; });
    },
    putLib: function (lib) { return write(ST_LIBS, function (os) { os.put(lib); }); },
    deleteLib: function (id) { return write(ST_LIBS, function (os) { os.delete(String(id)); }); },
    listFiles: function (kbId) {
      if (!kbId) return Promise.resolve([]);
      return openDb().then(function (db) {
        var os = db.transaction([ST_FILES], "readonly").objectStore(ST_FILES);
        return reqP(os.index("kbId").getAll(String(kbId)));
      }).then(function (rows) { return Array.isArray(rows) ? rows : []; });
    },
    putFile: function (row) { return write(ST_FILES, function (os) { os.put(row); }); },
    deleteFile: function (id) { return write(ST_FILES, function (os) { os.delete(String(id)); }); },
    getHandle: function (id) {
      if (!id) return Promise.resolve(null);
      return openDb().then(function (db) {
        return reqP(db.transaction([ST_HANDLES], "readonly").objectStore(ST_HANDLES).get(String(id)));
      }).then(function (row) { return row && row.handle ? row.handle : null; });
    },
    putHandle: function (id, handle) { return write(ST_HANDLES, function (os) { os.put({ id: String(id), handle: handle }); }); },
    deleteHandle: function (id) { return write(ST_HANDLES, function (os) { os.delete(String(id)); }); },
  };

  /** The char-memory facade, resolved through hostApi on every call (a contract, not a snapshot). */
  function kbEngine() {
    var svc = null;
    try { svc = g.hostApi.get("charMemory"); } catch (e) { svc = null; }
    if (!svc) throw new Error("知识库引擎未接线（char-memory.js 未加载）");
    return svc;
  }

  function engine() {
    return kbEngine();
  }

  var api = createKbLibrary({
    store: store,
    engine: {
      importText: function (owner, title, text, src, extra) { return engine().importText(owner, title, text, src, extra); },
      listDocs: function (owner) { return engine().listDocs(owner); },
      removeDoc: function (docId) { return engine().removeDoc(docId); },
      searchMany: function (owners, query, topK) { return engine().searchMany(owners, query, topK); },
    },
    scan: function (source, kbId) { return scanSource(source, kbId); },
    now: function () { return Date.now(); },
    newId: function (prefix) { return prefix + "_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 8); },
    changed: function () { markDirty(); },
  });

  /** Small, ordered mutations used by the tree below; kept on the closure, not on the facade. */
  function saveHandle(kbId, handle) {
    if (!handle) return Promise.resolve(false);
    return store.putHandle(kbId, handle);
  }

  function forgetHandle(kbId) {
    return store.deleteHandle(kbId).then(function () { return true; }, function () { return false; });
  }
