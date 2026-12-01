/**
 * The five platform ports the sync engine talks to: localStorage, IndexedDB, the tracked timer set,
 * HTTP (transport plugin or `fetch`) and the engine's port bundle.
 *
 * Why one file: these are the adapters whose *shape* is the engine's contract (`SyncPorts`), and
 * every one of them is a thin translation of a `SyncDeps` method. Keeping them together is what
 * makes "the engine never sees a page global" checkable: nothing here reads `window` — deps.ts did.
 *
 * The IndexedDB rules are load-bearing and copied verbatim:
 *  - opening a database can block on an upgrade (another tab holds an older version), so a blocked
 *    or upgrading open resolves to null and the caller skips that database this round;
 *  - a per-store chain keeps one slow store from reordering another store's writes;
 *  - `restore` leaves stores absent from the dump untouched (that is the "preserve native_kv"
 *    behaviour: the backup never contained it).
 * @module services/data/sync/platform
 */
import type { HttpInit, HttpPort, IdbEntry, IdbPort, Json, KvStorage, SyncPorts, TimerPort } from "../sync";
import type { SyncDeps, SyncTransportPort } from "./deps";

/** The timer port plus the teardown the adapter owes the runtime host. */
export interface TrackedTimers {
  readonly port: TimerPort;
  /** Cancel everything still pending (the old dispose cleared `timersSeen`). */
  clearAll(): void;
}

/** What the product needs: the engine ports and the timer set it must cancel on teardown. */
export interface SyncPlatform {
  readonly ports: SyncPorts;
  readonly timers: TrackedTimers;
}

/** A record value; rows/results are untrusted IndexedDB content. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `localStorage`, late-bound: a refused property read degrades to an empty store, like the old try/catch. */
function createStoragePort(deps: SyncDeps): KvStorage {
  return {
    get length() {
      const host = deps.storageHost();
      if (!host) return 0;
      try {
        return host.length;
      } catch (e) {
        return 0;
      }
    },
    key(i: number) {
      const host = deps.storageHost();
      if (!host) return null;
      try {
        return host.key(i);
      } catch (e) {
        return null;
      }
    },
    getItem(k: string) {
      const host = deps.storageHost();
      if (!host) return null;
      try {
        return host.getItem(k);
      } catch (e) {
        return null;
      }
    },
    setItem(k: string, v: string) {
      const host = deps.storageHost();
      if (!host) return;
      try {
        host.setItem(k, String(v));
      } catch (e) {
        /* quota or private mode: the next write retries */
      }
    },
    removeItem(k: string) {
      const host = deps.storageHost();
      if (!host) return;
      try {
        host.removeItem(k);
      } catch (e) {
        /* nothing to recover */
      }
    },
  };
}

function openDB(deps: SyncDeps, name: string): Promise<IDBDatabase | null> {
  return new Promise(function (resolve) {
    const factory = deps.indexedDb();
    if (!factory) {
      resolve(null);
      return;
    }
    let upgrading = false;
    let req: IDBOpenDBRequest;
    try {
      req = factory.open(name);
    } catch (e) {
      resolve(null);
      return;
    }
    req.onsuccess = function () {
      resolve(upgrading ? null : req.result);
    };
    req.onerror = function () {
      resolve(null);
    };
    req.onupgradeneeded = function (e) {
      upgrading = true;
      try {
        const target: unknown = e.target;
        if (isRecord(target)) {
          const tx: unknown = target["transaction"];
          if (isRecord(tx)) {
            const abort = tx["abort"];
            if (typeof abort === "function") abort.call(tx);
          }
        }
      } catch (err) {
        /* already aborted */
      }
    };
    req.onblocked = function () {
      resolve(null);
    };
  });
}

function storeNames(db: IDBDatabase): string[] {
  const out: string[] = [];
  const names = db.objectStoreNames;
  for (let i = 0; i < names.length; i++) out.push(names[i]);
  return out;
}

