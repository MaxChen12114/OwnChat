/**
 * Put the values back in what a vendor answered, including the ways a model mis-writes a
 * placeholder: dropped braces, spaces, percent-encoding, HTML entities or a case change.
 * Literal transcription of internal/redact/redact.go's "restoring" section. shape.go is outside
 * the snapshot, so made-up keys are passed through unchanged and shapeTail is zero.
 * @module services/gateway/redact/restore
 */

import { isRecord } from "../ir-core.ts";
import { isLetter, encodedBefore, isWordByte, placeholderBody } from "./words.ts";
import { maxKind } from "./rules.ts";
import type { PlaceholderStore } from "./tag.ts";

/** The ways a model writes a placeholder's braces back. Ported from internal/redact/redact.go:openBraces/closeBraces/braceSpaces. */
export const openBraces: readonly string[] = [`\\{`, "{", "%7B", "%7b", "&#123;", "&#x7b;", "&#x7B;", "&lbrace;", "&lcub;"];
/** The ways a model writes a placeholder's braces back. Ported from internal/redact/redact.go:openBraces/closeBraces/braceSpaces. */
export const closeBraces: readonly string[] = [`\\}`, "}", "%7D", "%7d", "&#125;", "&#x7d;", "&#x7D;", "&rbrace;", "&rcub;"];
/** The ways a model writes a placeholder's braces back. Ported from internal/redact/redact.go:openBraces/closeBraces/braceSpaces. */
export const braceSpaces: readonly string[] = [" ", "\t", "%20"];

/** The longest placeholder Mask writes. Ported from internal/redact/redact.go:maxPlaceholder. */
export const maxPlaceholder: number = "{{".length + maxKind + "_".length + 8 + "}}".length;

/** A string quoted as JSON, without its quotes. Ported from internal/redact/redact.go:jsonEscape. */
export function jsonEscape(s: string): string {
  const q = JSON.stringify(s);
  return q.slice(1, q.length - 1);
}

/** canonical is the placeholder Mask wrote for body, whatever its case. Ported from internal/redact/redact.go:canonical. */
export function canonical(body: string): string {
  const cut = body.length - 8;
  return "{{" + body.slice(0, cut).toUpperCase() + body.slice(cut).toLowerCase() + "}}";
}

/** How a brace written as t is encoded. Ported from internal/redact/redact.go:encodedAs. */
function encodedAs(t: string): number {
  return t[0] === "%" || t[0] === "&" ? t.charCodeAt(0) : 0;
}

/** The result of widening over spaces and braces. */
interface Widened {
  readonly end: number;
  readonly n: number;
  readonly enc: number;
  readonly md: boolean;
}

/** Go from i back or on over spaces and up to two braces. Ported from internal/redact/redact.go:widen. */
export function widen(s: string, i: number, dir: number, bs: readonly string[]): Widened {
  const next = (ts: readonly string[]): string => {
    for (const t of ts) {
      if (dir < 0 && s.slice(0, i).endsWith(t) || dir > 0 && s.startsWith(t, i)) return t;
    }
    return "";
  };
  let enc = 0;
  let md = false;
  for (let t = next(braceSpaces); t !== ""; t = next(braceSpaces)) {
    i += dir * t.length;
    if (t.length > 1) enc = "%".charCodeAt(0);
  }
  let n = 0;
  for (; n < 2; n++) {
    const t = next(bs);
    if (t === "") break;
    i += dir * t.length;
    enc = Math.max(enc, encodedAs(t));
    md = md || t[0] === "\\";
  }
  return { end: i, n, enc, md };
}

