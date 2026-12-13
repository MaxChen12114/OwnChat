/**
 * The chat-area slice's explicit dependency surface: the document handles, the clipboard, the
 * frozen `hostApi` contracts the send path exposes, and the two sibling services the row buttons
 * use.
 *
 * Why this file exists: `tooling/l0/wiring/chat-ux.js` used to own the welcome-page patch, the row
 * action buttons and the auto-follow listener, and it read the five frozen double-underscore
 * contracts (`abortCurrent`, `stopCurrent`, `resetSending`, `sessionTruncateTo`, `sessionDeleteAt`)
 * plus `scrollTouchUntil` in place — five direct reads the contract gate measured. The three
 * behaviours are typed factories now; this resolver is the only reader, and every frozen name goes
 * through `hostApi.get` / `hostApi.provide`.
 * @module services/ui/chat-ux/deps
 */
import type { HostContractName } from "../../../core/host-api";

/** One chat element: `HTMLElement` plus the control members the row buttons set. */
export interface ChatUxEl extends HTMLElement {
  /** Welcome-page double-wire guard. */
  __uxDismissFix?: string;
  value?: string;
  disabled?: boolean;
  /** `<textarea>.select()` used by the clipboard fallback. */
  select?(): void;
}

/** The document half of the seam. */
export interface ChatUxDom {
  byId(id: string): ChatUxEl | null;
  make(tag: string): ChatUxEl;
  body(): ChatUxEl | null;
  docElement(): HTMLElement | null;
  readyState(): string;
  q(root: HTMLElement, selector: string): ChatUxEl | null;
  all(root: HTMLElement, selector: string): ChatUxEl[];
  onDoc(type: string, listener: () => void): void;
  onWin(type: string, listener: () => void): void;
  onEl(el: ChatUxEl, type: string, listener: (event: Event) => void, opts?: { passive?: boolean }): void;
}

/** Clipboard and the synchronous copy fallback. */
export interface ChatUxClipboard {
  writeText(text: string): Promise<void>;
}

/** The window half: timers, clipboard and the two localStorage touches. */
export interface ChatUxWin {
  setTimeout(fn: () => void, ms: number): number;
  clipboard(): ChatUxClipboard | null;
  isSecureContext(): boolean;
  execCommand(command: string): boolean;
  dispatchInput(el: ChatUxEl): void;
  dispatchEnter(el: ChatUxEl): void;
  storageRemove(key: string): void;
}

/** The frozen contracts (hostApi names, no `__` prefix). Each getter returns the live function. */
export interface ChatUxContracts {
  abortCurrent(): ((discardPartial?: boolean) => void) | null;
  stopCurrent(): (() => void) | null;
  resetSending(): (() => void) | null;
  sessionTruncateTo(): ((n: number) => void) | null;
  sessionDeleteAt(): ((start: number, count: number) => void) | null;
  /** The shared gesture deadline; `provide` writes it back for app.js's scroll path. */
  scrollTouchUntil(): number;
  setScrollTouchUntil(value: number): void;
}

/** The chat engine slice the buttons read the session through. */
export interface ChatUxAppPort {
  getSessionMessages?(): Array<Record<string, unknown>>;
  getSessionMessageAt?(index: number): Record<string, unknown> | null;
}

/** The attachment service's re-stage entry (only `restage` is read). */
export interface ChatUxAttachPort {
  restage?(msg: unknown): void;
}

/** One dependency object per chat-ux run. */
export interface ChatUxDeps {
  readonly dom: ChatUxDom;
  readonly win: ChatUxWin;
  readonly contracts: ChatUxContracts;
  app(): ChatUxAppPort | null;
  attach(): ChatUxAttachPort | null;
  /** `__i18n.t`, falling back to the key when the catalog has not loaded. */
  t(key: string, params?: Record<string, unknown>): string;
}

/** A record value; used to read the two late-bound facades without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function elOf(value: unknown): ChatUxEl | null {
  return value instanceof HTMLElement ? value : null;
}

/** `window.attachSvc.restage`; the rest of the attachment API is not this slice's concern. */
function isAttachPort(value: unknown): value is ChatUxAttachPort {
  return isRecord(value);
}

/** The contract getters narrow `hostApi.get`'s `unknown` to the one callable shape each needs. */
function isAbortFn(value: unknown): value is (discardPartial?: boolean) => void {
  return typeof value === "function";
}