function createIdbPort(deps: SyncDeps): IdbPort {
  return {
    dump(name: string) {
      return openDB(deps, name).then(function (db) {
        if (!db) return null;
        const names = storeNames(db);
        const out: Json = {};
        let chain: Promise<unknown> = Promise.resolve();
        names.forEach(function (storeName) {
          chain = chain.then(function () {
            return new Promise<unknown[]>(function (resolve) {
              const tx = db.transaction(storeName, "readonly");
              const req = tx.objectStore(storeName).getAll();
              req.onsuccess = function () {
                resolve(req.result || []);
              };
              req.onerror = function () {
                resolve([]);
              };
            }).then(function (items) {
              out[storeName] = items;
            });
          });
        });
        return chain.then(function () {
          try {
            db.close();
          } catch (e) {
            /* already closed */
          }
          return out;
        });
      });
    },
    restore(name: string, data: Json) {
      return openDB(deps, name).then(function (db) {
        if (!db) return undefined;
        const names = storeNames(db);
        let chain: Promise<unknown> = Promise.resolve();
        names.forEach(function (storeName) {
          const items = data ? data[storeName] : null;
          if (!Array.isArray(items)) return;
          chain = chain.then(function () {
            return new Promise<void>(function (resolve) {
              const tx = db.transaction(storeName, "readwrite");
              const store = tx.objectStore(storeName);
              store.clear();
              for (let i = 0; i < items.length; i++) {
                try {
                  store.put(items[i]);
                } catch (e) {
                  /* one bad record must not abort the whole store */
                }
              }
              tx.oncomplete = function () {
                resolve();
              };
              tx.onerror = function () {
                resolve();
              };
              tx.onabort = function () {
                resolve();
              };
            });
          });
        });
        return chain.then(function () {
          try {
            db.close();
          } catch (e) {
            /* already closed */
          }
        });
      });
    },
    readByIds(name: string, ids: string[]) {
      if (!ids || !ids.length) return Promise.resolve([]);
      return openDB(deps, name).then(function (db) {
        if (!db) return [];
        const names = storeNames(db);
        const out: IdbEntry[] = [];
        let chain: Promise<unknown> = Promise.resolve();
        names.forEach(function (storeName) {
          chain = chain.then(function () {
            return new Promise<unknown[]>(function (resolve) {
              const tx = db.transaction(storeName, "readonly");
              const req = tx.objectStore(storeName).getAll();
              req.onsuccess = function () {
                resolve(req.result || []);
              };
              req.onerror = function () {
                resolve([]);
              };
            }).then(function (items) {
              for (let i = 0; i < items.length; i++) {
                const it = items[i];
                if (!isRecord(it)) continue;
                // The cards store is keyed by id, the affections store by cardId; both are matched
                // against the same role id.
                const id = it["id"];
                const cardId = it["cardId"];
                if ((typeof id === "string" && ids.indexOf(id) >= 0) || (typeof cardId === "string" && ids.indexOf(cardId) >= 0)) {
                  out.push({ store: storeName, item: it });
                }
              }
            });
          });
        });
        return chain.then(function () {
          try {
            db.close();
          } catch (e) {
            /* already closed */
          }
          return out;
        });
      });
    },
    putItems(name: string, entries: IdbEntry[]) {
      if (!entries || !entries.length) return Promise.resolve();
      return openDB(deps, name).then(function (db) {
        if (!db) return undefined;
        const byStore: Record<string, Json[]> = {};
        for (let i = 0; i < entries.length; i++) {
          const e = entries[i];
          if (!byStore[e.store]) byStore[e.store] = [];
          byStore[e.store].push(e.item);
        }
        let chain: Promise<unknown> = Promise.resolve();
        Object.keys(byStore).forEach(function (storeName) {
          chain = chain.then(function () {
            if (!db.objectStoreNames.contains(storeName)) return undefined;
            return new Promise<void>(function (resolve) {
              const tx = db.transaction(storeName, "readwrite");
              const store = tx.objectStore(storeName);
              for (let j = 0; j < byStore[storeName].length; j++) {
                try {
                  store.put(byStore[storeName][j]);
                } catch (e) {
                  /* one bad record must not abort the store */
                }
              }
              tx.oncomplete = function () {
                resolve();
              };
              tx.onerror = function () {
                resolve();
              };
              tx.onabort = function () {
                resolve();
              };
            });
          });
        });
        return chain.then(function () {
          try {
            db.close();
          } catch (e) {
            /* already closed */
          }
        });
      });
    },
  };
}

