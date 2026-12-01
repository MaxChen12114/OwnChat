/**
 * The gallery's data half: the metadata list with tombstones, and the per-item blob cache.
 *
 * The metadata is an append-only list kept in localStorage because it is small and must survive a
 * reload without waiting on a database. A deleted entry stays in the list with `deleted: true` and a
 * fresh timestamp instead of being spliced out — that is what makes a delete reconcilable later, and
 * it is why every read goes through `visible` in the host.
 *
 * The blob cache is filled on favourite so a tile still renders after the provider link expires. The
 * proxy needs the app token; the provider key is never sent to it. A failed download is not an error
 * — the original URL stays as the fallback.
 * @module services/image/gallery/store
 */
import type { GalleryDeps } from "./deps";
import type { GalleryItem } from "../gallery";
import { IDB_NAME, IDB_STORE, addItem, cacheKeyOf, downloadUrlOf, makeItem, parseMeta, tombstone, visible } from "../gallery";

/** The store surface the view and the product share. */
export interface GalleryStore {
  /** Everything the grid may show (tombstones excluded). */
  items(): GalleryItem[];
  /** Add one favourite and cache its bytes; null when the URL was empty. */
  favorite(srcUrl: string, info?: Record<string, unknown>): Promise<GalleryItem | null>;
  /** Tombstone one entry; false when the id was unknown (nothing was written). */
  remove(id: string): boolean;
  /** The cached bytes for a tile, or null on a miss. */
  blobFor(item: GalleryItem): Promise<Blob | null>;
}

/**
 * @param deps - the resolved dependency object (storage, fetch, uuid, auth token).
 * @returns The metadata list plus the blob cache.
 */
export function createGalleryStore(deps: GalleryDeps): GalleryStore {
  const state: { items: GalleryItem[] } = { items: parseMeta(deps.storage.read()) };

  function persist(): void {
    deps.storage.write(JSON.stringify(state.items));
  }

  /** Blob cache: one key per item, filled on favourite. */
  function idb(): Promise<IDBDatabase | null> {
    return new Promise(function (res) {
      let req: IDBOpenDBRequest;
      try {
        req = indexedDB.open(IDB_NAME, 1);
      } catch (e) {
        res(null);
        return;
      }
      req.onupgradeneeded = function () {
        try {
          req.result.createObjectStore(IDB_STORE);
        } catch (e) { swallow("image.gallery.store", e); }
      };
      req.onsuccess = function () {
        res(req.result);
      };
      req.onerror = function () {
        res(null);
      };
    });
  }

  async function idbPut(key: string, blob: Blob): Promise<void> {
    const db = await idb();
    if (!db) return;
    try {
      db.transaction(IDB_STORE, "readwrite").objectStore(IDB_STORE).put(blob, key);
    } catch (e) { swallow("image.gallery.store", e); }
  }

  function idbGet(key: string): Promise<Blob | null> {
    return idb().then(function (db) {
      if (!db) return null;
      return new Promise<Blob | null>(function (res) {
        try {
          const r = db.transaction(IDB_STORE, "readonly").objectStore(IDB_STORE).get(key);
          r.onsuccess = function () {
            res(r.result || null);
          };
          r.onerror = function () {
            res(null);
          };
        } catch (e) {
          res(null);
        }
      });
    });
  }

  async function favorite(srcUrl: string, info?: Record<string, unknown>): Promise<GalleryItem | null> {
    const i = info || {};
    if (!srcUrl) return null;
    const item = makeItem({ id: deps.uuid(), src: srcUrl, kind: i.kind, prompt: i.prompt, ts: Date.now() });
    state.items = addItem(state.items, item);
    persist();
    // Cache the bytes so the tile still renders after the provider link expires.
    try {
      const headers: Record<string, string> = {};
      const t = deps.authToken();
      if (t) headers["X-Sync-Token"] = t;
      const b = await (await deps.fetch(downloadUrlOf(item), { headers: headers })).blob();
      if (b) await idbPut(cacheKeyOf(item), b);
    } catch (e) { swallow("image.gallery.store", e); }
    return item;
  }

  function remove(id: string): boolean {
    const next = tombstone(state.items, id, Date.now());
    if (next === state.items) return false;
    state.items = next;
    persist();
    return true;
  }

  function blobFor(item: GalleryItem): Promise<Blob | null> {
    return idbGet(cacheKeyOf(item));
  }

  return { items: function () { return visible(state.items); }, favorite: favorite, remove: remove, blobFor: blobFor };
}
