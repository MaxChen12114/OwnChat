/**
 * The conversation-list slice's dependency surface: the sidebar document, the two storage strings,
 * the app facade's conversation CRUD, the confirm dialog, the timers and the viewport size.
 *
 * Why this file exists: `tooling/l0/wiring/conv-list.js` (280 lines) owned the mount, the stylesheet,
 * the row/menu/rename DOM and the poll/event wiring, reading `appSvc`, `escapeSvc`, `feedbackSvc`,
 * `localStorage`, `document` and the viewport in place. Those behaviours are typed factories under
 * this directory now; this resolver is the only reader.
 *
 * The app facade is reached through five named calls (`listConversations`, `createConversation`,
 * `switchConversation`, `renameConversation`, `deleteConversation`) because that is the whole surface
 * the list uses — a wider port would document methods this slice never calls.
 * @module services/ui/conv-list/deps
 */

/** One sidebar element: `HTMLElement` plus the field the rename input carries. */
export interface ConvListEl extends HTMLElement {
  value?: string;
  /** `<button type>` and `<input maxLength>` for the rows and the rename box. */
  type?: string;
  maxLength?: number;
  /** `<input>.select()` — preselects the old name so typing replaces it. */
  select?(): void;
}

/** The app facade's five conversation entries, each read per call. */
export interface ConvListAppPort {
  listConversations(): unknown[] | null;
  createConversation(name: string): unknown;
  switchConversation(convId: unknown): unknown;
  renameConversation(convId: unknown, name: string): unknown;
  deleteConversation(convId: unknown): unknown;
}

/** What the feedback service answers: a promise of the user's choice. */
export interface ConfirmPort {
  confirm(spec: Record<string, unknown>): Promise<unknown>;
}

/** The whole slice's platform surface. */
export interface ConvListDeps {
  readonly doc: Document;
  byId(id: string): ConvListEl | null;
  make(tag: string): ConvListEl;
  /** `document.querySelector` (the sidebar nav probe). */
  q(selector: string): ConvListEl | null;
  /** `document.body` (the menu is appended there, position:fixed). */
  body(): ConvListEl | null;
  readyState(): string;
  hidden(): boolean;
  onWin(type: string, listener: (event: KeyboardEvent) => void): void;
  onDoc(type: string, listener: (event: KeyboardEvent) => void): void;
  /** `document.addEventListener(type, listener, { once: true })` for the dismiss click. */
  onDocOnce(type: string, listener: (event: KeyboardEvent) => void): void;
  removeDocListener(type: string, listener: (event: KeyboardEvent) => void): void;
  /** The shared escape port (`escapeSvc.esc`). */
  esc(value: unknown): string;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
  /** Run once the active catalog is ready; runs now when there is no engine. */
  copyReady(fn: () => void): void;
  /** `localStorage.getItem`, guarded (private mode answers null). */
  storageGet(key: string): string | null;
  /** `!!appSvc && !!appSvc.listConversations` — the old render's first gate, member truthiness. */
  appReady(): boolean;
  /** One of the five app entries, bound; null when the facade or that member is missing. */
  appList(): unknown[] | null;
  appCreate(name: string): boolean;
  appSwitch(convId: unknown): boolean;
  appRename(convId: unknown, name: string): boolean;
  appDelete(convId: unknown): boolean;
  /** `feedbackSvc`, or null when the modal service has not mounted. */
  feedback(): ConfirmPort | null;
  /** `window.confirm` — the fallback dialog. */
  confirmDialog(message: string): boolean;
  every(fn: () => void, ms: number): unknown;
  setTimeout(fn: () => void, ms: number): number;
  now(): number;
  viewW(): number;
  viewH(): number;
}

