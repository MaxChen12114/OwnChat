/**
 * Read-side helpers for the attachments slice: the coercion rules the storage adapter and the
 * renderer share, plus the one `console.warn` wrapper the original wiring used.
 * @module services/ui/attachments/values
 */

/** unknown to array, narrowed without an assertion. */
export function arrOf(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}

/** Read-side bridge from unknown to a plain record; arrays, nulls and scalars yield an empty one. */
export function recOf(v: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (v && typeof v === "object" && !Array.isArray(v)) {
    for (const [k, x] of Object.entries(v)) out[k] = x;
  }
  return out;
}

/** True for a non-null, non-array object; the predicate keeps the narrowed value. */
export function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function strOf(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function numOr(v: unknown, d: number): number {
  return typeof v === "number" && isFinite(v) ? v : d;
}

/** The original `warn` wrapper: a broken console must never break an attachment operation. */
export function warn(message: string, error?: unknown): void {
  try {
    console.warn("[attachments] " + message, error);
  } catch (e) {
    /* no console, no warning */
  }
}