/** Widen a placeholder's body over the braces and spaces around it. Ported from internal/redact/redact.go:braces. */
export function braces(s: string, a: number, z: number): readonly [number, number, number] {
  const left = widen(s, a, -1, openBraces);
  const right = widen(s, z, 1, closeBraces);
  let la = left.end;
  let l = left.n;
  let lenc = left.enc;
  let rz = right.end;
  let r = right.n;
  let renc = right.enc;
  if (left.md && !right.md) {
    const plain = widen(s, a, -1, openBraces.slice(1));
    la = plain.end;
    l = plain.n;
    lenc = plain.enc;
  }
  if (right.md && !left.md) {
    const plain = widen(s, z, 1, closeBraces.slice(1));
    rz = plain.end;
    r = plain.n;
    renc = plain.enc;
  }
  let enc = 0;
  if (l === 2 || l === 1 && r >= 1) {
    a = la;
    enc = lenc;
  }
  if (r === 2 || r === 1 && l >= 1) {
    z = rz;
    enc = Math.max(enc, renc);
  }
  return [a, z, enc];
}

/** Put the values back in s. Ported from internal/redact/redact.go:Restore/restore. */
export function restore(s: string, escaped: boolean, store: PlaceholderStore, put?: Map<string, number>, unresolved?: { n: number }): string {
  if (unresolved !== undefined) unresolved.n += store.unresolvedIn(s);
  if (!store.holding()) return s;
  const text = restoreShapes(s);
  if (!text.includes("_")) return text;
  const scan = new RegExp(placeholderBody.source, "g");
  let last = 0;
  let out = "";
  for (let m = scan.exec(text); m !== null; m = scan.exec(text)) {
    let a = m.index;
    let z = m.index + m[0].length;
    if (a >= 2 && text[a - 2] === "%" && text[a - 1] === "7" && (text[a] === "B" || text[a] === "b") && a + 1 < z && isLetter(text[a + 1] ?? "")) a++;
    if (a < last || a > 0 && isWordByte(text[a - 1]) && !encodedBefore(text.slice(0, a)) || z < text.length && isWordByte(text[z] ?? "")) continue;
    const p = canonical(text.slice(a, z));
    const value = store.value(p);
    if (value === undefined) continue;
    const widened = braces(text, a, z);
    a = widened[0];
    z = widened[1];
    if (a < last) continue;
    if (put !== undefined) put.set(p, (put.get(p) ?? 0) + 1);
    out += text.slice(last, a);
    let v = value;
    if (widened[2] === "%".charCodeAt(0)) v = encodeURIComponent(v);
    else if (widened[2] === "&".charCodeAt(0)) v = htmlEscape(v);
    if (escaped) v = jsonEscape(v);
    out += v;
    last = z;
  }
  if (last === 0) return text;
  return out + text.slice(last);
}

/** html.EscapeString, for a value put back inside an HTML entity's braces. */
function htmlEscape(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/'/g, "&#39;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&#34;");
}

/** Made-up keys are Shape's; shape.go is outside the snapshot, so they pass through. */
function restoreShapes(s: string): string {
  return s;
}

