/**
 * Dual-deck ambient mixer: ambience (`amb`) x music (`mus`), one `<audio>` + GainNode per deck.
 *
 * Both decks can play at once, volumes are independent, and switches fade. Volume lives in the
 * GainNode (`<audio>.volume` is pinned at 1); master -> analyser -> destination, and the analyser
 * drives `--pulse` (with a CSS sway fallback when silent). Gate: `cfw_audio_enabled_v1` only, no
 * theme/unlock coupling.
 *
 * The pulse loop is the part with the most history and the reason to keep it ugly in places:
 * `--pulse` lives on `<html>`, so every write invalidates the whole style tree. Writing it at 20Hz
 * regardless of consumers was constant jank on mobile. So: skip when the value is unchanged, only
 * drive it for themes that consume it (candle/glass, or audio playing), and skip when hidden. The
 * shell's low-fx tier stops the pulse entirely.
 *
 * @module services/ui/theme/mixer
 */
import type { ThemeDeps, ThemeEvent } from "./deps";
import type { AmbientDeck, MixerState } from "./state";
import { isLowEffectsHost } from "./effects";
import {
  AUDIO_LS_AMB,
  AUDIO_LS_ENABLED,
  AUDIO_LS_LEGACY_VOL,
  AUDIO_LS_MUS,
  THEME_TRACKS,
  VOICE_DEFAULT,
  audioEnabledFrom,
  clampVolume,
  deckJson,
  findTrack,
  initialAmbVolume,
  readDeckState,
  trackLabel,
} from "../theme";

/** What `__ambient.get()` answers; also the `ambient:changed` detail. */
export interface AmbientState {
  enabled: boolean;
  playing: boolean;
  amb: { id: string | null; vol: number };
  mus: { id: string | null; vol: number };
}

/** Debug-only snapshot of one deck. */
export interface MixerDeckDebug {
  id: string | null;
  paused: boolean | null;
  t: number | null;
  gain: number | null;
}

export interface MixerDebug {
  ctx: string | null;
  unlocked: boolean;
  pendingStart: boolean;
  amb: MixerDeckDebug;
  mus: MixerDeckDebug;
}

/** The `__ambient` contract object; `tracks`/`findTrack`/`trackLabel` come from the host tables. */
export interface ThemeMixer {
  get(): AmbientState;
  set(k: string, id: string | null, vol?: unknown): AmbientState;
  tag(deck: string, id?: string, vol?: unknown): AmbientState;
  stopAll(opts?: { fade?: boolean }): AmbientState;
  setEnabled(on: boolean): AmbientState;
  setVolume(k: string, v: unknown): AmbientState;
  unlock(): void;
  tracks: Record<string, string[][]>;
  findTrack(deck: string, id: unknown): string[] | null;
  trackLabel(deck: string, id: unknown): string;
  _debug(): MixerDebug;
}

/** Fade length in seconds; the deferred timers are derived from it. */
const MIXER_FADE = 0.7;

/**
 * Build the mixer over resolved page ports and the shared state.
 *
 * @param deps - The audio constructors and the window event bus.
 * @param state - The decks, the AudioContext chain and the pulse bookkeeping.
 */
