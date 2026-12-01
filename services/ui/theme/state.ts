/**
 * Mutable state of the dual-deck ambient mixer.
 *
 * The old wiring kept all of this inside one `Mixer` IIFE: two deck records, the AudioContext and
 * its master/analyser chain, the unlock gate, the pulse animation bookkeeping and the two timers.
 * The mixer factory now receives this object, so "what does a deck hold" is answered by one
 * interface instead of by reading a 300-line closure.
 *
 * Volume lives in the GainNode (`<audio>.volume` is pinned at 1); the deck record keeps the target
 * volume, the current element, its gain node and the two deferred timers (pause past the fade,
 * switch after the fade-out). The `epoch` counter is the stale-promise guard: `play()` resolves
 * after a stop/switch/panic may already have happened, and the volume must not come back.
 *
 * @module services/ui/theme/state
 */

/** One mixer deck: ambience (`amb`) or music (`mus`). */
export interface AmbientDeck {
  /** The selected track id, or null when the deck is stopped. */
  id: string | null;
  /** The `<audio>` element once this deck has played. */
  el: HTMLAudioElement | null;
  /** The deck's GainNode; null before the element is created. */
  gain: GainNode | null;
  /** Target volume 0..1 (the last explicit choice, kept across stops). */
  vol: number;
  /** Stale-promise guard: bumped by every stop/switch/panic. */
  epoch: number;
  /** Deferred pause past the fade tail. */
  pauseTimer: ReturnType<typeof setTimeout> | null;
  /** Deferred start after a fade-out switch. */
  switchTimer: ReturnType<typeof setTimeout> | null;
}

export interface MixerState {
  ctx: AudioContext | null;
  master: GainNode | null;
  analyser: AnalyserNode | null;
  /** The first user gesture has unlocked the AudioContext. */
  unlocked: boolean;
  /** The pulse rAF handle, or null when the loop is not running. */
  rafId: number | null;
  /** The CSS-sway fallback interval (before the first gesture / while silent). */
  fallbackTimer: ReturnType<typeof setInterval> | null;
  /** Phase accumulator for the fallback sway. */
  fallbackPhase: number;
  /** Playback was requested before the gesture unlock; retry after. */
  pendingStart: boolean;
  decks: { amb: AmbientDeck; mus: AmbientDeck };
  /** The last `--pulse` value written, so unchanged frames do not invalidate the style tree. */
  lastPulse: string;
  /** Reused analyser buffer: allocating per frame was pure garbage at 60fps. */
  freqBuf: Uint8Array<ArrayBuffer> | null;
}

/** One fresh mixer state per mount; the deck volume defaults are the shipped ones. */
export function createMixerState(): MixerState {
  return {
    ctx: null,
    master: null,
    analyser: null,
    unlocked: false,
    rafId: null,
    fallbackTimer: null,
    fallbackPhase: 0,
    pendingStart: false,
    decks: {
      amb: { id: null, el: null, gain: null, vol: 0.6, epoch: 0, pauseTimer: null, switchTimer: null },
      mus: { id: null, el: null, gain: null, vol: 0.35, epoch: 0, pauseTimer: null, switchTimer: null },
    },
    lastPulse: "",
    freqBuf: null,
  };
}
