/**
 * The group-chat slice's dependency surface: the character registry, the multi-agent scene, the
 * fishbowl, the reply-style setter, the storage key and the chat container.
 *
 * Why this file exists: `tooling/l0/wiring/wechat-group.js` (202 lines) owned the stylesheet, the
 * builder modal, the sticky header and the event binding, reading `characterSvc`, `multiSvc`,
 * `fishbowlSvc`, `devSvc`, `escapeSvc`, `localStorage` and `document` in place. Those behaviours are
 * typed factories under this directory now; this resolver is the only reader.
 *
 * Invariants: all user-supplied names go through the injected escape port; the builder needs at
 * least two members; a running fishbowl is stopped before the group takes over.
 * @module services/ui/wechat-group/deps
 */

/** One element this slice builds or binds. */
export interface WgEl extends HTMLElement {
  disabled?: boolean;
  value?: string;
  /** `<input data-id>` on a builder card. */
  dataset: DOMStringMap;
}

/** A character card as the group builder lists it. */
export interface WgCharacterSvc {
  listAllCards?(): unknown[] | null;
  setActiveId?(id: unknown): void;
}

/** The multi-agent scene, narrowed to the seven members this slice calls. */
export interface WgMultiSvc {
  isMulti?(): boolean;
  getSceneCards?(): unknown[] | null;
  getSceneIds?(): string[] | null;
  removeFromScene?(id: string): void;
  addToScene?(id: string): void;
  setMulti?(on: boolean): void;
}

/** The fishbowl state the takeover check reads. */
export interface WgFishbowlState {
  state?: string;
}

/** The fishbowl service, narrowed to the four members this slice calls. */
export interface WgFishbowlSvc {
  getState?(): WgFishbowlState | null;
  stop?(): void;
  getMode?(): string;
  setMode?(mode: string): void;
}

/** The whole slice's platform surface. */
export interface WechatGroupDeps {
  readonly doc: Document;
  byId(id: string): WgEl | null;
  make(tag: string): WgEl;
  body(): WgEl | null;
  readyState(): string;
  onWin(type: string, listener: () => void): void;
  onDoc(type: string, listener: () => void): void;
  /** `localStorage.getItem` / `setItem`, guarded. */
  storageGet(key: string): string | null;
  storageSet(key: string, value: string): void;
  esc(value: string): string;
  characters(): WgCharacterSvc | null;
  multi(): WgMultiSvc | null;
  fishbowl(): WgFishbowlSvc | null;
  /** `devSvc.setReplyStyle("wechat")`; false when the dev tools have not mounted. */
  setReplyStyle(style: string): boolean;
  /** `#replyStyleSel` — the settings select that must show the new value. */
  setReplyStyleSelect(value: string): void;
  alert(message: string): void;
  /** `#msg` focus after the group opens. */
  focusInput(): void;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
}

/** A handle is an element when it is a non-null object; the vm harnesses build plain objects. */
function isEl(value: unknown): value is WgEl {
  return !!value && typeof value === "object";
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
export function wgElOf(value: unknown): WgEl | null {
  return isEl(value) ? value : null;
}

/** Safe read of one global. */
function safeRead(read: () => unknown): unknown {
  try {
    return read();
  } catch (e) {
    return undefined;
  }
}

/**
 * Resolve the slice's dependency object from the browser globals.
 * @returns The dependency object `createWechatGroup` builds the product with.
 */
export function resolveWechatGroupDeps(): WechatGroupDeps {
  return {
    get doc() {
      return window.document;
    },
    byId(id: string) {
      try {
        return wgElOf(window.document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return window.document.createElement(tag);
    },
    body() {
      return wgElOf(window.document.body);
    },
    readyState() {
      return window.document.readyState;
    },
    onWin(type: string, listener: () => void) {
      window.addEventListener(type, listener);
    },
    onDoc(type: string, listener: () => void) {
      window.document.addEventListener(type, listener);
    },
    storageGet(key: string) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    storageSet(key: string, value: string) {
      try {
        window.localStorage.setItem(key, value);
      } catch (e) {
        // private mode: the name simply does not persist
      }
    },
    esc(value: string) {
      try {
        const svc: unknown = window.hostApi.service("escapeSvc");
        if (svc && typeof svc === "object" && "esc" in svc && typeof svc.esc === "function") {
          return String(svc.esc(value));
        }
      } catch (e) { swallow("ui.wechat-group.deps", e); }
      return String(value);
    },
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) { swallow("ui.wechat-group.deps", e); }
      return key;
    },
    characters() {
      const raw: unknown = safeRead(() => window.hostApi.service("characterSvc"));
      return raw && typeof raw === "object" ? raw : null;
    },
    multi() {
      const raw: unknown = safeRead(() => window.hostApi.service("multiSvc"));
      return raw && typeof raw === "object" ? raw : null;
    },
    fishbowl() {
      const raw: unknown = safeRead(() => window.hostApi.service("fishbowlSvc"));
      return raw && typeof raw === "object" ? raw : null;
    },
    setReplyStyle(style: string) {
      const dev: unknown = safeRead(() => window.hostApi.service("devSvc"));
      if (dev && typeof dev === "object" && "setReplyStyle" in dev && typeof dev.setReplyStyle === "function") {
        try {
          dev.setReplyStyle(style);
          return true;
        } catch (e) { swallow("ui.wechat-group.deps", e); }
      }
      return false;
    },
    setReplyStyleSelect(value: string) {
      const sel = wgElOf(safeRead(() => window.document.getElementById("replyStyleSel")));
      if (sel) sel.value = value;
    },
    alert(message: string) {
      window.alert(message);
    },
    focusInput() {
      const input = wgElOf(safeRead(() => window.document.getElementById("msg")));
      if (input) input.focus();
    },
  };
}
