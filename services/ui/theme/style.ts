/**
 * Style, scheme and transcript derivation, the background layer, and the one write path
 * (`set(patch)`) that keeps localStorage, the DOM, the settings UI and subscribers from drifting.
 *
 * Three orthogonal dimensions — style / scheme / accent — plus the transcript form and the
 * background override map. Consumers subscribe to the `theme:changed` event instead of reading LS
 * (cloud sync feeds the LS keys from another device, and `applyFromLS` re-applies without writing
 * back, so `set()` can never race the sync).
 *
 * Two rules carry history and must stay:
 *  - a stale private style in LS falls back to minimal while the private mode is locked (the FOUC
 *    inline script reads it the same way);
 *  - `set()` never touches the private-mode lock key. It used to overwrite `cfw_nsfw_mode_v1` on
 *    every call, which reset whatever the user had picked; that key is a lock-state derived value
 *    now, written only by the unlock gate.
 *
 * @module services/ui/theme/style
 */
import type { ThemeDeps, ThemeEvent } from "./deps";
import type { AmbientState, ThemeMixer } from "./mixer";
import type { ThemeField } from "./field";
import {
  AUDIO_LS_ENABLED,
  THEME_LS_ACCENT,
  THEME_LS_CHAT,
  THEME_LS_SCHEME,
  THEME_LS_STYLE,
  THEME_STYLES,
  audioEnabledFrom,
  clampVolume,
  resolveChatPresent,
  resolveScheme,
  resolveStyle,
} from "../theme";

/** The patch `themeSvc.set()` accepts; unknown members are ignored on purpose. */
export interface ThemePatch {
  style?: unknown;
  scheme?: unknown;
  chatPresent?: unknown;
  accent?: unknown;
}

/** Background override map, read and written by the appearance card (this module only reads). */
interface UiOverrides {
  bg?: Record<string, unknown>;
}

export interface ThemeAudio {
  get(): { enabled: boolean; volume: number };
  set(opts?: { enabled?: unknown; volume?: unknown }): AmbientState;
}

export interface ThemeStyle {
  getStyle(): string;
  getStoredScheme(): string | null;
  getScheme(): string;
  getStoredChatPresent(): string | null;
  getChatPresent(): string;
  getAccent(): string;
  getAll(): { style: string; scheme: string; chat: string; accent: string };
  getAudioEnabled(): boolean;
  applyStyle(style: string): void;
  applyScheme(): void;
  applyChatPresent(): void;
  applyBg(): void;
  set(patch?: ThemePatch): void;
  panic(): void;
  is(scheme: string): boolean;
  styles(): string[];
  subscribe(fn: (detail?: unknown) => void): () => void;
  applyFromLS(): void;
  audio: ThemeAudio;
}

/**
 * Build the style half.
 *
 * @param deps - The window event bus (`theme:changed` subscribe/pub).
 * @param mixer - The ambient mixer; `panic()` stops it and `audio` routes volume to the amb deck.
 * @param field - The shared background layer (`#themeField`); re-synced on style, scheme and
 *   custom-background changes so a photo background always outranks a generated one.
 */
