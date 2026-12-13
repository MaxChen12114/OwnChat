/**
 * The masking pipeline: words and rules find spans, the model and remembered values add theirs,
 * JSON/escape guards cut the spans to safe text, and apply swaps the values out. Transcription
 * of internal/redact/redact.go:mask and its helpers. The Go files outside the reference
 * snapshot (known.go, shape.go, model.go, dateword.go, allowkept.go, fieldvalue.go) are named
 * and given the smallest behaviour their call sites need rather than invented rules.
 * @module services/gateway/redact/mask
 */

import { parseJson } from "../ir-core.ts";
import { apply, type AllowKeptPorts } from "./apply.ts";
import type { MemoPorts, RuleMemo } from "./memo.ts";
import type { RuleCompiler } from "./rules.ts";
import type { PlaceholderStore, Put, TagPorts } from "./tag.ts";
import {
  ByKnown, ByModel, ByWord, catPersonal, kindCats, span, type Found, type Options,
  type RuleMatcher, type Span,
} from "./types.ts";
import { AnyCases, containsAny, lowerASCII, wholeWord } from "./words.ts";

/** What a request's masking needs beyond the options. */
export interface MaskDeps {
  readonly rules: readonly RuleMatcher[];
  readonly ports: TagPorts;
  readonly store: PlaceholderStore;
  readonly compiler: RuleCompiler;
  readonly memo: RuleMemo;
  readonly memoPorts: MemoPorts;
  readonly anyCases: AnyCases;
  readonly allowed: AllowKeptPorts;
  readonly icann: (tld: string) => boolean;
  readonly sent: SentState;
}

/** The two "sent before on this route" memories, standing in for sentModel/sentKnown. */
export class SentState {
  private readonly model = new Map<string, readonly Span[]>();
  private readonly known = new Map<string, readonly Span[]>();

  /** Reuse what was found the last time this text was sent on the route. */
  spans(which: "model" | "known", text: string, o: Options, find: () => readonly Span[]): readonly Span[] {
    const key = o.Route + "\u0000" + o.ModelGeneration + "\u0000" + text;
    const map = which === "model" ? this.model : this.known;
    const hit = map.get(key);
    if (hit !== undefined) return hit;
    const found = find();
    if (o.Route !== "") map.set(key, found);
    return found;
  }
}

/** Whether o masks what a rule of category cat finds. Ported from internal/redact/redact.go:Options.covers. */
export function covers(o: Options, cat: string): boolean {
  if (cat === "") return o.Secrets;
  if (cat === catPersonal) return o.Personal;
  if (!o.Personal) return false;
  const on = o.Kinds[cat];
  return on === undefined ? false : on;
}

/** Ask the model once per distinct text, keeping what it found by text. Ported from internal/redact/redact.go:withModel. */
export async function withModel(o: Options, texts: readonly string[]): Promise<Options> {
  if (o.Model === undefined) return o;
  const found: Record<string, readonly Found[]> = { ...o.found };
  const missing = texts.filter((t) => found[t] === undefined);
  if (missing.length > 0) {
    const got = await o.Model(missing);
    for (let i = 0; i < missing.length; i++) found[missing[i] ?? ""] = got[i] ?? [];
  }
  return { ...o, found };
}

/** What the model found in raw. Ported from internal/redact/redact.go:modelSpans. */
export function modelSpans(raw: string, o: Options): readonly Span[] {
  const got = o.found[raw] ?? [];
  return got.map((f) => span(f.Start, f.End, f.Kind, ByModel, f.Score, false));
}

/** Values masked before that a text still carries. Stands in for redact.go:knownSpans. */
export function knownSpans(s: string, o: Options, deps: MaskDeps): readonly Span[] {
  const out: Span[] = [];
  for (const [p, v] of deps.store.entries()) {
    if (v.length < 2) continue;
    const cut = p.lastIndexOf("_");
    const kind = p.slice(2, cut);
    const at = s.indexOf(v);
    if (at >= 0) out.push(span(at, at + v.length, kind === "" ? "SECRET" : kind, ByKnown, 0, false));
  }
  return out;
}