/**
 * One timer port, tracked: the engine's debounces are the only thing that would outlive an unmounted
 * sync channel, and a pending push firing after teardown would write into a page that no longer owns
 * it. Each callback is removed from the set before it runs, so a fired timer is not cancelled twice.
 */
function createTrackedTimers(deps: SyncDeps): TrackedTimers {
  const timersSeen = new Set<unknown>();
  const port: TimerPort = {
    set(fn: () => void, ms: number) {
      const handle = deps.timerSet(function () {
        timersSeen.delete(handle);
        try {
          fn();
        } catch (e) {
          /* the engine's callback owns its own failures */
        }
      }, ms);
      timersSeen.add(handle);
      return handle;
    },
    clear(handle: unknown) {
      if (handle != null) {
        timersSeen.delete(handle);
        deps.timerClear(handle);
      }
    },
  };
  return {
    port: port,
    clearAll() {
      const pending = Array.from(timersSeen);
      timersSeen.clear();
      for (let i = 0; i < pending.length; i++) {
        try {
          deps.timerClear(pending[i]);
        } catch (e) {
          /* already fired */
        }
      }
    },
  };
}

/**
 * TransportPort answers text only; the engine's HttpPort also promises json(). One read of the body
 * feeds whichever the caller asks for — the engine never asks for both.
 */
function createTransportHttp(transport: SyncTransportPort) {
  return function transportHttp(req: { method: string; url: string; headers?: Record<string, string>; body?: string }) {
    return transport.send(req).then(function (res) {
      let body: Promise<string> | null = null;
      return {
        status: res.status,
        ok: !!res.ok,
        text: function () {
          if (body === null) body = res.text();
          return body;
        },
        json: function () {
          if (body === null) body = res.text();
          return body.then(function (text) {
            try {
              return JSON.parse(text);
            } catch (e) {
              return null;
            }
          });
        },
      };
    });
  };
}

/**
 * Build the engine's port bundle over one dependency object.
 * @param deps - platform ports resolved by the adapter.
 * @returns The `SyncPorts` object plus the tracked timer set.
 */
export function createSyncPorts(deps: SyncDeps): SyncPlatform {
  const timers = createTrackedTimers(deps);
  const storage = createStoragePort(deps);
  const idb = createIdbPort(deps);
  const transport = deps.runtimeTransport();
  const transportHttp = transport && typeof transport.send === "function" ? createTransportHttp(transport) : null;
  const http: HttpPort =
    transportHttp !== null
      ? function (url: string, init?: HttpInit) {
          const i = init || {};
          return transportHttp({ method: i.method || "GET", url: url, headers: i.headers, body: i.body });
        }
      : function (url: string, init?: HttpInit) {
          return deps.fetchRaw(url, init || {});
        };
  return {
    timers: timers,
    ports: {
      storage: storage,
      http: http,
      timers: timers.port,
      now: deps.now,
      random: deps.random,
      token: deps.token,
      idb: idb,
      dispatch: deps.dispatch,
      reloadPage: deps.reloadPage,
      saveText: deps.saveText,
      toast: deps.toast,
      providerMerge: deps.providerMerge,
      providers: deps.providers,
      costUi: deps.costUi,
      realtime: deps.realtime,
      charMerge: deps.charMerge,
      character: deps.character,
      sessions: deps.sessions,
    },
  };
}
