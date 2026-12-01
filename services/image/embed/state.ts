/**
 * The workshop's shared mutable state, in one object.
 *
 * Three pieces outlive a single render and are read from more than one module: the mode the two
 * tabs switch between, the mask node the shell builds once and reuses, and the abort flag the edit
 * poll checks on every tick. Keeping them in a factory (instead of module-level `let`s) is what lets
 * the slice be one product per page and lets a test build a second one without sharing a flag.
 * @module services/image/embed/state
 */
import type { El } from "./deps";

/** `z` is 文生图; `edit` is 改图. */
export type StudioMode = "z" | "edit";

/** One workshop's state. */
export interface StudioState {
  mode: StudioMode;
  /** The modal shell; null until `open` builds it. */
  mask: El | null;
  /** The edit poll's cancel token; `aborted` is set by the button, ESC never touches it. */
  poll: { aborted: boolean };
}

/**
 * @returns A fresh state object: text-to-image first, no shell, nothing cancelled.
 */
export function createStudioState(): StudioState {
  return { mode: "z", mask: null, poll: { aborted: false } };
}