/** A tail from { or {{ on: spaces, a placeholder's body or its start, and at most one }. Ported from internal/redact/redact.go:braceTail. */
export function braceTail(s: string): number {
  const i = s.lastIndexOf("{");
  if (i < 0) return 0;
  let at = i;
  if (at > 0 && s[at - 1] === "{") at--;
  const t = s.slice(at);
  if (t.length >= maxPlaceholder + 4 || t.includes("}}")) return 0;
  let body = t.replace(/^\{+/, "").replace(/^[ \t]+/, "");
  if (body === "") return t.length;
  const c = body[0];
  if (c === undefined || !(c >= "A" && c <= "Z" || c >= "a" && c <= "z")) return 0;
  let j = 0;
  while (j < body.length && /[A-Za-z0-9_]/.test(body[j])) j++;
  const rest = body.slice(j).replace(/^[ \t]+/, "");
  if (rest !== "" && rest !== "}") return 0;
  const head = body.slice(0, j);
  const found = placeholderBody.findStringIndex(head);
  if (j < body.length && (found === undefined || head.slice(found[0], found[1]) !== head)) return 0;
  return t.length;
}

/** encodedTail is braceTail for braces written another way. Ported from internal/redact/redact.go:encodedTail. */
export function encodedTail(s: string): number {
  const w = s.slice(Math.max(0, s.length - 3 * maxPlaceholder - 16));
  if (!/[%&\\]/.test(w)) return 0;
  const plain: string[] = [];
  const at: number[] = [];
  let part = -1;
  const tokens: readonly (readonly string[])[] = [openBraces, closeBraces, braceSpaces];
  for (let j = 0; j < w.length;) {
    let c = "";
    let n = 0;
    for (let k = 0; k < tokens.length; k++) {
      const ts = tokens[k];
      if (ts === undefined) continue;
      for (const t of ts) {
        if (t.length > 1 && w.startsWith(t, j)) {
          c = ["{", "}", " "][k] ?? "";
          n = t.length;
          break;
        }
      }
      if (n > 0) break;
    }
    if (n === 0) {
      for (const ts of tokens.slice(0, 2)) {
        for (const t of ts) {
          if (t.length > w.length - j && t.startsWith(w.slice(j))) part = j;
        }
      }
      if (part >= 0) break;
      c = w[j] ?? "";
      n = 1;
    }
    plain.push(c);
    at.push(j);
    j += n;
  }
  if (part < 0) {
    const n = braceTail(plain.join(""));
    if (n > 0) return w.length - (at[plain.length - n] ?? 0);
    return 0;
  }
  let hold = w.length - part;
  const n = braceTail(plain.join(""));
  if (n > 0) hold = w.length - (at[plain.length - n] ?? 0);
  at.push(part);
  for (const c of ["{", "}", " "]) {
    const k = braceTail([...plain, c].join(""));
    if (k > 0) hold = Math.max(hold, w.length - (at[plain.length + 1 - k] ?? 0));
  }
  return hold;
}

/** The last word of s, where it may be the start of a placeholder's body. Ported from internal/redact/redact.go:wordTail. */
export function wordTail(s: string, store: PlaceholderStore): number {
  let i = s.length;
  while (i > 0 && /[A-Za-z0-9_]/.test(s[i - 1])) i--;
  const w = s.slice(i);
  if (w === "" || w.length > maxKind + 9 || !(w[0] >= "A" && w[0] <= "Z")) return 0;
  const upper = w.toUpperCase();
  for (const kind of store.allKinds()) {
    const k = kind + "_";
    if (k.startsWith(upper)) return w.length;
    if (upper.startsWith(k) && upper.length - k.length <= 8 && upper.slice(k.length).toLowerCase().replace(/[abcdefghijklmnopqrstuvwxyz234567]/g, "") === "") return w.length;
  }
  return 0;
}

/** How much of the end of s may be the start of a placeholder the next piece finishes. Ported from internal/redact/redact.go:partialTail. */
export function partialTail(s: string, store: PlaceholderStore): number {
  const braces = Math.max(braceTail(s), encodedTail(s));
  if (braces > 0) return braces;
  return Math.max(wordTail(s, store), 0);
}

/** Restore a whole JSON reply, string by string. Stands in for redact.go's restoreJSON (outside the snapshot). */
export function restoreJSON(s: string, store: PlaceholderStore, put?: Map<string, number>, unresolved?: { n: number }): string {
  const walk = (v: unknown): unknown => {
    if (typeof v === "string") return restore(v, true, store, put, unresolved);
    if (Array.isArray(v)) return v.map(walk);
    if (isRecord(v)) {
      const out: Record<string, unknown> = {};
      for (const k of Object.keys(v)) {
        const item = v[k];
        out[k] = walk(item);
      }
      return out;
    }
    return v;
  };
  try {
    const parsed: unknown = JSON.parse(s);
    return JSON.stringify(walk(parsed));
  } catch {
    return restore(s, false, store, put, unresolved);
  }
}
