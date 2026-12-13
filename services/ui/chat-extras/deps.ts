/**
 * The chat-extras slice's dependency surface: the attachment service, the feedback toast, the sync
 * conflict flow, the file/image readers and the document.
 *
 * Why this file exists: `tooling/l0/wiring/chat-extras.js` owned the composer paperclip, the file
 * reader, the image quota path and the whole sync-conflict modal, reading `attachSvc`,
 * `feedbackSvc`, `syncSvc`, `localStorage`, `FileReader`, `Image`, `alert`, `location` and `document`
 * in place. Those behaviours are typed factories under this directory now; this resolver is the only
 * reader.
 *
 * The quota rule is the one that carries history: images only, never "attachments in general" —
 * counting both made two text files silently consume two of the four image slots, which the user
 * experienced as "only two pictures allowed".
 * @module services/ui/chat-extras/deps
 */

/** One element this slice builds or binds. */
export interface ChatExtrasEl extends HTMLElement {
  value?: string;
  /** The paperclip double-wire guard. */
  __ceWired?: boolean;
  files?: FileList | null;
}

/** The attachment service half (`window.attachSvc`). */
export interface AttachPort {
  ATT_MAX_CHARS?: number;
  countImages?(): number;
  addText?(attachment: { name: string; text: string; chars: number; truncated: boolean }): void;
  addImage?(attachment: { name: string; dataUrl: string; blob: File; w: number; h: number }): void;
}

/** The feedback service half: the visible truncation notice. */
export interface FeedbackPort {
  toast?(message: string, opts?: { ms?: number }): unknown;
}

/** The sync conflict flow, narrowed to the six members the panel uses. */
export interface ConflictSyncPort {
  conflictWired(): boolean;
  markConflictWired(): void;
  hasOnStatus(): boolean;
  onStatus(listener: (status: string) => void): void;
  hasConflicts(): boolean;
  listConflicts(): unknown[];
  resolveConflict(slotKey: unknown, choice: string): void;
}

/** The whole slice's platform surface. */
export interface ChatExtrasDeps {
  readonly doc: Document;
  byId(id: string): ChatExtrasEl | null;
  make(tag: string): ChatExtrasEl;
  body(): ChatExtrasEl | null;
  /** The shared escape port (`escapeSvc.esc`). */
  esc(value: unknown): string;
  /** The attachment service, read per call (it mounts before this script but may be replaced). */
  attach(): AttachPort | null;
  feedback(): FeedbackPort | null;
  /** The sync conflict flow; null when sync.js has not mounted. */
  conflictSync(): ConflictSyncPort | null;
  /** `cfw_conv_meta_v1`, guarded. */
  convMetaRaw(): string | null;
  /** `window.alert` — the skip/error notices are deliberately blocking. */
  alert(message: string): void;
  /** `location.reload()` after the last conflict was resolved. */
  reload(): void;
  setTimeout(fn: () => void, ms: number): number;
  /** Read a picked file as text (rejects with the reader error, like the old promise). */
  readText(file: File): Promise<string>;
  /** Read a picked image as a data URL. */
  readDataUrl(file: File): Promise<string>;
  /** Decode a data URL far enough to learn its natural size; a broken image answers 0×0. */
  measureImage(dataUrl: string): Promise<{ w: number; h: number }>;
  /** `Array.prototype.slice.call(files || [])` — a FileList or an array. */
  filesOf(files: unknown): File[];
  readyState(): string;
  onDoc(type: string, listener: () => void): void;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
}

