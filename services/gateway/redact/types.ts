/**
 * The vocabulary shared by the redact files: a match's span, the options that say what to
 * mask, the rule matcher and the tiny regexp wrapper standing in for internal/lazyre.
 * Transcribed from internal/redact/redact.go and internal/redact/rules.go. Only the shapes
 * and the Go constants live here, so no file has to import another's implementation to name
 * a type. A nil Go pointer is `undefined` and Go's `any` is `unknown`.
 * @module services/gateway/redact/types
 */

import type { Rule } from "./rules.ts";

/** A value found in a text. Ported from internal/redact/redact.go:span. */
export interface Span {
  readonly start: number;
  readonly end: number;
  readonly kind: string;
  readonly by: string;
  readonly score: number;
  /** a whole bare value of JSON text, whose placeholder goes in quoted */
  readonly bare: boolean;
}

/** Build a Span; Ported from internal/redact/redact.go:span's positional literals. */
export function span(start: number, end: number, kind: string, by: string, score: number, bare: boolean): Span {
  return { start, end, kind, by, score, bare };
}

/** Which finder found a value. Ported from internal/redact/redact.go:ByRule..ByKnown. */
export const ByRule: string = "rule";
/** Which finder found a value. Ported from internal/redact/redact.go:ByRule..ByKnown. */
export const ByYours: string = "yours";
/** Which finder found a value. Ported from internal/redact/redact.go:ByRule..ByKnown. */
export const ByWord: string = "word";
/** Which finder found a value. Ported from internal/redact/redact.go:ByRule..ByKnown. */
export const ByModel: string = "model";
/** Which finder found a value. Ported from internal/redact/redact.go:ByRule..ByKnown. */
export const ByKnown: string = "known";

/** What is done with a value besides masking it. Ported from internal/redact/redact.go:Warn/Block. */
export const Warn: string = "warn";
/** What is done with a value besides masking it. Ported from internal/redact/redact.go:Warn/Block. */
export const Block: string = "block";

/** The category of personal data that is masked with the secrets. Ported from internal/redact/redact.go:catPersonal. */
export const catPersonal: string = "personal";

/** The kinds that count as personal data. The Go table lives in redact's categories.go (outside the snapshot); its members are read at redact.go:Hint/noNumbers/wildKind. */
export const kindCats: Readonly<Record<string, boolean>> = {
  EMAIL: true, PHONE: true, ID_CARD: true, BANK_CARD: true, NAME: true, IP: true,
  ADDRESS: true, BIRTHDAY: true, PASSPORT: true, SOCIAL_ID: true, LICENSE: true,
  DATE: true, LOCATION: true, USERNAME: false,
};

/** A value a finder reports, with its score. Reconstructed from redact.go's model.go call sites: f.Score, f.Start, f.End, f.Kind. */
export interface Found {
  readonly Start: number;
  readonly End: number;
  readonly Kind: string;
  readonly Score: number;
}

/** The local model port: raw texts in, found values per text. Ported from internal/redact/redact.go:Options.Model. */
export type ModelPort = (texts: readonly string[]) => Promise<readonly (readonly Found[])[]>;

/** One value found, told without the value itself. Ported from internal/redact/redact.go:Hit. */
export interface RedactHit {
  readonly Kind: string;
  readonly By: string;
  /** the placeholder it went as, or would have gone as for one sent as written */
  readonly Placeholder: string;
  /** "", Warn or Block */
  readonly Action: string;
  readonly Head: string;
  readonly Len: number;
}

/** What to mask. Ported from internal/redact/redact.go:Options. */
export interface Options {
  readonly Secrets: boolean;
  readonly Personal: boolean;
  readonly Words: readonly string[];
  readonly WordsAnyCase: boolean;
  readonly WordsWhole: boolean;
  readonly Rules: readonly Rule[];
  /** each category of personal data, on or off where the user chose */
  readonly Kinds: Readonly<Record<string, boolean>>;
  readonly Model: ModelPort | undefined;
  readonly ModelGeneration: string;
  readonly Route: string;
  readonly MinScore: number;
  readonly NamesByModel: boolean;
  readonly Shape: boolean;
  readonly Actions: Readonly<Record<string, string>>;
  readonly Allow: readonly string[];
  readonly Seen: ((hit: RedactHit) => void) | undefined;
  /** what Model found, by text, for one request's texts */
  readonly found: Readonly<Record<string, readonly Found[]>>;
  /** masking a tool call's arguments */
  readonly args: boolean;
  /** masking for a vendor, where a text sent before on Route goes as it went */
  readonly sent: boolean;
}

/** Go's zero Options. */
export function newOptions(): Options {
  return {
    Secrets: false, Personal: false, Words: [], WordsAnyCase: false, WordsWhole: false,
    Rules: [], Kinds: {}, Model: undefined, ModelGeneration: "", Route: "", MinScore: 0,
    NamesByModel: false, Shape: false, Actions: {}, Allow: [], Seen: undefined,
    found: {}, args: false, sent: false,
  };
}

/** The result of one regexp match: group 0, then each pair of group bounds (-1 when absent). */
export type MatchIndex = readonly number[];

/** A tiny regexp wrapper, standing in for internal/lazyre's RE. */
export interface Re {
  readonly source: string;
  matchString(s: string): boolean;
  findAllIndex(s: string): readonly MatchIndex[];
  findStringIndex(s: string): readonly [number, number] | undefined;
}

