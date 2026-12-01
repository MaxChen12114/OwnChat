/**
 * The sync slice's explicit dependency surface: every platform capability and every sibling service
 * the cloud engine reads, in one object with late-bound methods.
 *
 * Why this file exists: `tooling/l0/wiring/sync.js` used to be a 574-line adapter that also owned the
 * localStorage port, the IndexedDB port, the tracked timers, the transport-to-HttpPort shim, the file
 * save exit, the same-tab storage monkey-patch, the window event subscription, the desktop-shell
 * flush listener and the 56-member `syncSvc` literal. The ports are services/data/sync/platform.ts,
 * the subscriptions are patch.ts, the literal is product.ts — and this resolver is the one file that
 * names a page global; `test/sync-deps-gate.test.mjs` keeps it that way.
 *
 * Late binding is load-bearing: `authSvc`, `feedbackSvc`, `characterSvc`, `sessionStoreSvc` and the
 * provider registry all mount around this script, and the two lazily-created facades (`dbSvc` picks
 * its adapter after boot) must be read per call. Every member is therefore a method, never a value.
 * @module services/data/sync/deps
 */
import type {
  CharMergePort,
  CharacterPort,
  CostUiPort,
  HttpInit,
  HttpResponse,
  Json,
  ProviderMergePort,
  ProvidersPort,
  RealtimePort,
  SessionsPort,
} from "../sync";

/** The runtime context the plugin receives; only `get` is read (transport). */
export interface SyncRuntimePort {
  get(name: string): unknown;
}

/** `ctx.get("transport")`, narrowed to the one method this engine uses. */
export interface SyncTransportResponse {
  status: number;
  ok?: boolean;
  text(): Promise<string>;
}

export interface SyncTransportPort {
  send(req: { method: string; url: string; headers?: Record<string, string>; body?: string }): Promise<SyncTransportResponse>;
}

