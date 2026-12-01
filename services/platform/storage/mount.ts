/**
 * The `storageSvc` mount: pick the adapter (shell KV or localStorage), build the extra namespaces,
 * register the flush listeners, bridge the shell's `app-flush-now`, and expose the same six-member
 * surface the old wiring published.
 *
 * Why a factory: the adapter choice and the listener bookkeeping are page wiring, not KV semantics.
 * The queue/mirror engine stays in `services/platform/storage.ts`; this module turns it into the
 * one global the page keeps as `window.storageSvc`, and every platform handle arrives through
 * {@link StorageDeps}.
 *
 * The eager `kv.ready.catch(...)` is deliberate: an unobserved rejection is console noise, while
 * `status()` carries the reason and every real consumer awaits `ready` (which still rejects).
 * @module services/platform/storage/mount
 */
import { createKvStorage, createLocalStorageKv } from "../storage";
import type { FlushReport, KvIo, KvStorage, KvStatus, LocalStorageLike } from "../storage";
import type { ListenerTarget, StorageDeps, StorageShell } from "./deps";

/** The public object the page reads as `storageSvc`; the exact nine members the old global had. */
export interface StorageService {
  readonly v: 1;
  readonly adapter: string;
  /** The hot-window engine the old global exposed as `.kv` (consumers read/write through it). */
  readonly kv: KvStorage;
  /** Resolves once the preload is in the mirror; rejects when the preload failed. */
  readonly ready: Promise<KvStorage>;
  /** Flush every namespace, not just the hot one. */
  flushAll(): Promise<unknown[]>;
  /** A named sibling namespace sharing the shell transport (or its own localStorage prefix). */
  namespaces(name: string): KvStorage;
  /** The engine status with the extra-namespace count appended. */
  status(): StorageServiceStatus;
  flush(): Promise<FlushReport>;
  dispose(): void;
}

/** The status payload with the extra-namespace count appended, like the old object. */
export interface StorageServiceStatus extends KvStatus {
  namespaces: number;
}

/** One registered listener, kept so `dispose()` can unhook it. */
type ListenerRec = [ListenerTarget, string, () => void];

/**
 * Build the service on top of the deps object. Nothing is assigned to the global here; the adapter
 * keeps the `if (window.storageSvc) return` guard and the publication.
 * @param deps - platform handles resolved by the adapter.
 */
