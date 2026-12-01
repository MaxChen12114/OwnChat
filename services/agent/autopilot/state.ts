/**
 * The autopilot run's mutable state: the segment counter, the end reason, the pending resume latch
 * and the tick subscribers.
 *
 * A factory rather than module `let`s because the old wiring kept them in one IIFE per page. Field
 * names keep the wiring's underscores (`_abort`, `_resume`, `_nextUserText`) so the loop reads in
 * place and a reviewer can diff the two implementations line by line.
 * @module services/agent/autopilot/state
 */

/** One tick snapshot: exactly what the settings card and `getState()` read. */
export interface AutopilotSnapshot {
  state: string;
  seg: number;
  endReason: string;
  mode: string;
  auto: string;
}

export type AutopilotTickHandler = (snapshot: AutopilotSnapshot) => void;

export interface AutopilotState {
  /** idle | running | paused | ended */
  state: string;
  seg: number;
  endReason: string;
  _abort: boolean;
  /** Resolver of the half-auto pause; non-null only while a run waits for the user's pick. */
  _resume: (() => void) | null;
  /** The user's own continuation text, consumed by the next segment (any truthy chip value). */
  _nextUserText: unknown;
  readonly _tickHandlers: AutopilotTickHandler[];
}

/**
 * @returns A fresh idle state object for one autopilot instance.
 */
export function createAutopilotState(): AutopilotState {
  return {
    state: "idle",
    seg: 0,
    endReason: "",
    _abort: false,
    _resume: null,
    _nextUserText: null,
    _tickHandlers: [],
  };
}
