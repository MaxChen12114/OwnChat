/**
 * The i18n DOM half's mutable flags: the dictionary load guard, the "we are the ones mutating"
 * guard that keeps the observer from translating its own writes, and the pending batch the
 * observer debounces.
 *
 * Why a separate object: the walker, the dictionary loader, the observer and the product all touch
 * at least one of these, and threading four booleans through every factory argument would hide
 * which one owns the invariant. One record, one owner per field, documented here.
 * @module lib/i18n/state
 */

/** Shared UI state for one page's i18n pass. */
export interface I18nUiState {
  /** True while the dictionary `<script>` is in flight. */
  loading: boolean;
  /** True while the pass itself is writing, so the observer ignores those mutations. */
  applying: boolean;
  /** Nodes queued by the observer; null when no batch is open. */
  pending: Node[] | null;
  /** Handle of the 40 ms batch timer; null when none is scheduled. */
  pendingTimer: unknown;
}

/**
 * Create the state record.
 * @returns A fresh state with no load, no batch and no timer.
 */
export function createI18nUiState(): I18nUiState {
  return { loading: false, applying: false, pending: null, pendingTimer: null };
}
