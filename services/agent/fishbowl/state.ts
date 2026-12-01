/**
 * The fishbowl run's mutable state: whose turn it is, how many rounds have run, the end card and the
 * subscriber list.
 *
 * A factory rather than module-level `let`s because the old wiring kept them in one IIFE per page;
 * two products in one realm (tests, or a host that reloads the service) must not share a round
 * counter. Field names are the old variable names on purpose — the loop reads them in place.
 * @module services/agent/fishbowl/state
 */

/** One tick snapshot, the same shape `getState()` and the `fishbowl:tick` detail carry. */
export interface FishbowlEndStats {
  totalRounds: number;
  endReason: string;
  endedAt: number;
  durationSec: number;
  topic: string;
  mode: string;
}

export interface FishbowlSnapshot {
  state: string;
  mode: string;
  round: number;
  max: number;
  topic: string;
  strategy: string;
  /** Whatever the picked card's `name` was; unknown on a hand-written card, exactly as before. */
  speakerName: unknown;
  endStats: FishbowlEndStats | null;
}

export type FishbowlTickHandler = (detail: FishbowlSnapshot) => void;

export interface FishbowlState {
  /** idle | running | paused | ended */
  state: string;
  currentRound: number;
  speakerIndex: number;
  abortFlag: boolean;
  /** The last picked card's `name`; unknown because a malformed card may carry no name. */
  lastSpeaker: unknown;
  /** A consumed-once `[next:X]` / `[召唤:X]` hint for the next pick. */
  lastNextHint: unknown;
  /** Consecutive AI-named relays; reset whenever round-robin fires. */
  relayStreak: number;
  /** Replaced (never spliced) by `onTick`'s unsubscribe, exactly like the old `listeners` variable. */
  listeners: FishbowlTickHandler[];
  /** v3 keeps the ended card on screen (no more forced reset to orchestrate). */
  endStats: FishbowlEndStats | null;
  /** "max" | "end-tag" | "error" | null (inferred in the loop's finally). */
  endReason: string | null;
  startedAt: number;
}

/**
 * @returns A fresh idle state object for one fishbowl instance.
 */
export function createFishbowlState(): FishbowlState {
  return {
    state: "idle",
    currentRound: 0,
    speakerIndex: 0,
    abortFlag: false,
    lastSpeaker: null,
    lastNextHint: null,
    relayStreak: 0,
    listeners: [],
    endStats: null,
    endReason: null,
    startedAt: 0,
  };
}