/** `window.localStorage` read late (private mode can refuse the property itself). */
export interface SyncStorageHost {
  readonly length: number;
  key(index: number): string | null;
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Everything the sync product reads off the page in one object. */
export interface SyncDeps {
  runtimeTransport(): SyncTransportPort | null;
  storageHost(): SyncStorageHost | null;
  indexedDb(): IDBFactory | null;
  timerSet(fn: () => void, ms: number): unknown;
  timerClear(handle: unknown): void;
  fetchRaw(url: string, init?: HttpInit): Promise<HttpResponse>;
  now(): number;
  random(): number;
  /** Bearer token of the signed-in user; empty string when signed out. */
  token(): string;
  dispatch(name: string, detail: unknown): void;
  reloadPage(): void;
  saveText(text: string, name: string): Promise<Json>;
  toast(message: string): void;
  providerMerge(): ProviderMergePort | null;
  providers(): ProvidersPort | null;
  costUi(): CostUiPort | null;
  realtime(): RealtimePort | null;
  charMerge(): CharMergePort | null;
  character(): CharacterPort | null;
  sessions(): SessionsPort | null;
  /** Monkey-patch `Storage.prototype` for same-tab writes; returns the restore. */
  installStoragePatch(onWrite: (key: string) => void, onRemove: (key: string) => void): () => void;
  /** The cross-tab `storage` event; returns the unsubscribe. */
  onStorageEvent(fn: (key: string | null) => void): () => void;
  /** The desktop shell's `app-flush-now`; returns the unsubscribe. */
  onAppFlush(fn: () => void): () => void;
  /** FileReader.readAsText over one picked file. */
  fileText(file: unknown): Promise<string>;
}

/** A record value; page globals are narrowed without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  try {
    return typeof Reflect.get(value, "then") === "function";
  } catch (e) {
    return false;
  }
}

/** `{ send(...) }` — the runtime transport plugin. */
function isTransport(value: unknown): value is SyncTransportPort {
  return isRecord(value) && typeof value["send"] === "function";
}

/** `{ mergeProviders, mergeImageChannels }` — services/model-router/provider-merge.ts. */
function isProviderMerge(value: unknown): value is ProviderMergePort {
  return (
    isRecord(value) &&
    typeof value["mergeProviders"] === "function" &&
    typeof value["mergeImageChannels"] === "function"
  );
}

/** `{ mergeCharsState }` — services/sync/char-sync-merge.ts. */
function isCharMerge(value: unknown): value is CharMergePort {
  return isRecord(value) && typeof value["mergeCharsState"] === "function";
}

/** `{ saveTextFile }` — services/platform/save-file.ts (desktop/mobile shell only). */
interface SaveFileShell {
  saveTextFile(text: string, name: string): Promise<Json>;
}

function isSaveFileShell(value: unknown): value is SaveFileShell {
  return isRecord(value) && typeof value["saveTextFile"] === "function";
}

/** `{ listen }` — the Tauri bridge slice the flush hook needs. */
interface TauriListenPort {
  listen(event: string, fn: () => void): unknown;
}

function isTauriListen(value: unknown): value is TauriListenPort {
  return isRecord(value) && typeof value["listen"] === "function";
}

/**
 * Resolve the sync dependency object.
 * @param runtime - the plugin context (or a `{ get }` stand-in on the plain-script path).
 * @returns The dependency object the wiring hands to the product factory.
 */
export function resolveSyncDeps(runtime: SyncRuntimePort): SyncDeps {
  function transport(): SyncTransportPort | null {
    const raw = runtime && typeof runtime.get === "function" ? runtime.get("transport") : null;
    return isTransport(raw) ? raw : null;
  }

  function token(): string {
    try {
      const auth = window.hostApi.service("authSvc");
      if (!auth || typeof auth.getToken !== "function") return "";
      return auth.getToken() || "";
    } catch (e) {
      return "";
    }
  }

  function saveText(text: string, name: string): Promise<Json> {
    const shell: unknown = window.hostApi.service("saveFileSvc");
    // The desktop/mobile shell writes the file itself: an Android WebView ignores <a download>,
    // so the browser path silently did nothing there.
    if (isSaveFileShell(shell)) {
      return shell.saveTextFile(text, name).then(
        function (r) {
          return r || { ok: false };
        },
        function (e) {
          return { ok: false, error: String((e && e.message) || e) };
        },
      );
    }
    try {
      const file = new Blob([text], { type: "application/json" });
      const url = URL.createObjectURL(file);
      const a = document.createElement("a");
      a.href = url;
      a.download = name;
      a.click();
      window.setTimeout(function () {
        URL.revokeObjectURL(url);
      }, 1000);
      return Promise.resolve({ ok: true, mode: "browser", filename: name });
    } catch (e) {
      return Promise.resolve({ ok: false, error: String((e && e.message) || e) });
    }
  }

  return {
    runtimeTransport: transport,
    storageHost() {
      try {
        return window.localStorage;
      } catch (e) {
        return null;
      }
    },
    indexedDb() {
      try {
        return typeof indexedDB === "undefined" ? null : indexedDB;
      } catch (e) {
        return null;
      }
    },
    timerSet(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    timerClear(handle: unknown) {
      // Reflect.apply keeps a non-number handle (the test harness and some shells hand back an
      // object) without an assertion; the old `window.clearTimeout(handle)` accepted anything.
      Reflect.apply(window.clearTimeout, window, [handle]);
    },
    fetchRaw(url: string, init?: HttpInit) {
      return window.fetch(url, init);
    },
    now() {
      return Date.now();
    },
    random() {
      return Math.random();
    },
    token: token,
    dispatch(name: string, detail: unknown) {
      try {
        window.dispatchEvent(new CustomEvent(name, { detail: detail || {} }));
      } catch (e) {
        // no listener, no harm
      }
    },
    reloadPage() {
      try {
        window.location.reload();
      } catch (e) {
        // nothing else to try
      }
    },
    saveText: saveText,
    toast(message: string) {
      try {
        const feedback = window.hostApi.service("feedbackSvc");
        if (feedback && feedback.toast) feedback.toast(message, 2600);
      } catch (e) {
        // feedback is a nicety
      }
    },
    providerMerge() {
      const raw: unknown = window.hostApi.get("providerMerge");
      return isProviderMerge(raw) ? raw : null;
    },
    providers() {
      const raw: unknown = window.hostApi.service("providersSvc");
      if (!isRecord(raw)) return null;
      const republish = raw["republish"];
      const mergePublic = raw["mergePublic"];
      return {
        // Forward with the registry as receiver: the engine calls both through typeof guards, so a
        // missing member is a no-op here rather than a null registry that would skip the present one.
        republish() {
          if (typeof republish === "function") republish.call(raw);
        },
        mergePublic() {
          if (typeof mergePublic === "function") mergePublic.call(raw);
        },
      };
    },
    costUi() {
      const api = window.hostApi;
      const raw: unknown = api && api.cost ? api.cost : null;
      if (!isRecord(raw)) return null;
      const refreshTopbar = raw["refreshTopbar"];
      const refreshSettings = raw["refreshSettings"];
      return {
        refreshTopbar() {
          if (typeof refreshTopbar === "function") refreshTopbar.call(raw);
        },
        refreshSettings() {
          if (typeof refreshSettings === "function") refreshSettings.call(raw);
        },
      };
    },
    realtime() {
      const raw: unknown = window.hostApi.service("chatRealtimeSvc");
      if (!isRecord(raw)) return null;
      const isRunning = raw["isRunning"];
      const status = raw["status"];
      const catchUp = raw["catchUp"];
      return {
        isRunning() {
          return typeof isRunning === "function" ? !!isRunning.call(raw) : false;
        },
        status() {
          if (typeof status !== "function") return null;
          const out: unknown = status.call(raw);
          return isRecord(out) ? out : null;
        },
        catchUp(opts: { force: boolean }) {
          if (typeof catchUp !== "function") return Promise.resolve(null);
          return Promise.resolve(catchUp.call(raw, opts));
        },
      };
    },
    charMerge() {
      const raw: unknown = window.hostApi.service("charSyncMerge");
      return isCharMerge(raw) ? raw : null;
    },
    character() {
      const raw: unknown = window.hostApi.service("characterSvc");
      if (!isRecord(raw)) return null;
      const reload = raw["reload"];
      if (typeof reload !== "function") return null;
      return {
        reload() {
          return Promise.resolve(reload.call(raw));
        },
      };
    },
    sessions() {
      const raw: unknown = window.hostApi.service("sessionStoreSvc");
      if (!isRecord(raw)) return null;
      const applyRemote = raw["applyRemote"];
      if (typeof applyRemote !== "function") return null;
      return {
        applyRemote(sessions: Record<string, unknown>, opts?: { source?: string }) {
          applyRemote.call(raw, sessions, opts);
        },
      };
    },
    installStoragePatch(onWrite: (key: string) => void, onRemove: (key: string) => void) {
      let realSetItem: ((key: string, value: string) => void) | null = null;
      let realRemoveItem: ((key: string) => void) | null = null;
      try {
        realSetItem = Storage.prototype.setItem;
        realRemoveItem = Storage.prototype.removeItem;
        Storage.prototype.setItem = function (key: string, value: string): void {
          if (realSetItem) realSetItem.call(this, key, value);
          if (this === window.localStorage) onWrite(String(key));
        };
        Storage.prototype.removeItem = function (key: string): void {
          if (realRemoveItem) realRemoveItem.call(this, key);
          if (this === window.localStorage) onRemove(String(key));
        };
      } catch (e) {
        // a frozen Storage prototype leaves the cross-tab path working; same-tab auto-sync degrades
      }
      return function () {
        if (realSetItem) {
          try {
            Storage.prototype.setItem = realSetItem;
          } catch (e) {
            // frozen again
          }
        }
        if (realRemoveItem) {
          try {
            Storage.prototype.removeItem = realRemoveItem;
          } catch (e) {
            // frozen again
          }
        }
      };
    },
    onStorageEvent(fn: (key: string | null) => void) {
      const handler = function (e: StorageEvent): void {
        fn(e ? e.key : null);
      };
      try {
        window.addEventListener("storage", handler);
      } catch (e) {
        return function () {};
      }
      return function () {
        try {
          window.removeEventListener("storage", handler);
        } catch (e) {
          // target gone
        }
      };
    },
    onAppFlush(fn: () => void) {
      let unlisten: (() => void) | null = null;
      try {
        const tauri: unknown = window.hostApi.service("tauriSvc");
        if (isTauriListen(tauri)) {
          const ret: unknown = tauri.listen("app-flush-now", function () {
            fn();
          });
          // Tauri v2 resolves an unlisten function; an older bridge may return null.
          if (isThenable(ret)) {
            ret.then(
              function (resolved: unknown) {
                if (typeof resolved === "function") {
                  unlisten = function () {
                    resolved.call(null);
                  };
                }
              },
              function () {},
            );
          }
        }
      } catch (e) {
        // plain web: the event never fires
      }
      return function () {
        if (unlisten) {
          try {
            unlisten();
          } catch (e) {
            // shell already closed
          }
          unlisten = null;
        }
      };
    },
    fileText(file: unknown) {
      return new Promise<string>(function (resolve, reject) {
        const reader = typeof FileReader === "undefined" ? null : new FileReader();
        if (!reader) {
          reject(new Error("FileReader unavailable"));
          return;
        }
        reader.onload = function () {
          resolve(String(reader.result));
        };
        reader.onerror = function () {
          reject(reader.error);
        };
        if (file instanceof Blob) {
          reader.readAsText(file);
          return;
        }
        reject(new Error("不是文件"));
      });
    },
  };
}