/** Strip Go's leading (?i)/(?im)/(?s) flags and make a JS RegExp. RE2 patterns here have no backreferences. */
/**
 * Strip Go's leading (?i)/(?m)/(?im)/(?mi)/(?s) flags and make a JS RegExp. RE2 patterns here have
 * no backreferences.
 *
 * Go also allows a scoped flag inside a group — `(?i:users)`, `(?m)^…` at the head of an alternation
 * — which JS has no syntax for. A scoped `(?i:…)` becomes a case-insensitive alternation expanded
 * character by character? No: JS's `i` flag is per-RegExp, and the patterns here only ever scope the
 * flag over a subexpression that is already written in lowercase ASCII. A scoped group is therefore
 * rewritten to its body, and the whole RegExp gets `i` — which is what Go's scoped `(?i:…)` amounts
 * to for the ASCII literals these tables use. `(?m)` becomes JS's `m` flag wherever it appears,
 * because a stray `(?m)` mid-pattern is a syntax error in JS.
 */
function makeRe(pattern: string): RegExp {
  let p = pattern;
  let flags = "gd";
  // Leading inline flags, any order of i/m/s.
  for (;;) {
    const m = /^\(\?([ims]+)\)/.exec(p);
    if (m === null) break;
    const set = m[1] ?? "";
    if (set.includes("i") && !flags.includes("i")) flags += "i";
    if (set.includes("m") && !flags.includes("m")) flags += "m";
    if (set.includes("s") && !flags.includes("s")) flags += "s";
    p = p.slice(m[0].length);
  }
  // A `(?m)` or `(?s)` anywhere else: lift it into the flags. JS rejects it inline.
  p = p.replace(/\(\?m\)/g, () => {
    if (!flags.includes("m")) flags += "m";
    return "";
  });
  p = p.replace(/\(\?s\)/g, () => {
    if (!flags.includes("s")) flags += "s";
    return "";
  });
  // A scoped `(?i:…)` or `(?im:…)`: lift the flag into the RegExp's flags. The group must stay a
  // NON-capturing group: rewriting it as `(` adds a capture group and shifts every later group
  // number, and the rules read their value from group 1 (a passport's value was read from its
  // label instead of the number).
  p = p.replace(/\(\?([ims]+):/g, (_all, set: string) => {
    if (set.includes("i") && !flags.includes("i")) flags += "i";
    if (set.includes("m") && !flags.includes("m")) flags += "m";
    if (set.includes("s") && !flags.includes("s")) flags += "s";
    return "(?:";
  });
  return new RegExp(p, flags);
}

/** Compile a Go rule pattern once, as lazyre.New does. */
export function lazyRe(pattern: string): Re {
  const re = makeRe(pattern);
  const fresh = (): RegExp => new RegExp(re.source, re.flags);
  return {
    source: pattern,
    matchString(s: string): boolean {
      return fresh().test(s);
    },
    findStringIndex(s: string): readonly [number, number] | undefined {
      const m = fresh().exec(s);
      return m === null ? undefined : [m.index, m.index + m[0].length];
    },
    findAllIndex(s: string): readonly MatchIndex[] {
      // `d` is required for group offsets: a group's start is not the match's start, and without
      // it every group reported [match.index, match.index + length] — which put a placeholder over
      // the pattern's own prefix (/Users became the match, so "alice" was never the value).
      const scan = fresh();
      const out: number[][] = [];
      let last = -1;
      for (let m = scan.exec(s); m !== null; m = scan.exec(s)) {
        if (m[0] === "" && m.index === last) {
          scan.lastIndex += 1;
          continue;
        }
        last = m.index;
        const at = m.indices;
        const one: number[] = [];
        for (let g = 0; g < m.length; g++) {
          const span = at === undefined ? undefined : at[g];
          if (span === undefined) one.push(-1, -1);
          else one.push(span[0], span[1]);
        }
        out.push(one);
        if (m[0] === "") scan.lastIndex += 1;
      }
      return out;
    },
  };
}

/** One of magpie's or the user's rules, ready to run. Ported from internal/redact/redact.go:rule. */
export interface RuleMatcher {
  readonly kind: string;
  readonly re: Re;
  readonly markers: readonly string[];
  readonly fold: readonly string[];
  readonly bound: string;
  readonly ok: ((v: string) => boolean) | undefined;
  readonly at: ((s: string, a: number, b: number) => boolean) | undefined;
  readonly fix: ((s: string, a: number, b: number) => readonly [number, number, boolean]) | undefined;
  readonly back: number;
  readonly ahead: number;
  readonly cat: string;
  readonly field: boolean;
  readonly yours: boolean;
  readonly anyGroup: boolean;
  readonly groups: readonly string[];
  readonly groupOK: readonly ((v: string) => boolean)[];
  readonly may: ((s: string) => boolean) | undefined;
}

/** A RuleMatcher with Go's zero values. */
export function newRuleMatcher(kind: string, re: Re): RuleMatcher {
  return {
    kind, re, markers: [], fold: [], bound: "", ok: undefined, at: undefined, fix: undefined,
    back: 0, ahead: 0, cat: "", field: false, yours: false, anyGroup: false,
    groups: [], groupOK: [], may: undefined,
  };
}

/** Which finder r is, for Hit.By. Ported from internal/redact/redact.go:rule.by. */
export function by(r: RuleMatcher): string {
  return r.yours ? ByYours : ByRule;
}
