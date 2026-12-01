/**
 * Read-side coercion helpers for the dev console slice: the four `unknown`-to-shape bridges the
 * capture ring, the panel and the I/O tools share.
 *
 * They live in their own module because each of them is a rule, not a helper: `recOf` copies only
 * own enumerable string keys (an array yields `{}`, which is exactly how the inspector treats a
 * malformed payload), and `numOr` treats `NaN`/`Infinity` as a miss. Duplicating either rule in a
 * second file would let the ring and the panel disagree about the same record.
 * @module services/dev/console/values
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

/** True for a non-null, non-array object; the predicate form lets a caller keep the narrowed value. */
export function isPlainRecord(v: unknown): v is Record<string, unknown> {
  return !!v && typeof v === "object" && !Array.isArray(v);
}

export function strOf(v: unknown): string {
  return typeof v === "string" ? v : "";
}

export function numOr(v: unknown, d: number): number {
  return typeof v === "number" && isFinite(v) ? v : d;
}
