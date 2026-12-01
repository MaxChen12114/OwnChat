/**
 * Read-side helpers for the prompt-editor slice: the `unknown`-to-record bridges the library client,
 * the rule modules and the card/world panes share.
 * @module services/ui/prompt-editor/values
 */

/** Any loose JSON object, as read from localStorage or a file. */
export type Rec = Record<string, unknown>;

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

/** Array of records from an unknown store result: none of the dropped entries are objects. */
export function recordsOf(v: unknown): Array<Record<string, unknown>> {
  return arrOf(v).filter(isPlainRecord);
}

export function strOf(v: unknown): string {
  return typeof v === "string" ? v : "";
}

/** First key whose value is a non-blank string, trimmed. SillyTavern V1/V2 field aliases ride here. */
export function firstStr(rec: Rec, keys: string[]): string {
  for (const k of keys) {
    const v = rec[k];
    if (typeof v === "string" && v.trim()) return v.trim();
  }
  return "";
}
