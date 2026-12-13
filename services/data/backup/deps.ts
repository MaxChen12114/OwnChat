/**
 * The backup slice's explicit dependency surface: the SQLite facade, the on-demand ZIP cores, the
 * binary exit (Tauri command or Blob download) and the settings-card platform calls.
 *
 * Why this file exists: `tooling/l0/wiring/backup.js` used to contain the export/import facade *and*
 * the settings card, reaching for the db/tauri/feedback facades, the slot registry, the i18n
 * contract, `document` and `localStorage` in place. The facade and the card are typed factories now
 * (services/data/backup/facade.ts and card.ts); this resolver is the one reader, and
 * `test/backup-deps-gate.test.mjs` keeps it that way.
 *
 * Late binding is load-bearing here too: `dbSvc` picks its adapter after boot, `sessionEventsSvc`
 * is loaded separately, and the ZIP cores are fetched only when a user exports or imports. Every
 * member is therefore a method, never a captured value.
 * @module services/data/backup/deps
 */
import type { DbPort } from "../../../core/db";
import type { I18nApi } from "../../../lib/i18n";
import type { BackupSessionEventsPort } from "../backup";

/** One card/control element: `HTMLElement` plus the members the backup UI sets directly. */
export interface BackupEl extends HTMLElement {
  disabled?: boolean;
  checked?: boolean;
  value?: string;
  files?: FileList | null;
}

/** The document half of the seam. */
export interface BackupDom {
  /** The document, or null in a headless harness that only exercises the service. */
  doc(): Document | null;
  byId(id: string): BackupEl | null;
  make(tag: string): BackupEl;
  head(): HTMLElement | null;
  body(): HTMLElement | null;
  on(el: BackupEl, type: string, listener: () => void): void;
}

/** What the settings card and the facade read off the toast/dialog service. */
export interface BackupFeedbackPort {
  toast?(message: unknown, opts?: unknown): unknown;
  confirm?(opts?: unknown): Promise<boolean>;
  alert?(opts?: unknown): Promise<void>;
}

/** One `<script>` load, cached by URL for the lifetime of this dependency object. */
type ScriptLoader = (src: string) => Promise<void>;

/**
 * The whole dependency object. Read members are getters on the resolver side, methods here: a
 * facade that wants the database calls `deps.db()` at export time, exactly like the old `db()`
 * helper did.
 */
export interface BackupDeps {
  readonly dom: BackupDom;
  /** The one HTML escaper (lib/escape.ts); a missing escaper throws here, as before. */
  readonly escapeSvc: { esc(value: unknown): string };
  /** Catalog access through the hostApi contract; null only in a harness without hostApi. */
  i18n(): I18nApi | null;
  db(): DbPort;
  sessionEvents(): BackupSessionEventsPort | null;
  toast(message: unknown, type?: string): void;
  feedbackConfirm(opts: Record<string, unknown>): Promise<boolean> | null;
  feedbackAlert(opts: Record<string, unknown>): Promise<void> | null;
  confirm(message: string): boolean;
  alert(message: string): void;
  reload(): void;
  /** Tauri's binary writer, or null in a browser build. */
  tauriInvoke(): ((command: string, args?: Record<string, unknown>) => Promise<unknown>) | null;
  /** `dbWire.bytesToBase64` when that emit product is present; null falls back to the local copy. */
  dbWireBase64(bytes: Uint8Array): string | null;
  btoa(value: string): string;
  createBlob(bytes: Uint8Array): Blob;
  createObjectURL(blob: Blob): string;
  revokeObjectURL(url: string): void;
  /** Dispatch the synthetic click on the download anchor. */
  clickAnchor(anchor: HTMLElement): void;
  fileReader(): FileReader | null;
  setTimeout(fn: () => void, ms: number): number;
  /** Wall clock for the archive's `createdAt` / filename. */
  now(): number;
  storageRemove(key: string): void;
  slotPick(id: string): HTMLElement | null;
  slotClaim(cardId: string, slotId: string): void;
  /** Load `/shared/lib/zip-read.js` / `zip-write.js` once and return the global they publish. */
  ensureGlobal(name: string, src: string): Promise<unknown>;
}

