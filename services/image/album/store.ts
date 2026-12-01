/**
 * The local album's data half: the IndexedDB store, the blob download and the eviction pass.
 *
 * Dedupe is by URL hash, and the album is capped: past the cap the oldest entries go. `_seen` is a
 * session-level shortcut so a repeated poll of the same URL does not hit the database at all, while
 * the database itself is the durable dedupe.
 *
 * The download never carries a provider key: `/img/dl` authenticates with the app token, and a
 * `data:` URL is decoded without any fetch at all.
 * @module services/image/album/store
 */
import type { AlbumDeps } from "./deps";
import type { AlbumItem } from "../album";
import { DB_NAME, MAX_ITEMS, PROMPT_LIMIT, STORE, evictIds, hashId, newestFirst } from "../album";

/** The store surface the capture wrapper and the product share. */
export interface AlbumStore {
  add(opts?: { url?: string; prompt?: string }): Promise<void>;
  list(): Promise<AlbumItem[]>;
  remove(id: string): Promise<void>;
  clear(): Promise<void>;
}

/**
 * @param deps - the resolved dependency object (fetch + app token + the changed event).
 * @returns The album store.
 */
export function createAlbumStore(deps: AlbumDeps): AlbumStore {
  let db: IDBDatabase | null = null;
  const seen: Record<string, number> = {};

  function openDb(): Promise<IDBDatabase> {
    return new Promise(function (resolve, reject) {
      if (db) {
        resolve(db);
        return;
      }
      const req = indexedDB.open(DB_NAME, 1);
      req.onupgradeneeded = function () {
        const opened = req.result;
        if (!opened.objectStoreNames.contains(STORE)) {
          const os = opened.createObjectStore(STORE, { keyPath: "id" });
          os.createIndex("ts", "ts", { unique: false });
        }
      };
      req.onsuccess = function () {
        db = req.result;
        resolve(db);
      };
      req.onerror = function () {
        reject(req.error);
      };
    });
  }

  function store(mode: IDBTransactionMode): Promise<IDBObjectStore> {
    return openDb().then(function (opened) {
      return opened.transaction(STORE, mode).objectStore(STORE);
    });
  }

  function idbPut(item: AlbumItem): Promise<void> {
    return store("readwrite").then(function (os) {
      return new Promise<void>(function (res, rej) {
        const r = os.put(item);
        r.onsuccess = function () {
          res();
        };
        r.onerror = function () {
          rej(r.error);
        };
      });
    });
  }

  function idbGet(id: string): Promise<AlbumItem | null> {
    return store("readonly").then(function (os) {
      return new Promise<AlbumItem | null>(function (res) {
        const r = os.get(id);
        r.onsuccess = function () {
          res(r.result || null);
        };
        r.onerror = function () {
          res(null);
        };
      });
    });
  }

  function idbDel(id: string): Promise<void> {
    return store("readwrite").then(function (os) {
      return new Promise<void>(function (res) {
        const r = os.delete(id);
        r.onsuccess = function () {
          res();
        };
        r.onerror = function () {
          res();
        };
      });
    });
  }

  function idbAll(): Promise<AlbumItem[]> {
    return store("readonly").then(function (os) {
      return new Promise<AlbumItem[]>(function (res) {
        const out: AlbumItem[] = [];
        const r = os.openCursor();
        r.onsuccess = function () {
          const c = r.result;
          if (c) {
            out.push(c.value);
            c.continue();
          } else {
            res(out);
          }
        };
        r.onerror = function () {
          res(out);
        };
      });
    });
  }

  function idbClear(): Promise<void> {
    return store("readwrite").then(function (os) {
      return new Promise<void>(function (res) {
        const r = os.clear();
        r.onsuccess = function () {
          res();
        };
        r.onerror = function () {
          res();
        };
      });
    });
  }

  function fire(): void {
    deps.emit("imagealbum:changed");
  }

  /** Only the download proxy sees the app token; the provider key never goes with it. */
  function authHdr(): Record<string, string> {
    const t = deps.authToken();
    return t ? { "X-Sync-Token": t } : {};
  }

  function dlBlob(url: string): Promise<Blob> {
    if (url.indexOf("data:") === 0) {
      return deps.fetchPort.original(url).then(function (r) {
        return r.blob();
      });
    }
    return deps.fetchPort.original("/img/dl?url=" + encodeURIComponent(url), { headers: authHdr() }).then(function (r) {
      if (!r.ok) throw new Error("dl " + r.status);
      return r.blob();
    });
  }

  async function add(opts?: { url?: string; prompt?: string }): Promise<void> {
    const o = opts || {};
    const url = o.url;
    if (!url) return;
    const id = hashId(url);
    if (seen[id]) return;
    seen[id] = 1;
    const exist = await idbGet(id);
    if (exist) return;
    let blob: Blob;
    try {
      blob = await dlBlob(url);
    } catch (e) {
      return;
    }
    await idbPut({ id: id, url: url, prompt: String(o.prompt || "").slice(0, PROMPT_LIMIT), ts: Date.now(), blob: blob });
    const all = await idbAll();
    const doomed = evictIds(all, MAX_ITEMS);
    for (let i = 0; i < doomed.length; i++) await idbDel(doomed[i]);
    fire();
  }

  function list(): Promise<AlbumItem[]> {
    return idbAll().then(newestFirst);
  }

  function remove(id: string): Promise<void> {
    return idbDel(id).then(fire);
  }

  function clear(): Promise<void> {
    Object.keys(seen).forEach(function (k) {
      delete seen[k];
    });
    return idbClear().then(fire);
  }

  return { add: add, list: list, remove: remove, clear: clear };
}
