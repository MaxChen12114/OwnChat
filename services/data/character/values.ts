/**
 * `unknown`-to-value helpers shared by the engine, the SQL store and the one-time migration.
 *
 * Why they are copied one field at a time instead of asserted: `typeof x === "object"` only narrows
 * to object, and an index read off that would be `any`; this is how the slice reads unknown JSON
 * without a cast. The four functions also make the corrupt-row rules explicit: arrays and scalars
 * are "not a record", never a throw.
 * @module services/data/character/values
 */

/**
 * unknown -> plain-object copy. Arrays, null and scalars all become null. Copied through
 * Object.entries rather than indexed, because `typeof x === "object"` only narrows to object and
 * an index read off that would be `any`.
 */
export function cardRecOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const out: Record<string, unknown> = {};
  const entries = Object.entries(value);
  for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  return out;
}

/** unknown -> fresh array; anything else becomes an empty one. Elements are not inspected. */
export function cardArrOf(value: unknown): unknown[] {
  if (!Array.isArray(value)) return [];
  const out: unknown[] = [];
  for (let i = 0; i < value.length; i++) out.push(value[i]);
  return out;
}

/** Strings pass through; everything else becomes "". */
export function cardStrOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

/** Trims a possibly-missing string field; non-strings read as "". */
export function cardTrimmed(value: unknown): string {
  return cardStrOf(value).trim();
}