/** A record value; used to read globals and JSON-ish option bags without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `window[name]` for the two lazily-loaded ZIP globals. */
function readGlobal(name: string): unknown {
  const bag: unknown = window;
  if (!isRecord(bag)) return undefined;
  return bag[name];
}

/** `slotRegistry.pick` narrowed to an element. */
function elOf(value: unknown): HTMLElement | null {
  return value instanceof HTMLElement ? value : null;
}

/** The toast/dialog facade is read through `typeof member === "function"`, exactly as before. */
function isFeedbackPort(value: unknown): value is BackupFeedbackPort {
  return isRecord(value);
}

/** `window.dbSvc` is declared as a facade slice that omits `get`; the backup path needs it. */
interface DbSvcWithGet {
  get(): DbPort;
}

function isDbSvcWithGet(value: unknown): value is DbSvcWithGet {
  return isRecord(value) && typeof value["get"] === "function";
}

/**
 * Resolve the backup dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the backup product factory.
 */
export function resolveBackupDeps(): BackupDeps {
  const loaders: Record<string, Promise<void>> = {};

  const loadScriptOnce: ScriptLoader = function (src: string): Promise<void> {
    if (loaders[src]) return loaders[src];
    loaders[src] = new Promise<void>(function (resolve, reject) {
      const doc = typeof document === "undefined" ? null : document;
      if (!doc) {
        reject(new Error("无法加载 " + src + "：当前环境没有 document"));
        return;
      }
      const el = doc.createElement("script");
      el.src = src;
      // 2026-12-07：按需加载的产物（zip-read / zip-write）已改为 ESM 形态，顶层带 `export`。
      // 经典 <script> 遇到 export 直接 SyntaxError（实测：备份导出会整体失效）。
      // 统一按 module 加载：ESM 产物必须如此；经典 IIFE 产物作为 module 执行同样合法
      // （无 export、window 赋值照旧），所以这里不需要按 URL 分流。
      el.type = "module";
      el.onload = function () {
        resolve();
      };
      el.onerror = function () {
        delete loaders[src];
        reject(new Error("加载失败：" + src));
      };
      (doc.head || doc.documentElement).appendChild(el);
    });
    return loaders[src];
  };

  function ensureGlobal(name: string, src: string): Promise<unknown> {
    const existing = readGlobal(name);
    if (existing) return Promise.resolve(existing);
    return loadScriptOnce(src).then(function () {
      const loaded = readGlobal(name);
      if (!loaded) throw new Error(src + " 已加载但没有暴露 " + name);
      return loaded;
    });
  }

  const dom: BackupDom = {
    doc() {
      return typeof document === "undefined" ? null : document;
    },
    byId(id: string) {
      try {
        const doc = typeof document === "undefined" ? null : document;
        return doc ? elOf(doc.getElementById(id)) : null;
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    head() {
      return document.head || null;
    },
    body() {
      return document.body || null;
    },
    on(el: BackupEl, type: string, listener: () => void) {
      el.addEventListener(type, listener);
    },
  };

  function feedback(): BackupFeedbackPort | null {
    const raw: unknown = window.hostApi.service("feedbackSvc");
    return isFeedbackPort(raw) ? raw : null;
  }

  return {
    dom: dom,
    // 2026-12-07 回退：曾尝试直接 import createEscape()，但 services/** 产物是经典脚本
    // （IIFE），emit 会把值导入原样带进拼接结果，导致产物语法错误。运行期仍走注册表。
    get escapeSvc() {
      return window.hostApi.service("escapeSvc");
    },
    i18n() {
      try {
        return window.hostApi && window.hostApi.get ? window.hostApi.get("i18n") : null;
      } catch (e) {
        return null;
      }
    },
    db() {
      const svc: unknown = window.hostApi.service("dbSvc");
      if (!isDbSvcWithGet(svc)) throw new Error("backup: dbSvc 未加载");
      return svc.get();
    },
    sessionEvents() {
      return window.hostApi.service("sessionEventsSvc") || null;
    },
    toast(message: unknown, type?: string) {
      try {
        const fb = feedback();
        if (fb && typeof fb.toast === "function") fb.toast(String(message), { type: type || "info", ms: 6000 });
      } catch (e) {
        // a missing toast must not break the operation
      }
    },
    feedbackConfirm(opts: Record<string, unknown>) {
      try {
        const fb = feedback();
        if (fb && typeof fb.confirm === "function") return fb.confirm(opts);
      } catch (e) {
        // fall through to the native confirm
      }
      return null;
    },
    feedbackAlert(opts: Record<string, unknown>) {
      try {
        const fb = feedback();
        if (fb && typeof fb.alert === "function") return fb.alert(opts);
      } catch (e) {
        // fall through to the native alert
      }
      return null;
    },
    confirm(message: string) {
      return !!window.confirm(message);
    },
    alert(message: string) {
      try {
        window.alert(message);
      } catch (e) {
        // a blocked dialog must not break the caller
      }
    },
    reload() {
      try {
        window.location.reload();
      } catch (e) {
        // sandboxed frames refuse the reload; the status line already says "imported"
      }
    },
    tauriInvoke() {
      try {
        const tauri = window.hostApi.service("tauriSvc");
        if (tauri && typeof tauri.invokeOrNull === "function") return tauri.invokeOrNull();
      } catch (e) {
        // not the desktop shell
      }
      return null;
    },
    dbWireBase64(bytes: Uint8Array) {
      try {
        const wire = readGlobal("dbWire");
        if (isRecord(wire) && typeof wire["bytesToBase64"] === "function") {
          const out: unknown = wire["bytesToBase64"](bytes);
          return typeof out === "string" ? out : null;
        }
      } catch (e) {
        // fall through to the local encoder
      }
      return null;
    },
    btoa(value: string) {
      return window.btoa(value);
    },
    createBlob(bytes: Uint8Array) {
      // Copy into a fresh ArrayBuffer-backed view: the Blob constructor rejects SharedArrayBuffer
      // views, and the archive bytes always come from the ZIP writer as a plain Uint8Array.
      const copy = new Uint8Array(bytes.length);
      copy.set(bytes);
      return new Blob([copy.buffer], { type: "application/zip" });
    },
    createObjectURL(blob: Blob) {
      return window.URL.createObjectURL(blob);
    },
    revokeObjectURL(url: string) {
      try {
        window.URL.revokeObjectURL(url);
      } catch (e) {
        // already revoked
      }
    },
    clickAnchor(anchor: HTMLElement) {
      anchor.dispatchEvent(new MouseEvent("click", { bubbles: true, cancelable: true, view: window }));
    },
    fileReader() {
      try {
        return typeof FileReader === "undefined" ? null : new FileReader();
      } catch (e) {
        return null;
      }
    },
    setTimeout(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    now() {
      return Date.now();
    },
    storageRemove(key: string) {
      try {
        window.localStorage.removeItem(key);
      } catch (e) {
        // private mode
      }
    },
    slotPick(id: string) {
      try {
        const registry = window.hostApi.service("slotRegistry");
        return registry && typeof registry.pick === "function" ? elOf(registry.pick(id)) : null;
      } catch (e) {
        return null;
      }
    },
    slotClaim(cardId: string, slotId: string) {
      try {
        const registry = window.hostApi.service("slotRegistry");
        if (registry && typeof registry.claim === "function") registry.claim({ cardId: cardId, slotId: slotId });
      } catch (e) {
        // the card still mounts into the slot it was given
      }
    },
    ensureGlobal: ensureGlobal,
  };
}
