/**
 * Explicit dependency contract for the theme slice (`services/ui/theme.ts` plus the mixer/style/
 * settings factories under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/theme.js` used to be the whole feature — the style and
 * scheme derivation, the dual-deck Web Audio mixer, the background layer and the settings panel
 * wiring in one 706-line classic script, reaching for `window.AudioContext`/`window.Audio`, the
 * window event bus and `localStorage` wherever it needed them. The bodies now live in typed
 * factories under this directory, and {@link resolveThemeDeps} — called by
 * `tooling/l0/wiring/theme.js`, which is the adapter — is the slice's only page boundary.
 *
 * This slice reads no `window.<service>` global at all: the theme is standalone (the old mixer
 * touched only platform APIs). What it *publishes* is `ambient`, the frozen `__ambient` contract,
 * and that stays in the adapter through `hostApi.provide` — the one write path the contract gate
 * allows. The audio constructors live here because `webkitAudioContext` and `Audio` are window
 * properties; keeping them behind a port is what lets the mixer be mounted against a stub in tests.
 *
 * @module services/ui/theme/deps
 */

/** The event shape the theme's listeners read; a CustomEvent's detail or a KeyboardEvent's fields. */
export interface ThemeEvent {
  readonly detail?: unknown;
  readonly key?: string;
  readonly shiftKey?: boolean;
  preventDefault?(): void;
}

/** Listener options the load-time gesture unlocks use. */
export interface ThemeListenerOptions {
  once?: boolean;
}

/** The page ports the theme needs. */
export interface ThemeDeps {
  /** `window.addEventListener`. */
  on(type: string, listener: (event: ThemeEvent) => void, options?: ThemeListenerOptions): void;
  /** `window.removeEventListener`. */
  off(type: string, listener: (event: ThemeEvent) => void): void;
  /** `window.dispatchEvent(new CustomEvent(type, { detail }))`. */
  dispatch(type: string, detail: unknown): void;
  /** Run once the page has loaded (`window.addEventListener("load", …)`). */
  whenLoad(run: () => void): void;
  /** A fresh AudioContext (standard or webkit), or null where the platform has none. */
  audioContext(): AudioContext | null;
  /** A fresh `<audio>` element with no source. Throws when the platform has no Audio. */
  audioElement(): HTMLAudioElement;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** AudioContext construction with the webkit fallback the old mixer used. */
function audioContextOf(): AudioContext | null {
  const page = pageOf();
  if (!page) return null;
  let ctor: unknown;
  try {
    ctor = Reflect.get(page, "AudioContext") || Reflect.get(page, "webkitAudioContext");
  } catch (e) {
    return null;
  }
  if (typeof ctor !== "function") return null;
  try {
    return Reflect.construct(ctor, []);
  } catch (e) {
    return null;
  }
}

/**
 * Resolve the page ports for one theme product.
 *
 * Every entry is a closure over `window`, so a page that installs its AudioContext lazily still
 * gets a working mixer on the first play.
 */
export function resolveThemeDeps(): ThemeDeps {
  return {
    on: function (type: string, listener: (event: ThemeEvent) => void, options?: ThemeListenerOptions): void {
      const page = pageOf();
      if (!page) return;
      page.addEventListener(type, listener, options);
    },
    off: function (type: string, listener: (event: ThemeEvent) => void): void {
      const page = pageOf();
      if (!page) return;
      page.removeEventListener(type, listener);
    },
    dispatch: function (type: string, detail: unknown): void {
      const page = pageOf();
      if (!page) return;
      page.dispatchEvent(new CustomEvent(type, { detail: detail }));
    },
    whenLoad: function (run: () => void): void {
      const page = pageOf();
      if (!page) return;
      page.addEventListener("load", function () {
        run();
      });
    },
    audioContext: audioContextOf,
    audioElement: function (): HTMLAudioElement {
      const page = pageOf();
      const ctor = page ? Reflect.get(page, "Audio") : undefined;
      if (typeof ctor !== "function") throw new Error("Audio 不可用");
      return Reflect.construct(ctor, []);
    },
  };
}
