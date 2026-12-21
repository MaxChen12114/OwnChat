/**
 * The composer slice's dependency surface: the one global object the wiring used to close over, and
 * the one function in this slice allowed to read it.
 *
 * Why this file exists: tooling/l0/wiring/composer.js was one 469-line IIFE that closed over
 * `global` and read `global.document`, `global.visualViewport`, `global.SpeechRecognition`,
 * `global.themeSvc`, `global.localStorage` and `global.matchMedia` wherever it needed one. The send
 * button, the `@` popup, the keyboard inset and the voice session are now typed factories under this
 * directory; each receives {@link ComposerDeps} and touches nothing else.
 * {@link resolveComposerDeps} — called by tooling/l0/wiring/composer.js, which is the adapter — is
 * the seam.
 *
 * Three choices are load-bearing:
 *  - The host object is passed in, not read from `window`. Several unit harnesses run this artifact
 *    with `globalThis` as the global object and no `window` (test/composer-engine.test.mjs), so the
 *    adapter hands `typeof globalThis !== "undefined" ? globalThis : this` to the resolver exactly
 *    like the old IIFE parameter did.
 *  - Everything except the document is a lazy function. The VM harnesses provide only some of these
 *    (no rAF in the voice harness, no viewport in the composer harness), and the old code read each
 *    one at the call that needed it — a snapshot at resolve time would change when a missing member
 *    fails.
 *  - The speech constructor is typed here because lib.dom does not ship Web Speech. `new Ctor()` on
 *    that declaration needs no cast, and a host without the API simply answers null.
 * @module services/ui/composer/deps
 */

import type { HostServiceReader } from "../../../core/host-api";

/** One DOM handle as the composer uses it; additions are optional so `HTMLElement` satisfies it. */
export interface El extends HTMLElement {
  value?: string;
  selectionStart?: number | null;
  setSelectionRange?(start: number, end: number): void;
}

/** The visual viewport subset the keyboard inset needs. */
export interface VisualViewportLike {
  height: number;
  offsetTop: number;
  addEventListener(type: string, listener: () => void): void;
}

/** The ResizeObserver subset the layout follow needs. */
export interface ResizeObserverLike {
  observe(target: unknown): void;
}

/** One recognizer result row: `[0].transcript` is the text, `isFinal` marks the committed half. */
export interface SpeechResult {
  isFinal?: boolean;
  [index: number]: { transcript?: string } | undefined;
}

/** One `result` event; `resultIndex` is where the browser says the changed rows start. */
export interface SpeechEvent {
  resultIndex?: number;
  results: ArrayLike<SpeechResult>;
}

