/**
 * The user's own masking rules: their shape, the limits Settings enforces, and how a prefix
 * becomes a pattern. Literal transcription of internal/redact/rules.go; nothing here reads a
 * file or the clock. The compiled-pattern cache is held by an injected compiler object, in
 * place of Go's package-level sync.Map.
 * @module services/gateway/redact/rules
 */

import { lazyRe, newRuleMatcher, type Re, type RuleMatcher } from "./types.ts";

/** One rule the user added (Settings -> Privacy). Ported from internal/redact/rules.go:Rule. */
export interface Rule {
  readonly Kind: string;
  readonly Prefix: string;
  /** an RE2 pattern; the value is group 1 when it has one, else all it matches */
  readonly Regex: string;
}

/** Go zero values of Rule. */
export function newRule(): Rule {
  return { Kind: "", Prefix: "", Regex: "" };
}

/** How many rules, and how long each part of one, a user may have. Ported from internal/redact/rules.go. */
export const MaxRules: number = 32;
/** How many rules, and how long each part of one, a user may have. Ported from internal/redact/rules.go. */
export const maxKind: number = 24;
/** How many rules, and how long each part of one, a user may have. Ported from internal/redact/rules.go. */
export const maxPrefix: number = 64;
/** How many rules, and how long each part of one, a user may have. Ported from internal/redact/rules.go. */
export const minPrefix: number = 3;
/** How many rules, and how long each part of one, a user may have. Ported from internal/redact/rules.go. */
export const maxRegex: number = 300;
/** The tail a prefix rule appends. Ported from internal/redact/rules.go:prefixTail. */
export const prefixTail: string = `[A-Za-z0-9_\\-]{8,}`;
/** The kind an unnamed or misnamed rule gets. Ported from internal/redact/rules.go:customKind. */
export const customKind: string = "CUSTOM";
/** The shortest value a custom rule masks. Ported from internal/redact/rules.go:minCustomLen. */
export const minCustomLen: number = 4;

/** Quote every regexp metacharacter, as regexp.QuoteMeta does. */
function quoteMeta(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** Kind as a placeholder can have it. Ported from internal/redact/rules.go:RuleKind. */
export function RuleKind(kind: string): string {
  let b = "";
  for (const r of kind.trim().toUpperCase()) {
    if (r >= "A" && r <= "Z" || r >= "0" && r <= "9" || r === "_") {
      b += r;
    } else if (r === " " || r === "-" || r === ".") {
      b += "_";
    }
  }
  let k = b.replace(/^_+|_+$/g, "");
  if (k === "") return customKind;
  if (k[0] < "A" || k[0] > "Z") k = customKind + "_" + k;
  if (k.length > maxKind) k = k.slice(0, maxKind).replace(/_+$/, "");
  return k;
}

/** Whether k is written as a placeholder names a kind. Ported from internal/redact/rules.go:KindName. */
export function KindName(k: string): boolean {
  return k !== "" && RuleKind(k) === k;
}

/** The outcome of CheckRules: the tidied rules, or the reason they can't be used. */
export interface RuleCheck {
  readonly rules: readonly Rule[];
  /** Go's error text, "" when there was none */
  readonly error: string;
}

/** Tidy the user's rules and say what is wrong with one that can't be used. Ported from internal/redact/rules.go:CheckRules. */
export function CheckRules(input: readonly Rule[]): RuleCheck {
  const out: Rule[] = [];
  for (const raw of input) {
    const r: Rule = {
      Kind: raw.Kind,
      Prefix: raw.Prefix.trim(),
      Regex: raw.Regex.trim(),
    };
    if (r.Prefix === "" && r.Regex === "") continue;
    const kind = RuleKind(r.Kind);
    const rule: Rule = { Kind: kind, Prefix: r.Prefix, Regex: r.Regex };
    if (rule.Prefix !== "" && rule.Regex !== "") {
      return { rules: [], error: `a masking rule has a prefix or a regular expression, not both: ${kind}` };
    }
    if (rule.Prefix !== "" && (rule.Prefix.length < minPrefix || rule.Prefix.length > maxPrefix)) {
      return { rules: [], error: `a masking rule's prefix is ${minPrefix} to ${maxPrefix} characters long, not "${rule.Prefix}"` };
    }
    if (rule.Regex.length > maxRegex) {
      return { rules: [], error: `a masking rule's regular expression is at most ${maxRegex} characters long` };
    }
    let re: RegExp;
    try {
      re = new RegExp(compilePattern(rule));
    } catch (err) {
      return { rules: [], error: `the masking rule ${kind} has a regular expression that doesn't work: ${String(err)}` };
    }
    if (re.test("")) {
      return { rules: [], error: `the masking rule ${kind} matches nothing at all, so it would mask everywhere: ${rule.Regex}` };
    }
    const dup = out.some((o) => o.Kind === rule.Kind && o.Prefix === rule.Prefix && o.Regex === rule.Regex);
    if (!dup) out.push(rule);
  }
  if (out.length > MaxRules) {
    return { rules: [], error: `at most ${MaxRules} masking rules, not ${out.length}` };
  }
  return { rules: out, error: "" };
}

/** A prefix becomes a quoted literal plus its tail, else the pattern as written. Ported from internal/redact/rules.go:Rule.compile. */
function compilePattern(r: Rule): string {
  return r.Prefix !== "" ? quoteMeta(r.Prefix) + prefixTail : r.Regex;
}

/** A cache of compiled rules, standing in for internal/redact/rules.go:compiled. */
export class RuleCompiler {
  private readonly cache = new Map<string, Re | undefined>();

  private key(r: Rule): string {
    return `${r.Kind}\u0000${r.Prefix}\u0000${r.Regex}`;
  }

  /** Compile one rule; a pattern that doesn't compile, or matches nothing, has no matcher. */
  private compile(r: Rule): Re | undefined {
    const k = this.key(r);
    if (this.cache.has(k)) return this.cache.get(k);
    let re: Re | undefined;
    try {
      const made = lazyRe(compilePattern(r));
      re = made.matchString("") ? undefined : made;
    } catch {
      re = undefined;
    }
    this.cache.set(k, re);
    return re;
  }

  /** The user's rules as Mask runs them, the ones that work. Ported from internal/redact/rules.go:customRules. */
  customRules(input: readonly Rule[]): readonly RuleMatcher[] {
    const out: RuleMatcher[] = [];
    for (const r of input) {
      if (r.Prefix.trim() === "" && r.Regex.trim() === "" || r.Regex.length > maxRegex) continue;
      const re = this.compile(r);
      if (re === undefined) continue;
      const c = newRuleMatcher(RuleKind(r.Kind), re);
      const matcher: RuleMatcher = {
        ...c,
        yours: true,
        ok: (v: string): boolean => v.length >= minCustomLen,
        markers: r.Prefix !== "" ? [r.Prefix] : [],
      };
      out.push(matcher);
    }
    return out;
  }
}
