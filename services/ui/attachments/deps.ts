/**
 * The attachments slice's dependency surface: the one file allowed to read `window.<service>`,
 * `indexedDB` and the document root.
 *
 * Why this seam exists: tooling/l0/wiring/attachments.js used to own the SQLite store, the legacy
 * IndexedDB import, the lightbox gestures, the chips/cards and the pending strip in one 963-line
 * closure, reaching for `window.dbSvc`, `window.escapeSvc`, `window.saveFileSvc`,
 * `window.feedbackSvc` and `window.appSvc` where they were used. The factories under this
 * directory now receive this object; {@link resolveAttachDeps} is called once by the adapter.
 *
 * Why the service members are getters: `dbSvc` exists before this script (storage block), but
 * `appSvc` mounts later, `saveFileSvc` only in the desktop shell, and `feedbackSvc` after the
 * feedback bundle. A snapshot would freeze `undefined` into the renderer for the whole session.
 * @module services/ui/attachments/deps
 */
import type { EscapeApi } from "../../../lib/escape";
import type { FeedbackApi } from "../../ui/feedback";
import type { DbPort } from "../../../core/db";
import { warn } from "./values";

/** The IndexedDB factory narrowed to the three calls the legacy adapter makes. */
export interface AttachIdb {
  open(name: string, version: number): IDBOpenDBRequest;
  /** null when this host has no `deleteDatabase` (the migration then keeps the marker for retry). */
  deleteDatabase(name: string): IDBOpenDBRequest | null;
  /** Whether the factory exposes `databases` — the signal that the one-time orphan sweep is safe. */
  hasDatabases(): boolean;
}

/** The desktop shell's file exit (`save-file.js`), as the lightbox download uses it. */
export interface AttachSaveFile {
  isTauri(): boolean;
  saveBinaryFile?(src: string, name: string): Promise<{ ok?: boolean; path?: string; filename?: string; error?: string }>;
}

/** DOM access; the adapter binds these to the real document. */
export interface AttachDom {
  readonly doc: Document;
  body(): HTMLElement;
  head(): HTMLElement | null;
  root(): HTMLElement;
  byId(id: string): HTMLElement | null;
  q<T extends Element = HTMLElement>(selector: string): T | null;
  make<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K];
  /** Narrow an `unknown` node (cursor keys, slot hits) to an element without `instanceof`. */
  of(value: unknown): HTMLElement | null;
}

/** Storage and window plumbing the storage adapter needs. */
export interface AttachStoragePorts {
  get(key: string): string | null;
}

export interface AttachWin {
  now(): number;
  later(fn: () => void, ms: number): unknown;
  openUrl(url: string, target: string): void;
  objectUrl(blob: Blob): string;
  revokeUrl(url: string): void;
}

/** Sibling services; every member is a live read. */
export interface AttachServices {
  readonly escape: EscapeApi | null;
  readonly feedback: FeedbackApi | null;
  readonly saveFile: AttachSaveFile | null;
  /** The unified DbPort, or null before the facade/adapters are up. */
  db(): DbPort | null;
  /** `appSvc.getAllSessionMessages()` (hot window + cold projection), undefined when absent. */
  allSessionMessages(): unknown;
  /** `appSvc.getSessionMessages()`, undefined when absent. */
  sessionMessages(): unknown;
}

export interface AttachDeps {
  readonly dom: AttachDom;
  readonly storage: AttachStoragePorts;
  readonly win: AttachWin;
  readonly services: AttachServices;
  /** The IndexedDB factory, or null in a host without one. */
  idb(): AttachIdb | null;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
}

/** Cross-factory calls, filled by the host once both halves exist. */
export interface AttachLate {
  openLightbox?(src: string, name: string, list: Array<{ src: string; name: string }> | null, index: number): void;
}

function isDbPort(value: unknown): value is DbPort {
  if (!value || typeof value !== "object") return false;
  if (!("exec" in value) || typeof value.exec !== "function") return false;
  return "transaction" in value && typeof value.transaction === "function";
}