export function createThemeStyle(deps: ThemeDeps, mixer: ThemeMixer, field: ThemeField): ThemeStyle {
  function bgConf(): Record<string, unknown> {
    let o: UiOverrides = {};
    try {
      const raw = JSON.parse(localStorage.getItem("cfw_ui_overrides_v1") || "{}");
      if (raw && typeof raw === "object") o = raw;
    } catch (e) {
      o = {};
    }
    const bg = o && o.bg;
    return bg && typeof bg === "object" ? bg : {};
  }
  function bgBaseClear(on: boolean): void {
    const st = document.getElementById("ueBgBaseClear");
    if (!on) {
      if (st && st.parentNode) st.parentNode.removeChild(st);
      return;
    }
    if (!st) {
      const el = document.createElement("style");
      el.id = "ueBgBaseClear";
      document.head.appendChild(el);
    }
    const style = document.getElementById("ueBgBaseClear");
    if (style) style.textContent = "html, body { background-color: transparent !important; }";
  }
  function applyBg(): void {
    try {
      const bg = bgConf();
      let src: unknown = "";
      if (bg.src === "__local__") {
        let as: Record<string, unknown> = {};
        try {
          const raw = JSON.parse(localStorage.getItem("cfw_ui_assets_v1") || "{}");
          if (raw && typeof raw === "object") as = raw;
        } catch (e) {
          as = {};
        }
        src = as.bgData || "";
      } else if (bg.src) src = bg.src;
      let layer = document.getElementById("ue-bg-layer");
      if (!src) {
        if (layer && layer.parentNode) layer.parentNode.removeChild(layer);
        bgBaseClear(false);
        document.documentElement.classList.remove("has-bg");
        field.sync(getStyle(), getScheme());
        return;
      }
      if (!layer) {
        layer = document.createElement("div");
        layer.id = "ue-bg-layer";
        layer.style.cssText =
          "position:fixed;inset:0;z-index:-1;pointer-events:none;background-size:cover;background-position:center;background-repeat:no-repeat;";
        document.body.appendChild(layer);
      }
      layer.style.backgroundImage = 'url("' + String(src) + '")';
      const op = bg.opacity != null && bg.opacity !== "" ? parseInt(String(bg.opacity), 10) / 100 : 1;
      layer.style.opacity = String(isFinite(op) ? op : 1);
      const blur = bg.blur != null && bg.blur !== "" ? parseInt(String(bg.blur), 10) : 0;
      layer.style.filter = blur ? "blur(" + blur + "px)" : "";
      // Position is adjustable: posX/posY are 0-100 percentages (default 50/50). The image itself is
      // cover-fitted, so moving it changes which part of the picture shows.
      let px = bg.posX != null && bg.posX !== "" ? parseInt(String(bg.posX), 10) : 50;
      let py = bg.posY != null && bg.posY !== "" ? parseInt(String(bg.posY), 10) : 50;
      if (!isFinite(px)) px = 50;
      if (!isFinite(py)) py = 50;
      layer.style.backgroundPosition = Math.max(0, Math.min(100, px)) + "% " + Math.max(0, Math.min(100, py)) + "%";
      bgBaseClear(true);
      // With a background image the html/body base is transparent, so translucent surfaces (input,
      // bubbles) show the photo straight through — in the shell's low-fx tier (no blur) that reads as
      // "the input is transparent". This class lets that tier make its base solid only in this case.
      document.documentElement.classList.add("has-bg");
      field.sync(getStyle(), getScheme());
    } catch (e) {
      /* a malformed override must not break the page */
    }
  }

  const isUnlocked = () => {
    try {
      return localStorage.getItem("cfw_unlocked_v1") === "1";
    } catch (e) {
      return false;
    }
  };
  // The second argument is what the public build neutralizes: the private style gate is the only
  // unlock-coupled rule here, so the patch flips this one call instead of cutting the function apart.
  const getStyle = () => resolveStyle(localStorage.getItem(THEME_LS_STYLE), isUnlocked());
  const getStoredScheme = () => {
    const v = localStorage.getItem(THEME_LS_SCHEME);
    return v === "light" || v === "dark" ? v : null;
  };
  // Effective scheme = explicit choice > the style's native light/dark.
  const getScheme = () => resolveScheme(getStoredScheme(), getStyle());
  const getStoredChatPresent = () => {
    const v = localStorage.getItem(THEME_LS_CHAT);
    return v === "bubble" || v === "doc" ? v : null;
  };
  // Effective transcript = explicit choice > the style's native form (lumen = doc).
  const getChatPresent = () => resolveChatPresent(getStoredChatPresent(), getStyle());
  const getAccent = () => localStorage.getItem(THEME_LS_ACCENT) || "default";
  const getAll = () => ({ style: getStyle(), scheme: getScheme(), chat: getChatPresent(), accent: getAccent() });

  const getAudioEnabled = () => audioEnabledFrom(localStorage.getItem(AUDIO_LS_ENABLED));

  function applyStyle(s: string): void {
    if (s === "minimal" || !THEME_STYLES.includes(s)) {
      document.documentElement.removeAttribute("data-theme");
    } else {
      document.documentElement.setAttribute("data-theme", s);
    }
    applyScheme();
    applyChatPresent();
    if (document.body) document.body.dataset.audioDisabled = String(!getAudioEnabled());
  }

  // The scheme rides on top of data-theme as data-scheme; minimal is the first dual-mode style.
  function applyScheme(): void {
    document.documentElement.setAttribute("data-scheme", getScheme());
    // The background layer is material + palette: one sync owns both mount points and recolours
    // the live lumen pass without tearing the canvas down.
    field.sync(getStyle(), getScheme());
  }

  // data-chat-present is orthogonal to data-theme: it selects bubble vs document transcript.
  function applyChatPresent(): void {
    document.documentElement.setAttribute("data-chat-present", getChatPresent());
  }

  // Legacy entry: themeSvc.audio get/set routed to the mixer (volume = amb deck).
  const audio: ThemeAudio = {
    get: () => ({ enabled: getAudioEnabled(), volume: mixer.get().amb.vol }),
    set: (opts?: { enabled?: unknown; volume?: unknown }) => {
      const patch = opts || {};
      if (typeof patch.enabled === "boolean") mixer.setEnabled(patch.enabled);
      const vol = clampVolume(patch.volume);
      if (vol !== null) mixer.setVolume("amb", vol);
      return mixer.get();
    },
  };

  // set / panic / audio
  function set(input?: ThemePatch): void {
    const patch = input || {};
    if (patch.style && typeof patch.style === "string" && THEME_STYLES.includes(patch.style)) {
      try {
        localStorage.setItem(THEME_LS_STYLE, patch.style);
      } catch (e) {
        /* private mode: apply for this session anyway */
      }
      applyStyle(patch.style);
    }
    if (patch.scheme === "light" || patch.scheme === "dark") {
      try {
        localStorage.setItem(THEME_LS_SCHEME, patch.scheme);
      } catch (e) {
        /* private mode */
      }
      applyScheme();
    } else if (patch.scheme === "auto" || patch.scheme === null) {
      try {
        localStorage.removeItem(THEME_LS_SCHEME);
      } catch (e) {
        /* private mode */
      }
      applyScheme();
    }
    if (patch.chatPresent === "bubble" || patch.chatPresent === "doc") {
      try {
        localStorage.setItem(THEME_LS_CHAT, patch.chatPresent);
      } catch (e) {
        /* private mode */
      }
      applyChatPresent();
    } else if (patch.chatPresent === "auto" || patch.chatPresent === null) {
      try {
        localStorage.removeItem(THEME_LS_CHAT);
      } catch (e) {
        /* private mode */
      }
      applyChatPresent();
    }
    if (patch.accent && typeof patch.accent === "string") {
      try {
        localStorage.setItem(THEME_LS_ACCENT, patch.accent);
      } catch (e) {
        /* private mode */
      }
    }
    document.querySelectorAll<HTMLInputElement>('input[name="cfwTheme"]').forEach((r) => {
      r.checked = r.value === getStyle();
    });
    // Theme and audio are fully decoupled, and the old theme-to-nsfwLevel coupling is gone on purpose:
    // set() used to overwrite cfw_nsfw_mode_v1 on every call, which reset whatever the user had picked.
    // That key is a lock-state derived value now, written only by the unlock gate.
    deps.dispatch("theme:changed", getAll());
  }

  function panic(): void {
    mixer.stopAll({ fade: false }); // panic: immediate mute, no fade tail
    set({ style: "minimal" });
  }

  const is = (scheme: string) => getScheme() === scheme;
  const styles = () => THEME_STYLES.slice();
  function subscribe(fn: (detail?: unknown) => void): () => void {
    const h = (e: ThemeEvent) => fn(e.detail || getAll());
    deps.on("theme:changed", h);
    return () => deps.off("theme:changed", h);
  }

  // Re-apply without writing back: cloud sync feeds cfw_theme_v1 / cfw_theme_accent_v1 /
  // cfw_ui_overrides_v1 from another device, and set() would write LS again and race the sync.
  function applyFromLS(): void {
    try {
      applyStyle(getStyle());
      applyScheme();
    } catch (e) {
      /* a torn LS read keeps the previous paint */
    }
    try {
      applyBg();
    } catch (e) {
      /* same posture as before */
    }
    try {
      deps.dispatch("theme:changed", getAll());
    } catch (e) {
      /* no subscribers is not an error */
    }
  }

  return {
    getStyle: getStyle,
    getStoredScheme: getStoredScheme,
    getScheme: getScheme,
    getStoredChatPresent: getStoredChatPresent,
    getChatPresent: getChatPresent,
    getAccent: getAccent,
    getAll: getAll,
    getAudioEnabled: getAudioEnabled,
    applyStyle: applyStyle,
    applyScheme: applyScheme,
    applyChatPresent: applyChatPresent,
    applyBg: applyBg,
    set: set,
    panic: panic,
    is: is,
    styles: styles,
    subscribe: subscribe,
    applyFromLS: applyFromLS,
    audio: audio,
  };
}