function isVoidFn(value: unknown): value is () => void {
  return typeof value === "function";
}

function isTruncateFn(value: unknown): value is (n: number) => void {
  return typeof value === "function";
}

function isDeleteFn(value: unknown): value is (start: number, count: number) => void {
  return typeof value === "function";
}

/**
 * Resolve the chat-ux dependency object from the browser globals.
 * @returns The dependency object the wiring hands to the three behaviour factories.
 */
export function resolveChatUxDeps(): ChatUxDeps {
  const dom: ChatUxDom = {
    byId(id: string) {
      try {
        return elOf(document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    body() {
      return elOf(document.body);
    },
    docElement() {
      return document.documentElement || null;
    },
    readyState() {
      return document.readyState;
    },
    q(root: HTMLElement, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    all(root: HTMLElement, selector: string) {
      const out: ChatUxEl[] = [];
      try {
        const nodes = root.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = elOf(nodes[i]);
          if (el) out.push(el);
        }
      } catch (e) {
        return [];
      }
      return out;
    },
    onDoc(type: string, listener: () => void) {
      document.addEventListener(type, listener);
    },
    onWin(type: string, listener: () => void) {
      window.addEventListener(type, listener);
    },
    onEl(el: ChatUxEl, type: string, listener: (event: Event) => void, opts?: { passive?: boolean }) {
      el.addEventListener(type, listener, opts);
    },
  };

  const win: ChatUxWin = {
    setTimeout(fn: () => void, ms: number) {
      return window.setTimeout(fn, ms);
    },
    clipboard() {
      try {
        const nav = navigator;
        return nav && nav.clipboard ? nav.clipboard : null;
      } catch (e) {
        return null;
      }
    },
    isSecureContext() {
      return !!window.isSecureContext;
    },
    execCommand(command: string) {
      try {
        return document.execCommand(command);
      } catch (e) {
        return false;
      }
    },
    dispatchInput(el: ChatUxEl) {
      el.dispatchEvent(new Event("input"));
    },
    dispatchEnter(el: ChatUxEl) {
      el.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }));
    },
    storageRemove(key: string) {
      try {
        window.localStorage.removeItem(key);
      } catch (e) {
        // private mode
      }
    },
  };

  /** One typed `hostApi.get`; null when the compat layer is missing (standalone harness). */
  function get(name: HostContractName): unknown {
    try {
      const api = window.hostApi;
      return api && api.get ? api.get(name) : null;
    } catch (e) {
      return null;
    }
  }

  const contracts: ChatUxContracts = {
    abortCurrent() {
      const fn: unknown = get("abortCurrent");
      return isAbortFn(fn) ? fn : null;
    },
    stopCurrent() {
      const fn: unknown = get("stopCurrent");
      return isVoidFn(fn) ? fn : null;
    },
    resetSending() {
      const fn: unknown = get("resetSending");
      return isVoidFn(fn) ? fn : null;
    },
    sessionTruncateTo() {
      const fn: unknown = get("sessionTruncateTo");
      return isTruncateFn(fn) ? fn : null;
    },
    sessionDeleteAt() {
      const fn: unknown = get("sessionDeleteAt");
      return isDeleteFn(fn) ? fn : null;
    },
    scrollTouchUntil() {
      const value: unknown = get("scrollTouchUntil");
      return typeof value === "number" ? value : 0;
    },
    setScrollTouchUntil(value: number) {
      try {
        const api = window.hostApi;
        if (api && api.provide) api.provide("scrollTouchUntil", value);
      } catch (e) {
        // no compat layer: the gesture window simply does not persist
      }
    },
  };

  return {
    dom: dom,
    win: win,
    contracts: contracts,
    app() {
      const api = window.hostApi;
      return api && api.app ? api.app : null;
    },
    attach() {
      const raw: unknown = window.hostApi.service("attachSvc");
      return isAttachPort(raw) ? raw : null;
    },
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api: unknown = window.hostApi.get("i18n");
        if (api && typeof api === "object" && "t" in api && typeof api.t === "function") {
          return String(api.t.call(api, key, params));
        }
      } catch (e) {
        // dropdown without an engine: the key is the visible fallback
      }
      return key;
    },
  };
}
