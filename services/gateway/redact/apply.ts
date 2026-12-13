/**
 * Turn the spans the finders reported into the text a vendor sees. Overlaps go to the first
 * and longest span, a value on the Never mask list goes as written, Warn records without
 * masking and Block masks. Literal transcription of internal/redact/redact.go:apply and its
 * allow/wildcard helpers.
 * @module services/gateway/redact/apply
 */

import { placeholderRe, type PlaceholderStore, type TagPorts } from "./tag.ts";
import { kindCats, type RedactHit, type Options, type Span, ByWord, ByYours, Warn, Block } from "./types.ts";

/** The Never-mask memory, standing in for redact.go's allowkept.go helpers. */
export interface AllowKeptPorts {
  /** the hash of a text sent on a route, with bit 0 set */
  textOf(route: string, s: string): number;
  maskedBefore(text: number, v: string): boolean;
  keepMasked(text: number, v: string): void;
}

/** In-memory Never-mask memory; a fresh one per gateway. */
export function newAllowKept(): AllowKeptPorts {
  const hashes = new Map<string, number>();
  const kept = new Map<number, Set<string>>();
  const textOf = (route: string, s: string): number => {
    const key = route + "\u0000" + s;
    let h = hashes.get(key);
    if (h === undefined) {
      h = 0;
      for (let i = 0; i < s.length; i++) h = (Math.imul(h, 31) + s.charCodeAt(i)) | 0;
      hashes.set(key, h);
    }
    return h | 1;
  };
  return {
    textOf,
    maskedBefore(text: number, v: string): boolean {
      return kept.get(text)?.has(v) === true;
    },
    keepMasked(text: number, v: string): void {
      const set = kept.get(text) ?? new Set<string>();
      set.add(v);
      kept.set(text, set);
    },
  };
}

/** minLiteral is how many characters besides * a pattern needs. Ported from internal/redact/redact.go:minLiteral. */
export const minLiteral: number = 4;

/** Whether a Never mask value is a pattern. Ported from internal/redact/redact.go:wildcard. */
export function wildcard(a: string): boolean {
  return a.includes("*") && a.length - a.split("*").length + 1 >= minLiteral;
}

/** Which kinds a pattern may let go. Ported from internal/redact/redact.go:wildKind. */
export function wildKind(kind: string): boolean {
  return kindCats[kind] === true || kind === "SECRET";
}

/** Match a pattern, with * standing for any run, ignoring case. Ported from internal/redact/redact.go:wildcardEqual. */
export function wildcardEqual(pattern: string, v: string): boolean {
  const parts = pattern.toLowerCase().split("*");
  const lower = v.toLowerCase();
  const head = parts[0];
  const tail = parts[parts.length - 1];
  if (head === undefined || tail === undefined) return false;
  if (lower.length < head.length + tail.length || !lower.startsWith(head) || !lower.endsWith(tail)) return false;
  let rest = lower.slice(head.length, lower.length - tail.length);
  for (let i = 1; i < parts.length - 1; i++) {
    const p = parts[i];
    if (p === undefined) return false;
    const k = rest.indexOf(p);
    if (k < 0) return false;
    rest = rest.slice(k + p.length);
  }
  return true;
}

/** Whether the user lets v, found as kind, go as written. Ported from internal/redact/redact.go:Options.allows. */
export function allows(o: Options, kind: string, v: string): boolean {
  for (const raw of o.Allow) {
    const a = raw.trim();
    if (a === "") continue;
    if (a.toLowerCase() === v.toLowerCase()) return true;
    if (wildcard(a) && wildKind(kind) && wildcardEqual(a, v)) return true;
  }
  return false;
}

/** Spans inside a placeholder already in the text, or a made-up key, are not masked again. Stands in for redact.go:outsideShapes. */
function outsideShapes(s: string, found: readonly Span[]): Span[] {
  const marks: Array<readonly [number, number]> = [];
  const scan = new RegExp(placeholderRe.source, "g");
  for (let m = scan.exec(s); m !== null; m = scan.exec(s)) marks.push([m.index, m.index + m[0].length]);
  return found.filter((f) => !marks.some(([a, b]) => f.start < b && f.end > a));
}

/** Swap each of found in s for what put makes of its value. Ported from internal/redact/redact.go:apply. */
export async function apply(
  s: string,
  found: readonly Span[],
  put: (kind: string, v: string) => Promise<string>,
  o: Options,
  ports: TagPorts,
  store: PlaceholderStore,
  allowKept: AllowKeptPorts,
): Promise<{ readonly text: string; readonly count: number }> {
  if (found.length === 0) return { text: s, count: 0 };
  let spans = outsideShapes(s, found);
  if (s.includes("{{")) {
    const scan = new RegExp(placeholderRe.source, "g");
    for (let m = scan.exec(s); m !== null; m = scan.exec(s)) {
      spans = spans.filter((f) => !(f.start < m.index + m[0].length && f.end > m.index));
    }
    if (spans.length === 0) return { text: s, count: 0 };
  }
  // first to start, then longest, wins; a tie keeps the finder's order
  const sorted = spans.slice().sort((a, b) => a.start !== b.start ? a.start - b.start : b.end - a.end);
  let out = "";
  let last = 0;
  let next = 0;
  let n = 0;
  let kept = 0;
  const remember = o.sent && o.Route !== "";
  let text = 0;
  const textOf = (): number => {
    if (text === 0) text = allowKept.textOf(o.Route, s) | 1;
    return text;
  };
  for (const f of sorted) {
    if (f.start < next || f.start < kept && f.by !== ByWord) continue;
    const v = s.slice(f.start, f.end);
    const kind = f.by === ByYours ? "" : f.kind;
    if (f.by !== ByWord && allows(o, kind, v) && (!remember || !allowKept.maskedBefore(textOf(), v))) {
      kept = Math.max(kept, f.end);
      continue;
    }
    next = f.end;
    let act = o.Actions[f.kind];
    if (act !== Warn && act !== Block) act = "";
    const hint = store.hint(f.kind, v);
    let h: RedactHit = { Kind: f.kind, By: f.by, Placeholder: "", Action: act, Head: hint.head, Len: hint.n };
    if (act === Warn) {
      if (o.Seen !== undefined) {
        h = { ...h, Placeholder: await store.tag(f.kind, v, ports) };
        o.Seen(h);
      }
      continue;
    }
    out += s.slice(last, f.start);
    const p = await put(f.kind, v);
    h = { ...h, Placeholder: p };
    out += f.bare ? `"` + p + `"` : p;
    if (remember) allowKept.keepMasked(textOf(), v);
    if (o.Seen !== undefined) o.Seen(h);
    last = f.end;
    n++;
  }
  out += s.slice(last);
  return { text: out, count: n };
}
