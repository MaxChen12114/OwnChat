/**
 * The i18n DOM half's page seam: localStorage, the catalog fetch, the document handle, the
 * mutation observer, the dialog patch, the dictionary script load and the pseudo-element style.
 *
 * Why this file exists: `tooling/l0/wiring/i18n.js` used to reach `global.fetch`,
 * `global.localStorage`, `document.head` / `document.body` / `document.documentElement`,
 * `MutationObserver`, `location.reload` and `global.alert` / `global.confirm` wherever a branch
 * needed one. The walker, the dictionary loader and the observer are typed factories now
 * (text.ts / dict.ts / observer.ts), and this resolver is the one file that names those globals —
 * `test/i18n-deps-gate.test.mjs` keeps it that way.
 *
 * The dialog patch stays a platform operation on purpose: it replaces two functions on the global
 * object, and a factory that "returns" them would either lose the receiver (`_alert.call(global)`)
 * or force the engine to know about the page.
 * @module lib/i18n/deps
 */
import type { I18nEnv } from "../i18n";
import { ATTRS } from "./values";

/** Everything the DOM half reads off the page in one object. */
export interface I18nDeps {
  /** `createI18n`'s storage port; the engine owns both try/catch sites. */
  readonly storage: I18nEnv["storage"];
  fetchJson(url: string): Promise<unknown>;
  body(): HTMLElement | null;
  root(): HTMLElement | null;
  make(tag: string): HTMLElement;
  head(): HTMLElement | null;
  /** Observe the document root with the four options the pass needs; a failure is swallowed. */
  observe(fn: (records: MutationRecord[]) => void): void;
  readyState(): string;
  onReady(fn: () => void): void;
  reload(): void;
  /** Replace `alert` / `confirm` with dictionary-translating wrappers (exact match only). */
  patchDialogs(tr: (value: unknown) => string): void;
  /** Load one classic script; the dictionary is the only user. */
  loadScript(src: string, onLoad: () => void, onError: () => void): void;
  /** `<html class="i18n-en" lang="en">` for the English UI. */
  markEnglish(): void;
  /** The dictionary globals the lazy script publishes (`i18nDict` / `i18nPatterns`). */
  dictGlobals(): { dict: unknown; patterns: unknown };
}

/**
 * Resolve the i18n dependency object from the page globals.
 * @returns The dependency object the wiring hands to the i18n product factory.
 */
export function resolveI18nDeps(): I18nDeps {
  function fetchJson(url: string): Promise<unknown> {
    if (typeof window.fetch !== "function") return Promise.reject(new Error("fetch unavailable"));
    return window.fetch(url, { credentials: "same-origin" }).then(function (res) {
      if (!res || res.ok === false) throw new Error("HTTP " + (res && res.status ? res.status : "?"));
      return res.json();
    });
  }

  return {
    get storage() {
      return window.localStorage;
    },
    fetchJson: fetchJson,
    body() {
      return document.body || null;
    },
    root() {
      return document.documentElement || null;
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    head() {
      return document.head || null;
    },
    observe(fn: (records: MutationRecord[]) => void) {
      try {
        const mo = new MutationObserver(function (records) {
          fn(records);
        });
        const root = document.documentElement;
        if (!root) return;
        mo.observe(root, {
          childList: true, subtree: true, characterData: true,
          attributes: true, attributeFilter: ATTRS.slice(),
        });
      } catch (e) {
        // 观察者失败不影响一次性全量替换
      }
    },
    readyState() {
      return document.readyState;
    },
    onReady(fn: () => void) {
      document.addEventListener("DOMContentLoaded", fn);
    },
    reload() {
      location.reload();
    },
    patchDialogs(tr: (value: unknown) => string) {
      // alert/confirm text is not in the DOM, so patch them directly. Still an exact whole-string
      // match, so the safety argument in the engine note holds.
      try {
        const originalAlert = window.alert;
        const originalConfirm = window.confirm;
        window.alert = function (m?: string): void {
          return originalAlert.call(window, tr(String(m)));
        };
        window.confirm = function (m?: string): boolean {
          return originalConfirm.call(window, tr(String(m)));
        };
      } catch (e) {
        // a frozen window leaves the untranslated dialogs in place
      }
    },
    loadScript(src: string, onLoad: () => void, onError: () => void) {
      const el = document.createElement("script");
      el.src = src;
      el.onload = function () {
        onLoad();
      };
      el.onerror = function () {
        onError();
      };
      document.head.appendChild(el);
    },
    markEnglish() {
      document.documentElement.classList.add("i18n-en");
      document.documentElement.lang = "en";
    },
    dictGlobals() {
      return { dict: window.hostApi.service("i18nDict"), patterns: window.hostApi.service("i18nPatterns") };
    },
  };
}
