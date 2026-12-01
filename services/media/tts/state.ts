/**
 * Mutable state shared by the local speech engine's factories.
 *
 * The old wiring kept all of this as module-level `var`s inside one IIFE, so any fragment could
 * read or overwrite any other's variable. They live in one object now, and passing this object is
 * how a factory says "I use this state". The field names are the old identifiers, which keeps the
 * playback queue (`queue`), the current deck handles and the cold-start flags recognisable.
 *
 * `inApp` is a boot fact, not a live probe: the old wiring computed `inApp` once at load and every
 * later decision used that value, so a shell that appears after boot does not start the local
 * engine mid-session. The native config, by contrast, is cached in `nativeCfg` and refreshed
 * explicitly (`refreshNativeCfg`) — the same lifecycle the original had.
 *
 * @module services/media/tts/state
 */
import type { TtsNativeConfig } from "./deps";

export interface TtsState {
  /** True inside the desktop shell, computed once at mount. */
  readonly inApp: boolean;
  /** The sequential playback queue; every sentence chains onto the previous one. */
  queue: Promise<unknown>;
  /** The `<audio>` element currently playing, or null. */
  curAudio: HTMLAudioElement | null;
  /** The Web Audio buffer source currently playing, or null. */
  curWebSrc: AudioBufferSourceNode | null;
  /** The lazily created AudioContext (one per session, like the old `_audioCtx`). */
  audioCtx: AudioContext | null;
  /** The native config pulled from `tts_get_config`; null on the web or before the first pull. */
  nativeCfg: TtsNativeConfig | null;
  /** This session has fired its cold-start warm-up once. */
  warmedUp: boolean;
  /** The saved base weights have been re-applied (or there was nothing to apply). */
  savedWeightsApplied: boolean;
  /** The auto-read debounce timer, or null. */
  autoTimer: ReturnType<typeof setTimeout> | null;
}

/** One fresh state object per engine mount; never reused across pages. */
export function createTtsState(inApp: boolean): TtsState {
  return {
    inApp: inApp,
    queue: Promise.resolve(),
    curAudio: null,
    curWebSrc: null,
    audioCtx: null,
    nativeCfg: null,
    warmedUp: false,
    savedWeightsApplied: false,
    autoTimer: null,
  };
}
