/**
 * The quick panel's shared state: the last prompt built for each kind.
 *
 * It outlives a single action because the favourite button uses it as the caption, and it is the
 * one piece the actions factory and the mount need to agree on. Keeping it in a factory (instead of
 * a module-level `let`) lets a test build a second panel without sharing the map.
 * @module services/image/quickgen/state
 */
import type { QuickKind } from "../quickgen";

/** One panel's state. */
export interface QuickgenState {
  /** The most recent prompt per kind; absent until that kind has been generated or edited. */
  lastPrompt: Partial<Record<QuickKind, string>>;
}

/** @returns A fresh state object: nothing generated yet. */
export function createQuickgenState(): QuickgenState {
  return { lastPrompt: {} };
}