function dbPort(): DbPort | null {
  const svc: unknown = window.hostApi.service("dbSvc");
  if (!svc || typeof svc !== "object" || !("get" in svc) || typeof svc.get !== "function") return null;
  try {
    const port: unknown = svc.get.call(svc);
    return isDbPort(port) ? port : null;
  } catch (e) {
    warn("DbPort 不可用，本次回退 IndexedDB", e);
    return null;
  }
}

/** `appSvc` mounts after this script, and the two read-back members are optional on it. */
function appAllSessionMessages(): unknown {
  const app: unknown = window.hostApi.service("appSvc");
  if (!app || typeof app !== "object" || !("getAllSessionMessages" in app)) return undefined;
  const fn = app.getAllSessionMessages;
  if (typeof fn !== "function") return undefined;
  try {
    return fn.call(app);
  } catch (e) {
    return undefined;
  }
}

function appSessionMessages(): unknown {
  const app: unknown = window.hostApi.service("appSvc");
  if (!app || typeof app !== "object" || !("getSessionMessages" in app)) return undefined;
  const fn = app.getSessionMessages;
  if (typeof fn !== "function") return undefined;
  try {
    return fn.call(app);
  } catch (e) {
    return undefined;
  }
}

function idb(): AttachIdb | null {
  const factory: unknown = globalThis.indexedDB;
  if (!factory || typeof factory !== "object") return null;
  if (!("open" in factory) || typeof factory.open !== "function") return null;
  const openFn = factory.open;
  return {
    open(name: string, version: number) {
      return openFn.call(factory, name, version);
    },
    deleteDatabase(name: string) {
      if (!("deleteDatabase" in factory) || typeof factory.deleteDatabase !== "function") return null;
      return factory.deleteDatabase.call(factory, name);
    },
    hasDatabases() {
      return "databases" in factory && typeof factory.databases === "function";
    },
  };
}

/** Duck-typed element check: `instanceof` is a ReferenceError in the headless test realms. */
function isElement(value: unknown): value is HTMLElement {
  if (!value || typeof value !== "object") return false;
  if (!("style" in value) || !("addEventListener" in value)) return false;
  return typeof value.addEventListener === "function";
}

function dom(): AttachDom {
  return {
    doc: document,
    body() {
      return document.body;
    },
    head() {
      return document.head;
    },
    root() {
      return document.documentElement;
    },
    byId(id: string) {
      return document.getElementById(id);
    },
    q<T extends Element = HTMLElement>(selector: string) {
      return document.querySelector<T>(selector);
    },
    make<K extends keyof HTMLElementTagNameMap>(tag: K) {
      return document.createElement<K>(tag);
    },
    of(value: unknown) {
      return isElement(value) ? value : null;
    },
  };
}

function services(): AttachServices {
  return {
    get escape() {
      return window.hostApi.service("escapeSvc") || null;
    },
    get feedback() {
      return window.hostApi.service("feedbackSvc") || null;
    },
    get saveFile() {
      return window.hostApi.service("saveFileSvc") || null;
    },
    db: dbPort,
    allSessionMessages: appAllSessionMessages,
    sessionMessages: appSessionMessages,
  };
}

function win(): AttachWin {
  return {
    now() {
      return Date.now();
    },
    later(fn, ms) {
      return setTimeout(fn, ms);
    },
    openUrl(url, target) {
      window.open(url, target);
    },
    objectUrl(blob) {
      return URL.createObjectURL(blob);
    },
    revokeUrl(url) {
      URL.revokeObjectURL(url);
    },
  };
}

/**
 * Build the dependency object. This is the only place in the attachments slice that reads a
 * `window.<name>` service, the document root or the IndexedDB factory.
 * @returns The resolved dependencies for `initAttachments`.
 */
export function resolveAttachDeps(): AttachDeps {
  return {
    dom: dom(),
    storage: {
      get(key: string) {
        try {
          return localStorage.getItem(key);
        } catch (e) {
          return null;
        }
      },
    },
    win: win(),
    services: services(),
    idb: idb,
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) {
        // a page without the engine shows the key instead of a blank chip
      }
      return key;
    },
  };
}
