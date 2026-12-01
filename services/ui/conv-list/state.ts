/**
 * The conversation list's mutable state: the two redraw gates' mirrors, the rename flag, the open
 * menu and the mounted list element.
 *
 * These were top-level `var`s in the old IIFE, so any function could read or overwrite them. They
 * live in one object now; the field names are the old identifiers, and passing this object is how a
 * module says "I own part of this state".
 * @module services/ui/conv-list/state
 */
import type { ConvListEl } from "./deps";

export interface ConvListState {
  /** Rendered-field signature of the last paint; "" forces the next paint. */
  lastSig: string;
  /** Raw session-store string snapshot (E-D: skip the full-store parse when unchanged). */
  lastRaw: string | null;
  /** Raw slot-metadata string snapshot. */
  lastMetaRaw: string | null;
  /** A rename input is open: no repaint until it commits. */
  renaming: boolean;
  /** The open ⋯ menu; a repaint would orphan it. */
  menuEl: ConvListEl | null;
  /** The mounted list element (the nav owns it after the first mount). */
  listEl: ConvListEl | null;
}

/** One fresh state object per product mount. */
export function createConvListState(): ConvListState {
  return {
    lastSig: "",
    lastRaw: null,
    lastMetaRaw: null,
    renaming: false,
    menuEl: null,
    listEl: null,
  };
}