/** A date written another way. dateword.go is outside the snapshot; no extra spans are added. */
export function dateSpans(_s: string, _w: string): readonly Span[] | undefined {
  return undefined;
}

/** Values the model has read since the text was last sent, made known without being masked here. Ported from internal/redact/redact.go:learnLate. */
export async function learnLate(raw: string, now: readonly Span[], kept: readonly Span[], o: Options, escaped: boolean, deps: MaskDeps): Promise<void> {
  const late = now.filter((f) => !kept.some((k) => k.start === f.start && k.end === f.end && k.kind === f.kind));
  if (late.length === 0) return;
  const spans = escaped ? outsideEscapes(raw, late) : late;
  noteScores(raw, spans);
  const seen: Options = { ...o, Seen: undefined };
  let put = deps.store.put(deps.ports, undefined);
  if (escaped) put = unescapedPut(put);
  await apply(raw, spans, put, seen, deps.ports, deps.store, deps.allowed);
}

/** Scores are kept for the routing trace; model.go's noteScores has no effect on the text. */
export function noteScores(_raw: string, _spans: readonly Span[]): void {}

/** Split a text into the spans its rules find. Ported from internal/redact/redact.go:ruleSpans. */
export function ruleSpans(s: string, o: Options, deps: MaskDeps): Promise<readonly Span[]> {
  return deps.memo.memo(s, o, deps.memoPorts, () => {
    if (s.length >= 256) deps.memo.ran();
    let all: readonly RuleMatcher[] = deps.rules;
    if (o.Secrets && o.Rules.length > 0) {
      all = [...deps.compiler.customRules(o.Rules), ...all];
    }
    const found: Span[] = [];
    const split: Span[] = [];
    let lower = "";
    for (const r of all) {
      if (!covers(o, r.cat)) continue;
      if (r.markers.length > 0 && !containsAny(s, r.markers)) continue;
      if (r.may !== undefined && !r.may(s)) continue;
      if (r.fold.length > 0) {
        if (lower === "") lower = lowerASCII(s);
        if (!containsAny(lower, r.fold)) continue;
      }
      for (const m of matches(r, s, lower)) {
        if (r.groups.length > 0) {
          let took = false;
          for (let g = 0; g < r.groups.length; g++) {
            const a = m[2 * g + 2];
            const b = m[2 * g + 3];
            const ok = r.groupOK[g];
            if (a !== undefined && b !== undefined && a >= 0 && takes(r, s, a, b, ok)) {
              found.push(span(a, b, r.groups[g] ?? "", r.yours ? "yours" : "rule", 0, false));
              took = true;
            }
          }
          if (took) {
            const a = m[2];
            const b = m[1];
            if (a !== undefined && b !== undefined) split.push(span(a, b, "", "", 0, false));
          }
          continue;
        }
        let a = m[0] ?? -1;
        let b = m[1] ?? -1;
        for (let g = 1; 2 * g + 1 < m.length; g++) {
          const ga = m[2 * g];
          if (ga !== undefined && ga >= 0) {
            a = ga;
            b = m[2 * g + 1] ?? b;
            break;
          }
          if (!r.anyGroup) break;
        }
        let ok = r.ok;
        if (r.fix !== undefined) {
          const fixed = r.fix(s, a, b);
          a = fixed[0];
          b = fixed[1];
          if (!fixed[2]) continue;
          ok = undefined;
        }
        if (takes(r, s, a, b, ok)) found.push(span(a, b, r.kind, r.yours ? "yours" : "rule", 0, false));
      }
    }
    for (const sp of split) {
      for (let i = found.length - 1; i >= 0; i--) {
        const f = found[i];
        if (f !== undefined && f.kind === "EMAIL" && f.start === sp.start && f.end <= sp.end) found.splice(i, 1);
      }
    }
    return found;
  });
}