export function createStorageService(deps: StorageDeps): StorageService {
  const NS = "ownchat";
  const shell: StorageShell | null = deps.shell();

  function invoke(cmd: string, args?: unknown): Promise<unknown> {
    if (!shell) return Promise.reject(new Error("Tauri shell is not available"));
    return shell.invoke(cmd, args);
  }

  function nativeIo(namespace: string): KvIo {
    return {
      load() {
        return invoke("kv_list", { namespace: namespace }).then(function (rows) {
          if (!Array.isArray(rows)) return [];
          const out: [string, string][] = [];
          for (let i = 0; i < rows.length; i++) {
            const r = rows[i];
            if (!r) continue;
            out.push([String(r.key), String(r.value)]);
          }
          return out;
        });
      },
      write(key: string, value: string) {
        return invoke("kv_set", { namespace: namespace, key: key, value: value }).then(function () {});
      },
      remove(key: string) {
        return invoke("kv_delete", { namespace: namespace, key: key }).then(function () {});
      },
    };
  }

  const lsStore: LocalStorageLike = {
    get length() {
      try { return deps.localStorage.length; } catch (e) { return 0; }
    },
    key(i: number) {
      try { return deps.localStorage.key(i); } catch (e) { return null; }
    },
    getItem(k: string) {
      try { return deps.localStorage.getItem(k); } catch (e) { return null; }
    },
    setItem(k: string, v: string) {
      deps.localStorage.setItem(k, v);
    },
    removeItem(k: string) {
      deps.localStorage.removeItem(k);
    },
  };

  let kv: KvStorage;
  if (shell) {
    kv = createKvStorage(nativeIo(NS), { namespace: NS, adapter: "native", flushDelayMs: 0 });
  } else {
    kv = createLocalStorageKv(lsStore, { namespace: NS, adapter: "localStorage" });
  }
  // An unobserved rejection is noise in the console; status() carries the reason and every real
  // consumer awaits `ready` (which still rejects for them).
  try {
    kv.ready.catch(function () {});
  } catch (e) { swallow("platform.storage.mount", e); }

  // Extra namespaces (host settings, future domains) share the shell transport but keep their own
  // mirror and queue, so a slow namespace cannot block the hot one.
  const extra: Record<string, KvStorage> = {};
  function namespaces(name: string): KvStorage {
    const key = String(name || "");
    if (!key) throw new Error("storageSvc.namespaces: name is required");
    if (extra[key]) return extra[key];
    if (!shell) {
      const local = createLocalStorageKv(lsStore, { namespace: key, adapter: "localStorage" });
      try { local.ready.catch(function () {}); } catch (e) { swallow("platform.storage.mount", e); }
      extra[key] = local;
      return local;
    }
    const port = createKvStorage(nativeIo(key), { namespace: key, adapter: "native", flushDelayMs: 0 });
    try { port.ready.catch(function () {}); } catch (e) { swallow("platform.storage.mount", e); }
    extra[key] = port;
    return port;
  }

  const listeners: ListenerRec[] = [];
  function on(target: ListenerTarget | null, event: string, fn: () => void): void {
    if (!target || typeof target.addEventListener !== "function") return;
    target.addEventListener(event, fn);
    listeners.push([target, event, fn]);
  }
  function flushNow(): void {
    // Fire-and-forget on purpose: a pagehide handler cannot await anything.
    void kv.flush();
    for (const key in extra) {
      if (Object.prototype.hasOwnProperty.call(extra, key)) void extra[key].flush();
    }
  }
  on(deps.page, "pagehide", flushNow);
  on(deps.page, "beforeunload", flushNow);
  const doc = deps.document;
  if (doc && typeof doc.addEventListener === "function") {
    on(doc, "visibilitychange", function () {
      if (doc.visibilityState === "hidden") flushNow();
    });
  }
  // Shell quit path: the tray already emits this before exit(0) so chat sync can push; flush here too,
  // otherwise the last keystrokes of host settings would miss the 0ms timer window.
  let unlisten: unknown = null;
  if (shell && typeof shell.listen === "function") {
    try {
      unlisten = shell.listen("app-flush-now", flushNow);
    } catch (e) {
      unlisten = null;
    }
  }

  const service: StorageService = {
    v: 1,
    adapter: shell ? "native" : "localStorage",
    kv: kv,
    ready: kv.ready,
    status() {
      const out: StorageServiceStatus = Object.assign({}, kv.status(), { namespaces: Object.keys(extra).length });
      return out;
    },
    flush() {
      return kv.flush();
    },
    flushAll() {
      const work: Promise<unknown>[] = [kv.flush()];
      for (const key in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, key)) work.push(extra[key].flush());
      }
      return Promise.all(work);
    },
    namespaces: namespaces,
    dispose() {
      for (let i = 0; i < listeners.length; i++) {
        const l = listeners[i];
        try { if (l[0].removeEventListener) l[0].removeEventListener(l[1], l[2]); } catch (e) { swallow("platform.storage.mount", e); }
      }
      listeners.length = 0;
      if (unlisten) {
        try {
          Promise.resolve(unlisten).then(function (fn: unknown) {
            if (typeof fn === "function") fn();
          }, function () {});
        } catch (e) { swallow("platform.storage.mount", e); }
        unlisten = null;
      }
      kv.dispose();
      for (const key in extra) {
        if (Object.prototype.hasOwnProperty.call(extra, key)) extra[key].dispose();
      }
    },
  };
  return service;
}