/** A handle is an element when it is a non-null object; the vm harnesses build plain objects. */
function isEl(value: unknown): value is ChatExtrasEl {
  return !!value && typeof value === "object";
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
export function chatExtrasElOf(value: unknown): ChatExtrasEl | null {
  return isEl(value) ? value : null;
}

/** `obj[name]` is callable — the predicate the loose facades are read through. */
export function hasFn(obj: unknown, name: string): boolean {
  if (!obj || typeof obj !== "object") return false;
  if (!(name in obj)) return false;
  return typeof obj[name] === "function";
}

/** `obj[name]` when present, else undefined — the dynamic read the loose facades need. */
function member(obj: unknown, name: string): unknown {
  if (!obj || typeof obj !== "object") return undefined;
  if (!(name in obj)) return undefined;
  return obj[name];
}

/** Safe read of one global. */
function safeRead(read: () => unknown): unknown {
  try {
    return read();
  } catch (e) {
    return undefined;
  }
}

/** The attachment service, narrowed to the four members this slice calls. */
function attachOf(value: unknown): AttachPort | null {
  return value && typeof value === "object" ? value : null;
}

/**
 * Resolve the slice's dependency object from the browser globals.
 * @returns The dependency object `createChatExtrasProduct` builds the product with.
 */
export function resolveChatExtrasDeps(): ChatExtrasDeps {
  return {
    get doc() {
      return window.document;
    },
    byId(id: string) {
      try {
        return chatExtrasElOf(window.document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return window.document.createElement(tag);
    },
    body() {
      return chatExtrasElOf(window.document.body);
    },
    esc(value: unknown) {
      try {
        const svc: unknown = window.hostApi.service("escapeSvc");
        if (svc && typeof svc === "object" && "esc" in svc && typeof svc.esc === "function") {
          return String(svc.esc(value));
        }
      } catch (e) { swallow("ui.chat-extras.deps", e); }
      return String(value);
    },
    attach() {
      return attachOf(safeRead(() => window.hostApi.service("attachSvc")));
    },
    feedback() {
      const raw: unknown = safeRead(() => window.hostApi.service("feedbackSvc"));
      return raw && typeof raw === "object" ? raw : null;
    },
    conflictSync() {
      const raw: unknown = safeRead(() => window.hostApi.service("syncSvc"));
      if (!raw || typeof raw !== "object") return null;
      return {
        conflictWired() {
          return !!member(raw, "__ceConflictWired");
        },
        markConflictWired() {
          // The old code set the guard on the service object itself so a second wire is a no-op.
          Object.assign(raw, { __ceConflictWired: true });
        },
        hasOnStatus() {
          return hasFn(raw, "onStatus");
        },
        onStatus(listener: (status: string) => void) {
          const fn = member(raw, "onStatus");
          if (typeof fn === "function") fn.call(raw, listener);
        },
        hasConflicts() {
          const fn = member(raw, "getChatConflicts");
          if (typeof fn !== "function") return false;
          const rows = fn.call(raw);
          return Array.isArray(rows) && rows.length > 0;
        },
        listConflicts() {
          const fn = member(raw, "getChatConflicts");
          if (typeof fn !== "function") return [];
          const rows = fn.call(raw);
          return Array.isArray(rows) ? rows : [];
        },
        resolveConflict(slotKey: unknown, choice: string) {
          const fn = member(raw, "resolveChatConflict");
          if (typeof fn === "function") fn.call(raw, slotKey, choice);
        },
      };
    },
    convMetaRaw() {
      try {
        return window.localStorage.getItem("cfw_conv_meta_v1") || "{}";
      } catch (e) {
        return null;
      }
    },
    alert(message: string) {
      window.alert(message);
    },
    reload() {
      window.location.reload();
    },
    setTimeout(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    readText(file: File) {
      return new Promise((resolve, reject) => {
        try {
          const reader = new FileReader();
          reader.onload = () => {
            resolve(String(reader.result || ""));
          };
          reader.onerror = () => {
            reject(reader.error || new Error("读取失败"));
          };
          reader.readAsText(file);
        } catch (e) {
          reject(e);
        }
      });
    },
    readDataUrl(file: File) {
      return new Promise((resolve, reject) => {
        try {
          const reader = new FileReader();
          reader.onload = () => {
            resolve(String(reader.result || ""));
          };
          reader.onerror = () => {
            reject(reader.error || new Error("读取失败"));
          };
          reader.readAsDataURL(file);
        } catch (e) {
          reject(e);
        }
      });
    },
    measureImage(dataUrl: string) {
      return new Promise((resolve) => {
        try {
          const im = new Image();
          im.onload = () => {
            resolve({ w: im.naturalWidth || 0, h: im.naturalHeight || 0 });
          };
          im.onerror = () => {
            resolve({ w: 0, h: 0 });
          };
          im.src = dataUrl;
        } catch (e) {
          resolve({ w: 0, h: 0 });
        }
      });
    },
    readyState() {
      return window.document.readyState;
    },
    onDoc(type: string, listener: () => void) {
      window.document.addEventListener(type, listener);
    },
    filesOf(files: unknown) {
      const out: File[] = [];
      if (!files || typeof files !== "object") return out;
      if (Array.isArray(files)) {
        for (let i = 0; i < files.length; i++) out.push(files[i]);
        return out;
      }
      if (!("length" in files)) return out;
      const length = Number(files.length) || 0;
      for (let i = 0; i < length; i++) out.push(files[i]);
      return out;
    },
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) {
        // a page without the engine shows the key instead of a blank notice
      }
      return key;
    },
  };
}