/** A handle is an element when it is a non-null object; the vm harnesses build plain objects. */
function isEl(value: unknown): value is ConvListEl {
  return !!value && typeof value === "object";
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
export function convListElOf(value: unknown): ConvListEl | null {
  return isEl(value) ? value : null;
}

/** `obj[name]` is callable — the predicate the loose facades are read through. */
export function hasFn(obj: unknown, name: string): boolean {
  if (!obj || typeof obj !== "object") return false;
  if (!(name in obj)) return false;
  return typeof obj[name] === "function";
}

/** Call `obj[name](...args)` through the predicate above; `false` when it was not callable. */
export function callFn(obj: unknown, name: string, args: unknown[]): boolean {
  if (!hasFn(obj, name)) return false;
  const fn = obj[name];
  if (typeof fn !== "function") return false;
  fn.apply(obj, args);
  return true;
}

/** The app facade, resolved per call (app.js mounts before this script but may be replaced). */
function appOf(): unknown {
  try {
    const raw: unknown = window.hostApi.service("appSvc");
    return raw && typeof raw === "object" ? raw : null;
  } catch (e) {
    return null;
  }
}

/**
 * Resolve the slice's dependency object from the browser globals.
 * @returns The dependency object `createConvList` builds the product with.
 */
export function resolveConvListDeps(): ConvListDeps {
  return {
    get doc() {
      return window.document;
    },
    byId(id: string) {
      try {
        return convListElOf(window.document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return window.document.createElement(tag);
    },
    q(selector: string) {
      try {
        return convListElOf(window.document.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    body() {
      return convListElOf(window.document.body);
    },
    readyState() {
      return window.document.readyState;
    },
    hidden() {
      return !!window.document.hidden;
    },
    onWin(type: string, listener: (event: KeyboardEvent) => void) {
      window.addEventListener(type, listener);
    },
    onDoc(type: string, listener: (event: KeyboardEvent) => void) {
      window.document.addEventListener(type, listener);
    },
    onDocOnce(type: string, listener: (event: KeyboardEvent) => void) {
      window.document.addEventListener(type, listener, { once: true });
    },
    removeDocListener(type: string, listener: (event: KeyboardEvent) => void) {
      window.document.removeEventListener(type, listener);
    },
    esc(value: unknown) {
      try {
        const svc: unknown = window.hostApi.service("escapeSvc");
        if (svc && typeof svc === "object" && "esc" in svc && typeof svc.esc === "function") {
          return String(svc.esc(value));
        }
      } catch (e) { swallow("ui.conv-list.deps", e); }
      return String(value);
    },
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) { swallow("ui.conv-list.deps", e); }
      return key;
    },
    copyReady(fn: () => void) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "whenReady" in api && typeof api.whenReady === "function") {
          api.whenReady.call(api, fn);
          return;
        }
      } catch (e) { swallow("ui.conv-list.deps", e); }
      fn();
    },
    storageGet(key: string) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    appReady() {
      const app = appOf();
      if (!app || typeof app !== "object") return false;
      if (!("listConversations" in app)) return false;
      return !!app.listConversations;
    },
    appList() {
      const app = appOf();
      if (!hasFn(app, "listConversations")) return null;
      const list = callFnResult(app, "listConversations", []);
      return Array.isArray(list) ? list : null;
    },
    appCreate(name: string) {
      return callFn(appOf(), "createConversation", [name]);
    },
    appSwitch(convId: unknown) {
      return callFn(appOf(), "switchConversation", [convId]);
    },
    appRename(convId: unknown, name: string) {
      return callFn(appOf(), "renameConversation", [convId, name]);
    },
    appDelete(convId: unknown) {
      return callFn(appOf(), "deleteConversation", [convId]);
    },
    feedback() {
      try {
        const raw: unknown = window.hostApi.service("feedbackSvc");
        if (!raw || typeof raw !== "object" || !("confirm" in raw) || typeof raw.confirm !== "function") return null;
        const confirm = raw.confirm;
        return {
          confirm(spec: Record<string, unknown>) {
            return confirm.call(raw, spec);
          },
        };
      } catch (e) {
        return null;
      }
    },
    confirmDialog(message: string) {
      try {
        return window.confirm(message);
      } catch (e) {
        return false;
      }
    },
    every(fn: () => void, ms: number) {
      return window.setInterval(fn, ms);
    },
    setTimeout(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    now() {
      return Date.now();
    },
    viewW() {
      return window.innerWidth;
    },
    viewH() {
      return window.innerHeight;
    },
  };
}

/** Like {@link callFn} but hands the answer back; the list call needs its array. */
function callFnResult(obj: unknown, name: string, args: unknown[]): unknown {
  if (!hasFn(obj, name)) return undefined;
  const fn = obj[name];
  if (typeof fn !== "function") return undefined;
  return fn.apply(obj, args);
}