/** Whether s[a:b] is a value r masks. Ported from internal/redact/redact.go:rule.takes. */
export function takes(r: RuleMatcher, s: string, a: number, b: number, ok: ((v: string) => boolean) | undefined): boolean {
  if (b <= a) return false;
  if (r.bound !== "" && (a > 0 && r.bound.includes(s[a - 1]) || b < s.length && r.bound.includes(s[b]))) return false;
  if (ok !== undefined && !ok(s.slice(a, b))) return false;
  return r.at === undefined || r.at(s, a, b);
}

/** All matches of r, or only around its fold markers when it reads a field's value. Ported from internal/redact/redact.go:rule.matches. */
export function matches(r: RuleMatcher, s: string, lower: string): readonly (readonly number[])[] {
  if (r.ahead === 0) return findAll(r, s);
  const wins: Array<[number, number]> = [];
  for (const f of r.fold) {
    for (let i = 0;;) {
      const j = lower.indexOf(f, i);
      if (j < 0) break;
      const at = i + j;
      i = at + f.length;
      let start = Math.max(0, at - r.back);
      const nl = s.slice(start, at).lastIndexOf("\n");
      if (nl >= 0) {
        start += nl + 1;
      } else if (start > 0) {
        while (start < at && ((alnumPath().includes(s[start - 1])) || (s.charCodeAt(start) & 0xc0) === 0x80)) start++;
        if (start === at && (alnumPath().includes(s[at - 1]))) continue;
      }
      wins.push([start, Math.min(s.length, i + r.ahead)]);
    }
  }
  wins.sort((a, b) => a[0] - b[0]);
  const out: number[][] = [];
  for (let k = 0; k < wins.length; k++) {
    const w = wins[k];
    if (w === undefined) continue;
    while (k + 1 < wins.length) {
      const next = wins[k + 1];
      if (next === undefined || next[0] > w[1]) break;
      k++;
      w[1] = Math.max(w[1], next[1]);
    }
    for (const m of findAll(r, s.slice(w[0], w[1]))) {
      out.push(m.map((x) => x >= 0 ? x + w[0] : x));
    }
  }
  return out;
}

function alnumPath(): string {
  return "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789_.-";
}

/** All of r's matches in s, without those whose value is the next field's assignment. Ported from internal/redact/redact.go:rule.findAll. */
export function findAll(r: RuleMatcher, s: string): readonly (readonly number[])[] {
  const all = r.re.findAllIndex(s);
  if (!r.field) return all;
  return all.filter((m) => {
    const a = m[2] ?? -1;
    const b = m[3] ?? -1;
    if (a < 0 || b < 0) return true;
    const rest = s.slice(b).replace(/^[ \t]+/, "");
    return !/^(?:\\?["'])?[A-Za-z0-9_.\-]+(?:\\?["'])?[ \t]*[:=]/.test(rest);
  });
}

/** JSON text read as the vendor reads it once unescaped. Ported from internal/redact/redact.go:unescapedView. */
export function unescapedView(s: string): string {
  if (!s.includes("\\")) return s;
  const b = [...s];
  for (let i = 0; i + 1 < b.length; i++) {
    if (b[i] !== "\\") continue;
    i++;
    switch (b[i]) {
      case "n": case "b": case "f": b[i] = "\n"; break;
      case "r": b[i] = "\r"; break;
      case "t": b[i] = "\t"; break;
      case "u":
        for (let j = i; j < i + 5 && j < b.length; j++) b[j] = "\n";
        i += 4;
        break;
    }
  }
  return b.join("");
}

/** put given each value unescaped. Ported from internal/redact/redact.go:unescapedPut. */
export function unescapedPut(put: Put): Put {
  return async (kind: string, v: string): Promise<string> => {
    let value = v;
    if (value.includes("\\")) {
      const parsed = parseJson(`"${value}"`);
      if (typeof parsed === "string") value = parsed;
    }
    return put(kind, value);
  };
}

/** No value starts or ends inside a JSON escape. Ported from internal/redact/redact.go:outsideEscapes. */
export function outsideEscapes(s: string, found: readonly Span[]): Span[] {
  if (found.length === 0 || !s.includes("\\")) return [...found];
  const esc: Array<{ from: number; to: number }> = [];
  for (let i = 0; i < s.length + 1; i++) esc.push({ from: 0, to: 0 });
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== "\\") continue;
    const n = i + 1 < s.length && s[i + 1] === "u" ? 6 : 2;
    const end = Math.min(i + n, s.length);
    for (let j = i + 1; j < end; j++) esc[j] = { from: i + 1, to: end + 1 };
    i = end - 1;
  }
  const out: Span[] = [];
  for (const original of found) {
    let f = original;
    const left = esc[f.start];
    if (left !== undefined && left.to > 0) f = { ...f, start: left.to - 1 };
    const right = esc[f.end];
    if (right !== undefined && right.from > 0) f = { ...f, end: right.from - 1 };
    if (f.start < f.end) out.push(f);
  }
  return out;
}