/** The recognizer instance the session drives. */
export interface SpeechRec {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechEvent) => void) | null;
  onerror: (() => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** The platform global as this slice reads it; every member but the document is optional. */
export interface ComposerGlobal {
  document?: Document;
  localStorage?: Storage;
  requestAnimationFrame?(callback: () => void): number;
  ResizeObserver?: new (callback: () => void) => ResizeObserverLike;
  visualViewport?: VisualViewportLike | null;
  innerHeight?: number;
  scrollY?: number;
  scrollX?: number;
  /** The registry view this slice needs: the theme probe arrives as a service read. */
  hostApi?: HostServiceReader;
  SpeechRecognition?: new () => SpeechRec;
  webkitSpeechRecognition?: new () => SpeechRec;
  matchMedia?(query: string): { matches: boolean };
  addEventListener?(type: string, listener: () => void): void;
  setTimeout?(handler: () => void, ms?: number): unknown;
  clearTimeout?(handle: unknown): void;
  Event?: new (type: string, init?: { bubbles?: boolean }) => Event;
}

/** Everything the composer modules read off the platform. */
export interface ComposerDeps {
  readonly doc: Document;
  /** `themeSvc.is("light")`, or null when no theme service answered (the storage fallback runs). */
  themeLight(): boolean | null;
  /** `localStorage.getItem("my-theme") === "light"`. */
  storedThemeIsLight(): boolean;
  /** `cfw_ui_lang_v1 === "en"` selects the en-US recognizer. */
  langIsEnglish(): boolean;
  /** Whether the composer should use the phone layout (mic leftmost, voice-panel mode). */
  isPhone(): boolean;
  requestFrame(callback: () => void): number;
  makeResizeObserver(callback: () => void): ResizeObserverLike | null;
  visualViewport(): VisualViewportLike | null;
  innerHeight(): number;
  scrollY(): number;
  scrollX(): number;
  onWindowResize(listener: () => void): void;
  /** Subscribe to the settings cards' cross-card broadcast (`cfw:external-settings`). */
  onExternalSettings(listener: () => void): void;
  speechCtor(): (new () => SpeechRec) | null;
  /**
   * Whether the chat microphone should be visible. Read from the `settingsVoiceInput` service
   * (key `cfw_voice_input_enabled_v1`, missing = on); a host without the service falls back to the
   * same storage key so an old cached page keeps the microphone.
   */
  voiceInputEnabled(): boolean;
  /** Whether the host has timers at all (the stop-watchdog is skipped otherwise). */
  hasTimers(): boolean;
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  /** A real `new Event(type, init)`; null when the host has no Event constructor. */
  makeEvent(type: string, init?: { bubbles?: boolean }): Event | null;
}

/* ── The one global read ─────────────────────────────────────────────────────────────────── */

/** A handle is an element when it can take listeners; the vm harnesses build plain objects. */
export function isEl(value: unknown): value is El {
  if (!value || typeof value !== "object") return false;
  return "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
export function elOf(value: unknown): El | null {
  return isEl(value) ? value : null;
}

/**
 * Resolve the slice's dependency object from the platform global the adapter passed in.
 * @param global - `globalThis` (or the old IIFE's `this`) as the adapter saw it.
 * @returns The dependency object the wiring hands to `createComposer`.
 */
export function resolveComposerDeps(global: ComposerGlobal): ComposerDeps {
  return {
    get doc() {
      return global.document;
    },
    themeLight() {
      const svc = global.hostApi.service("themeSvc");
      return svc && typeof svc.is === "function" ? svc.is("light") : null;
    },
    storedThemeIsLight() {
      return global.localStorage.getItem("my-theme") === "light";
    },
    langIsEnglish() {
      try {
        return !!global.localStorage && global.localStorage.getItem("cfw_ui_lang_v1") === "en";
      } catch (e) {
        return false;
      }
    },
    isPhone() {
      try {
        if (typeof global.matchMedia === "function" && global.matchMedia("(max-width: 768px)").matches) return true;
        const doc = global.document;
        return !!(doc && doc.documentElement && doc.documentElement.classList.contains("shell-mobile"));
      } catch (e) {
        return false;
      }
    },
    requestFrame(callback: () => void) {
      return global.requestAnimationFrame(callback);
    },
    makeResizeObserver(callback: () => void) {
      const Ctor = global.ResizeObserver;
      if (typeof Ctor !== "function") return null;
      return new Ctor(callback);
    },
    visualViewport() {
      return global.visualViewport || null;
    },
    innerHeight() {
      return global.innerHeight;
    },
    scrollY() {
      return global.scrollY;
    },
    scrollX() {
      return global.scrollX;
    },
    onWindowResize(listener: () => void) {
      if (typeof global.addEventListener === "function") global.addEventListener("resize", listener);
    },
    onExternalSettings(listener: () => void) {
      if (typeof global.addEventListener === "function") global.addEventListener("cfw:external-settings", listener);
    },
    speechCtor() {
      return global.SpeechRecognition || global.webkitSpeechRecognition || null;
    },
    voiceInputEnabled() {
      // The service owns the key and the default-on polarity (services/ui/settings-voice-input.ts).
      try {
        if (global.hostApi && typeof global.hostApi.service === "function") {
          const svc = global.hostApi.service("settingsVoiceInput");
          if (svc && typeof svc.read === "function") return svc.read() !== false;
        }
      } catch (e) {
        /* the storage fallback below is the whole contract for a missing service */
      }
      try {
        return !(global.localStorage && global.localStorage.getItem("cfw_voice_input_enabled_v1") === "0");
      } catch (e) {
        return true;
      }
    },
    hasTimers() {
      return typeof global.setTimeout === "function";
    },
    setTimeout(handler: () => void, ms: number) {
      return global.setTimeout(handler, ms);
    },
    clearTimeout(handle: unknown) {
      if (typeof global.clearTimeout === "function") global.clearTimeout(handle);
    },
    makeEvent(type: string, init?: { bubbles?: boolean }) {
      const Ctor = global.Event;
      if (typeof Ctor !== "function") return null;
      return new Ctor(type, init);
    },
  };
}