export function createThemeMixer(deps: ThemeDeps, state: MixerState): ThemeMixer {
  const decks = state.decks;

  /** The deck record for a key, or null for anything that is not `amb`/`mus`. */
  function deckOf(k: string): AmbientDeck | null {
    if (k === "amb") return decks.amb;
    if (k === "mus") return decks.mus;
    return null;
  }

  function storageGet(key: string): string | null {
    try {
      return localStorage.getItem(key);
    } catch (e) {
      return null;
    }
  }
  function storageSet(key: string, value: string): void {
    try {
      localStorage.setItem(key, value);
    } catch (e) {
      /* quota or private mode: the next write retries */
    }
  }

  function readDeck(key: string, defVol: number) {
    return readDeckState(storageGet(key), key === AUDIO_LS_AMB ? "amb" : "mus", defVol);
  }
  function writeDeck(key: string, d: { id: string | null; vol: number }): void {
    storageSet(key, deckJson(d));
  }
  // Startup restores volumes only — never the track choice, never autoplay. Autoplay gets blocked by
  // the browser, and "a track is selected but silent" leaves a fake highlight in the UI. Tracks start
  // from a user click or an agent tag at runtime.
  (function initState() {
    const a = readDeck(AUDIO_LS_AMB, initialAmbVolume(storageGet(AUDIO_LS_LEGACY_VOL)));
    decks.amb.vol = a.vol;
    const m = readDeck(AUDIO_LS_MUS, 0.35);
    decks.mus.vol = m.vol;
  })();

  const enabled = () => audioEnabledFrom(storageGet(AUDIO_LS_ENABLED));
  const anyPlaying = () => !!(decks.amb.id || decks.mus.id) && enabled();

  function setPulseVar(v: number): void {
    const s = v.toFixed(3);
    if (s === state.lastPulse) return;
    state.lastPulse = s;
    document.documentElement.style.setProperty("--pulse", s);
  }
  // The shell's low-fx tier stops --pulse driving entirely: its consumers (bubble shadows, input,
  // send button, body gradient) are off or fine static, and 20-60Hz writes were the largest
  // grows-with-session render cost anywhere. The fx-rich tier keeps the pulse on purpose.
  // One tier for phone/Android is owned by ./effects so the field cannot disagree with the mixer.
  function fxRich(): boolean {
    return !isLowEffectsHost();
  }
  function pulseNeeded(): boolean {
    if (!fxRich()) return false;
    // Focused composer wins over decorative pulse: candle/glass bubble shadows repaint the whole
    // transcript at 20-60Hz otherwise, which is exactly the keyboard/IME hitch we are removing.
    try {
      if (document.documentElement.classList.contains("composer-live")) return false;
    } catch (e) { /* a DOM stub without classes keeps the old answer */ }
    if (anyPlaying()) return true;
    const t = document.documentElement.getAttribute("data-theme");
    return t === "candle" || t === "glass";
  }
  function setPulseClass(on: boolean): void {
    document.documentElement.classList.toggle("pulse-on", !!on);
  }
  function tick(): void {
    // Dropping back to low-fx stops the rAF and pins a static value; otherwise an active track keeps
    // writing the variable at 20-60Hz with nothing left to animate.
    if (!fxRich()) {
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      setPulseVar(0.35);
      return;
    }
    if (!state.analyser) {
      state.rafId = requestAnimationFrame(tick);
      return;
    }
    if (!state.freqBuf || state.freqBuf.length !== state.analyser.frequencyBinCount) state.freqBuf = new Uint8Array(state.analyser.frequencyBinCount);
    const buf = state.freqBuf;
    state.analyser.getByteFrequencyData(buf);
    let sum = 0;
    for (let i = 0; i < buf.length; i++) sum += buf[i];
    const avg = sum / buf.length / 255;
    setPulseVar(Math.min(1, Math.max(0, avg * 1.8)));
    state.rafId = requestAnimationFrame(tick);
  }
  function startFallback(): void {
    if (state.fallbackTimer) return;
    state.fallbackTimer = setInterval(() => {
      // No consumer (minimal theme, silent) or hidden page: skip work, keep the timer alive.
      if (!pulseNeeded() || document.hidden) return;
      state.fallbackPhase += 0.05;
      setPulseVar(0.4 * (Math.sin(state.fallbackPhase * 1.4) * 0.5 + 0.5));
    }, 50);
  }
  function stopFallback(): void {
    if (state.fallbackTimer) {
      clearInterval(state.fallbackTimer);
      state.fallbackTimer = null;
    }
  }

  function ensureCtx(): AudioContext {
    if (state.ctx) return state.ctx;
    const ctx = deps.audioContext();
    if (!ctx) throw new Error("AudioContext 不可用");
    state.ctx = ctx;
    const master = ctx.createGain();
    master.gain.value = 1;
    const analyser = ctx.createAnalyser();
    analyser.fftSize = 256;
    master.connect(analyser);
    analyser.connect(ctx.destination);
    state.master = master;
    state.analyser = analyser;
    return ctx;
  }
  function ensureDeck(k: string): AmbientDeck | null {
    const d = deckOf(k);
    if (!d) return null;
    if (d.el) return d;
    const ctx = ensureCtx();
    d.el = deps.audioElement();
    d.el.loop = true;
    d.el.preload = "auto";
    d.el.crossOrigin = "anonymous";
    d.el.volume = 1;
    d.gain = ctx.createGain();
    d.gain.gain.value = 0;
    ctx.createMediaElementSource(d.el).connect(d.gain);
    d.gain.connect(state.master);
    return d;
  }
  function ramp(k: string, to: number): void {
    const d = deckOf(k);
    const ctx = state.ctx;
    if (!d || !d.gain || !ctx) return;
    const now = ctx.currentTime;
    try {
      d.gain.gain.cancelScheduledValues(now);
      d.gain.gain.setValueAtTime(d.gain.gain.value, now);
      d.gain.gain.linearRampToValueAtTime(to, now + MIXER_FADE);
    } catch (e) {
      d.gain.gain.value = to;
    }
  }
  function targetGain(k: string): number {
    const d = deckOf(k);
    return enabled() && d ? d.vol : 0;
  }

  // Pause is deferred past the fade; the timer lives on the deck so a switch or replay cancels it
  // instead of pausing the freshly started element.
  function pauseDeck(k: string): void {
    const d = deckOf(k);
    if (!d) return;
    if (d.pauseTimer) {
      clearTimeout(d.pauseTimer);
      d.pauseTimer = null;
    }
    if (d.el && !d.el.paused) {
      d.pauseTimer = setTimeout(() => {
        d.pauseTimer = null;
        if (d.el) {
          try {
            d.el.pause();
          } catch (e) {
            /* already detached */
          }
        }
      }, MIXER_FADE * 1000 + 60);
    }
  }
  // Immediate mute and stop — the panic path, no fade tail.
  function hardStop(k: string): void {
    const d = deckOf(k);
    if (!d) return;
    if (d.pauseTimer) {
      clearTimeout(d.pauseTimer);
      d.pauseTimer = null;
    }
    if (d.switchTimer) {
      clearTimeout(d.switchTimer);
      d.switchTimer = null;
    }
    if (d.gain && state.ctx) {
      try {
        d.gain.gain.cancelScheduledValues(state.ctx.currentTime);
        d.gain.gain.value = 0;
      } catch (e) {
        /* a detached context is already silent */
      }
    }
    if (d.el && !d.el.paused) {
      try {
        d.el.pause();
      } catch (e) {
        /* already detached */
      }
    }
  }

  function playDeck(k: string): void {
    const d = deckOf(k);
    if (!d || !d.id || !enabled()) return;
    if (d.pauseTimer) {
      clearTimeout(d.pauseTimer);
      d.pauseTimer = null;
    }
    const ready = ensureDeck(k);
    if (!ready || !ready.el) return;
    const t = findTrack(k, d.id);
    if (!t) return;
    const url = "/assets/ambient/" + t[2];
    if (!ready.el.src || !ready.el.src.endsWith(t[2])) ready.el.src = url;
    const ctx = state.ctx;
    if (ctx && ctx.state === "suspended") ctx.resume().catch(() => {});
    // The epoch guard: play() is async, and by the time it lands this deck may have been stopped,
    // switched or panic-muted. In those cases the volume must not come back, or panic would not stick.
    const ep = ++d.epoch;
    ready.el.play().then(() => {
      if (ep !== d.epoch || !d.id || !enabled()) return;
      state.pendingStart = false;
      ramp(k, targetGain(k));
    }).catch(() => {
      if (ep !== d.epoch) return;
      state.pendingStart = true; // retry after the first gesture
      startFallback();
    });
  }
  function silenceDeck(k: string, opts?: { clear?: boolean }): void {
    const d = deckOf(k);
    if (!d) return;
    d.epoch++;
    ramp(k, 0);
    pauseDeck(k);
    if (opts && opts.clear) d.id = null;
  }

  // Set a deck (id=null stops it); vol optional 0..1.
  function set(k: string, id: string | null, vol?: unknown): AmbientState {
    const d = deckOf(k);
    if (!d) return get();
    const volNum = clampVolume(vol);
    if (volNum !== null) d.vol = volNum;
    const nextId = id === null ? null : findTrack(k, id) ? id : null;
    const changed = nextId !== d.id;
    d.id = nextId;
    writeDeck(k === "amb" ? AUDIO_LS_AMB : AUDIO_LS_MUS, d);
    if (!d.id) {
      silenceDeck(k, { clear: false });
    } else if (changed) {
      // Switch: fade out, swap source, fade in. The timer lives on the deck so rapid clicks queue
      // cleanly instead of fighting.
      if (d.switchTimer) {
        clearTimeout(d.switchTimer);
        d.switchTimer = null;
      }
      if (d.el && !d.el.paused) {
        ramp(k, 0);
        d.switchTimer = setTimeout(() => {
          d.switchTimer = null;
          const deck = deckOf(k);
          if (deck && deck.id) playDeck(k);
        }, MIXER_FADE * 1000 + 40);
      } else {
        playDeck(k);
      }
    } else if (!d.el || d.el.paused) {
      playDeck(k);
    } else if (volNum !== null) {
      ramp(k, targetGain(k));
    }
    syncPulseLoop();
    return emit();
  }
  // Agent-tag entry: deck may be 'amb' | 'mus' | 'voice' (voice aliases the breath pad on amb).
  function tag(deck: string, id?: string, vol?: unknown): AmbientState {
    if (deck === "voice") return set("amb", id || VOICE_DEFAULT, vol);
    if (deck === "amb" || deck === "mus") return set(deck, id || null, vol);
    return get();
  }
  // Stop both decks and clear their selection ({ fade:false } = immediate, for panic).
  function stopAll(opts?: { fade?: boolean }): AmbientState {
    const fade = !opts || opts.fade !== false;
    for (const k of ["amb", "mus"]) {
      const d = deckOf(k);
      if (!d) continue;
      d.id = null;
      writeDeck(k === "amb" ? AUDIO_LS_AMB : AUDIO_LS_MUS, d);
      if (fade) silenceDeck(k);
      else {
        d.epoch++;
        hardStop(k);
      }
    }
    syncPulseLoop();
    return emit();
  }
  function setEnabled(on: boolean): AmbientState {
    storageSet(AUDIO_LS_ENABLED, on ? "1" : "0");
    if (document.body) document.body.dataset.audioDisabled = String(!on);
    if (on) {
      for (const k of ["amb", "mus"]) {
        const d = deckOf(k);
        if (d && d.id) playDeck(k);
      }
    } else {
      for (const k of ["amb", "mus"]) {
        const d = deckOf(k);
        if (!d) continue;
        d.epoch++;
        silenceDeck(k);
      }
    }
    syncPulseLoop();
    return emit();
  }
  function setVolume(k: string, v: unknown): AmbientState {
    const vol = clampVolume(v);
    const d = deckOf(k);
    if (!d || vol === null) return get();
    d.vol = vol;
    writeDeck(k === "amb" ? AUDIO_LS_AMB : AUDIO_LS_MUS, d);
    if (d.gain) ramp(k, targetGain(k));
    return emit();
  }
  function get(): AmbientState {
    return {
      enabled: enabled(),
      playing: anyPlaying(),
      amb: { id: decks.amb.id, vol: decks.amb.vol },
      mus: { id: decks.mus.id, vol: decks.mus.vol },
    };
  }
  function emit(): AmbientState {
    const detail = get();
    deps.dispatch("ambient:changed", detail);
    return detail;
  }
  function syncPulseLoop(): void {
    if (anyPlaying() && state.unlocked && fxRich()) {
      stopFallback();
      setPulseClass(true);
      if (!state.rafId) tick();
    } else {
      if (state.rafId) {
        cancelAnimationFrame(state.rafId);
        state.rafId = null;
      }
      setPulseClass(false);
      if (!fxRich()) setPulseVar(0); // pin a static value; the style tree must not jitter
      else if (state.unlocked) startFallback();
    }
  }
  function unlock(): void {
    if (state.unlocked) return;
    state.unlocked = true;
    if (state.pendingStart || anyPlaying()) {
      for (const k of ["amb", "mus"]) {
        const d = deckOf(k);
        if (d && d.id) playDeck(k);
      }
    }
    syncPulseLoop();
  }
  // Before the first gesture, keep the CSS sway going so --pulse still has a rhythm.
  setTimeout(() => {
    if (!state.unlocked) startFallback();
  }, 400);
  // Low-fx tier pins a static --pulse once at startup. An unwritten variable invalidates every
  // calc() that uses it (the glow disappears); one fixed write is deterministic and free after.
  try {
    if (!fxRich()) setPulseVar(0.35);
  } catch (e) {
    /* a page without <html> styling still plays audio */
  }

  return {
    get: get,
    set: set,
    tag: tag,
    stopAll: stopAll,
    setEnabled: setEnabled,
    setVolume: setVolume,
    unlock: unlock,
    tracks: THEME_TRACKS,
    findTrack: findTrack,
    trackLabel: trackLabel,
    // Debug-only: live mixer state (context, per-deck position and gain).
    _debug: function (): MixerDebug {
      const snap = (k: string): MixerDeckDebug => {
        const d = deckOf(k);
        if (!d) return { id: null, paused: null, t: null, gain: null };
        return {
          id: d.id,
          paused: d.el ? d.el.paused : null,
          t: d.el ? Math.round(d.el.currentTime * 100) / 100 : null,
          gain: d.gain ? Math.round(d.gain.gain.value * 1000) / 1000 : null,
        };
      };
      return {
        ctx: state.ctx ? state.ctx.state : null,
        unlocked: state.unlocked,
        pendingStart: state.pendingStart,
        amb: snap("amb"),
        mus: snap("mus"),
      };
    },
  };
}