/** Each value inside the one JSON string it starts in. Ported from internal/redact/redact.go:inStrings. */
export function inStrings(s: string, found: readonly Span[]): Span[] {
  if (found.length === 0 || !isValidJson(s)) return [...found];
  const inside: number[] = [];
  for (let i = 0; i < s.length; i++) inside.push(0);
  let n = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] !== '"') continue;
    n++;
    let j = i + 1;
    for (; j < s.length && s[j] !== '"'; j++) {
      inside[j] = n;
      if (s[j] === "\\" && j + 1 < s.length) {
        j++;
        inside[j] = n;
      }
    }
    i = j;
  }
  const out: Span[] = [];
  for (const original of found) {
    let a = original.start;
    while (a < original.end && inside[a] === 0) a++;
    if (a === original.end) {
      if (bareValue(s, original.start, original.end)) out.push({ ...original, bare: true });
      continue;
    }
    let b = a;
    while (b < original.end && inside[b] === inside[a]) b++;
    out.push({ ...original, start: a, end: b });
  }
  return out;
}

/** Whether s is JSON text. Stands in for encoding/json.Valid. */
function isValidJson(s: string): boolean {
  try {
    JSON.parse(s);
    return true;
  } catch {
    return false;
  }
}

/** A whole bare JSON value outside strings. Ported from internal/redact/redact.go:bareValue. */
export function bareValue(s: string, a: number, b: number): boolean {
  if (a >= b || /[ \t\r\n{}[\]",:]/.test(s.slice(a, b))) return false;
  let i = a - 1;
  while (i >= 0 && isSpace(s[i])) i--;
  let k = b;
  while (k < s.length && isSpace(s[k])) k++;
  return i >= 0 && ":[,".includes(s[i]) && (k === s.length || ",}]".includes(s[k]));
}

function isSpace(c: string): boolean {
  return c === " " || c === "\t" || c === "\n" || c === "\r";
}

/** Drop what is a piece of a decimal or a bare JSON number. Ported from internal/redact/redact.go:noNumbers. */
export function noNumbers(s: string, found: readonly Span[]): Span[] {
  return found.filter((f) => {
    const personal = kindCats[f.kind] === true;
    return !(personal && f.by !== ByWord && f.by !== "yours" && (inDecimal(s, f.start, f.end) || jsonNumber(s, f.start, f.end)));
  });
}

/** Whether s[a:b] is all of a bare JSON number. Ported from internal/redact/redact.go:jsonNumber. */
export function jsonNumber(s: string, a: number, b: number): boolean {
  if (a >= b || s.slice(a, b).replace(/[0-9]/g, "") !== "") return false;
  let k = b;
  while (k < s.length && isSpace(s[k])) k++;
  if (k < s.length && !",}]".includes(s[k])) return false;
  let i = a - 1;
  while (i >= 0 && isSpace(s[i])) i--;
  if (i < 0) return false;
  switch (s[i]) {
    case ":":
      for (i--; i >= 0 && isSpace(s[i]); i--) { /* walk back */ }
      return i >= 0 && s[i] === '"';
    case "[": case ",":
      for (; i >= 0; i--) {
        if (s[i] === "[") return true;
        if (!(digitsPath().includes(s[i]) || isSpace(s[i]))) return false;
      }
  }
  return false;
}

function digitsPath(): string {
  return "0123456789,.-+eE";
}

/** Whether s[a:b] touches the point of a decimal. Ported from internal/redact/redact.go:inDecimal. */
export function inDecimal(s: string, a: number, b: number): boolean {
  const isDigit = (i: number): boolean => i >= 0 && i < s.length && s[i] >= "0" && s[i] <= "9";
  return isDigit(a) && a >= 2 && s[a - 1] === "." && isDigit(a - 2) ||
    isDigit(b - 1) && b + 1 < s.length && s[b] === "." && isDigit(b + 1);
}

/** Swap what o covers in s for placeholders. Ported from internal/redact/redact.go:Mask. */
export async function Mask(s: string, o: Options, deps: MaskDeps): Promise<{ readonly text: string; readonly count: number }> {
  const sent: Options = { ...o, sent: true };
  return mask(s, sent, deps.store.put(deps.ports, undefined), false, deps);
}

/** Mask with nothing remembered, naming each value as it would go. Ported from internal/redact/redact.go:Preview. */
export async function Preview(s: string, o: Options, deps: MaskDeps): Promise<string> {
  const plain = deps.store.put(deps.ports, undefined);
  const out = await mask(s, o, plain, false, deps);
  return out.text;
}

/** The masking pipeline. Ported from internal/redact/redact.go:mask. */
export async function mask(raw: string, o: Options, put: Put, escaped: boolean, deps: MaskDeps): Promise<{ readonly text: string; readonly count: number }> {
  if (raw.length < 3) return { text: raw, count: 0 };
  let s = raw;
  let make = put;
  if (escaped) {
    s = unescapedView(raw);
    make = unescapedPut(put);
  }
  const asked = await withModel(o, [raw]);
  const found: Span[] = [];
  for (const rawWord of o.Words) {
    const w = rawWord.trim();
    if (w.length < 2) continue;
    const dated = dateSpans(s, w);
    if (dated !== undefined) {
      found.push(...dated);
      continue;
    }
    const next = (i: number): readonly [number, number] => {
      if (o.WordsAnyCase) {
        const re = deps.anyCases.of(w);
        re.lastIndex = i;
        const m = re.exec(s);
        return m === null ? [-1, -1] : [i + m.index, i + m.index + m[0].length];
      }
      const j = s.indexOf(w, i);
      return j >= 0 ? [j, j + w.length] : [-1, -1];
    };
    for (let i = 0; i <= s.length;) {
      const [a, b] = next(i);
      if (a < 0) break;
      if (o.WordsWhole && !wholeWord(s, a, b)) {
        const c = [...s.slice(a)][0];
        i = a + Math.max(c === undefined ? 1 : c.length, 1);
        continue;
      }
      found.push(span(a, b, "TERM", ByWord, 0, false));
      i = Math.max(b, a + 1);
    }
  }
  found.push(...await ruleSpans(s, asked, deps));
  if (o.sent) {
    const now = modelSpans(raw, asked);
    const kept = deps.sent.spans("model", raw, o, () => now);
    await learnLate(raw, now, kept, o, escaped, deps);
    found.push(...kept);
    found.push(...deps.sent.spans("known", s, o, () => knownSpans(s, o, deps)));
  } else {
    found.push(...modelSpans(raw, asked));
    found.push(...knownSpans(s, o, deps));
  }
  let spans = escaped ? inStrings(raw, outsideEscapes(raw, found)) : found;
  spans = noNumbers(s, spans);
  if (o.sent) noteScores(raw, spans);
  return apply(raw, spans, make, o, deps.ports, deps.store, deps.allowed);
}

/** A word is whole in s when no word rune touches it. Ported from internal/redact/redact.go:wholeWord. */
function wholeWordAt(s: string, a: number, b: number): boolean {
  const before = a > 0 ? s[a - 1] : "";
  const after = b < s.length ? s[b] : "";
  if (/[A-Za-z0-9_]/.test(before) && !/[\u4e00-\u9fff]/.test(before)) return false;
  if (/[A-Za-z0-9_]/.test(after) && !/[\u4e00-\u9fff]/.test(after)) return false;
  return true;
}
