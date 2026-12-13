/**
 * Magpie's own rule table: what a secret, an email, an ID or a card number looks like. A
 * literal transcription of internal/redact/redact.go lines 170-256 plus the predicates those
 * rules use. The Go tables moreRules and cryptoRules live outside the reference snapshot, so
 * they are empty here and named rather than invented.
 * @module services/gateway/redact/rules-table
 */

import { catPersonal, lazyRe, newRuleMatcher, type Re, type RuleMatcher } from "./types.ts";
import { moreRules } from "./more-rules.ts";
import {
  alnum, cjkCopulas, cjkKeyNames, cjkNamed, cjkPasswordNames, chineseID, digits, emailAt,
  fieldAt, fieldMarkers, hiddenInURL, keyAt, lowerAll, luhn, markersOf, notAVariable,
  notCode, notPlainKeyOrCode, patternOf, realEmail, secretCh, secretNames, secretValue,
  tokenCh, quote, namedSecretAt,
} from "./words.ts";

/** The names in a secret's field. Ported from internal/redact/redact.go:cjkNamed's call sites. */
function fieldNamesMarkers(re: string, marker: string): string[] {
  return fieldMarkers(re, marker);
}

/** A key's value must have a letter and a digit, and not be a variable. Ported from internal/redact/redact.go:notASlug. */
export function notASlug(v: string): boolean {
  if ([...v].some((r) => r >= "A" && r <= "Z")) return true;
  const core = v.startsWith("sk-") ? v.slice(3) : v;
  if ([...core].some((r) => r !== "-" && r !== "_" && !(r >= "0" && r <= "9") && !(r >= "a" && r <= "f"))) return true;
  for (const w of core.split(/[-_]+/)) if (w.length >= 16) return true;
  return false;
}

/** An Authorization or Cookie line's value is a credential. Ported from internal/redact/redact.go:headerValue. */
export function headerValue(v: string): boolean {
  const text = v.trim();
  if (text === "" || !notAVariable(text)) return false;
  const notLetter = (r: string): boolean => !(r >= "A" && r <= "Z" || r >= "a" && r <= "z");
  const f = text.split(/\s+/).filter((x) => x !== "");
  if (f.length === 1 || f.length === 2 && [...f[0] ?? ""].every((r) => !notLetter(r))) {
    const cred = f[f.length - 1] ?? "";
    return cred.length >= 8 && notAVariable(cred) && [...cred].some(notLetter);
  }
  for (const raw of text.split(";")) {
    const kv = raw.trim();
    if (kv === "") continue;
    const eq = kv.indexOf("=");
    const name = eq < 0 ? kv : kv.slice(0, eq);
    if (eq < 0 || name === "" || /[ \t]/.test(name)) return false;
  }
  return text.includes("=");
}

/** An upper-case name that only ends in key is code, not a secret. Ported from internal/redact/redact.go:notAPlainKey. */
export { notAPlainKey } from "./words.ts";



/** Build one of magpie's rules. */
function rule(kind: string, pattern: string | Re, extra: Partial<RuleMatcher>): RuleMatcher {
  return { ...newRuleMatcher(kind, typeof pattern === "string" ? lazyRe(pattern) : pattern), ...extra };
}

/** The compiled magpie rule table, built once. Ported from internal/redact/redact.go:rules. */
export function buildRules(icann: (tld: string) => boolean): readonly RuleMatcher[] {
  return [
    rule("PRIVATE_KEY", `-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----[\\s\\S]+?-----END (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----`, { markers: ["PRIVATE KEY"] }),
    rule("API_KEY", `sk-(?:ant-|proj-|or-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}`, { markers: ["sk-"], bound: tokenCh, ok: notASlug }),
    rule("API_KEY", `[a-z]{2,4}_sk_[A-Za-z0-9_-]{20,}`, { markers: ["_sk_"], bound: tokenCh, ok: secretValue }),
    rule("API_KEY", `ark-[A-Za-z0-9][A-Za-z0-9_-]{15,}`, { markers: ["ark-"], bound: tokenCh, ok: secretValue }),
    rule("API_KEY", `(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{40,}|glpat-[A-Za-z0-9_-]{20,})`, { markers: ["gh", "github_pat_", "glpat-"], bound: tokenCh }),
    rule("API_KEY", `AIza[0-9A-Za-z_-]{35}`, { markers: ["AIza"], bound: tokenCh }),
    rule("API_KEY", `xox[abposr]-[0-9A-Za-z-]{10,}`, { markers: ["xox"], bound: tokenCh }),
    rule("API_KEY", `(?:sk|rk)_live_[0-9A-Za-z]{20,}`, { markers: ["_live_"], bound: tokenCh }),
    rule("API_KEY", `(?:AKIA|ASIA)[0-9A-Z]{16}`, { markers: ["AKIA", "ASIA"], bound: alnum }),
    rule("API_KEY", `(?:hf_[A-Za-z0-9]{30,}|gsk_[A-Za-z0-9]{40,}|xai-[A-Za-z0-9]{40,}|npm_[A-Za-z0-9]{36}|pypi-[A-Za-z0-9_-]{50,}|dop_v1_[a-f0-9]{64}|SG\\.[A-Za-z0-9_-]{22}\\.[A-Za-z0-9_-]{43})`, { markers: ["hf_", "gsk_", "xai-", "npm_", "pypi-", "dop_v1_", "SG."], bound: tokenCh }),
    rule("API_KEY", `cf(?:ut|at|k|oat)_[A-Za-z0-9_-]{40,}`, { markers: ["cfut_", "cfat_", "cfk_", "cfoat_"], bound: tokenCh }),
    rule("API_KEY", `v1\\.0-[A-Za-z0-9]{16,}-[A-Za-z0-9]{40,}`, { markers: ["v1.0-"], bound: tokenCh }),
    rule("TOKEN", `eyJhIjoi[A-Za-z0-9+/_-]{40,}={0,2}`, { markers: ["eyJhIjoi"], bound: tokenCh }),
    rule("SECRET", `(?i)x-auth-(?:user-service-)?key["']?[ \\t]*[:=][ \\t]*["']?([A-Za-z0-9._-]{16,})`, { fold: ["x-auth-"], ahead: 120, ok: notAVariable }),
    rule("TOKEN", `eyJ[A-Za-z0-9_-]{8,}\\.eyJ[A-Za-z0-9_-]{8,}\\.[A-Za-z0-9_-]{8,}`, { markers: ["eyJ"], bound: tokenCh }),
    rule("PASSWORD", `[A-Za-z][A-Za-z0-9+.-]*://[^\\s:@/?#"'<>]*:([^\\s@/?#"'<>]{3,})@`, { markers: ["://"], ok: notAVariable, at: hiddenInURL }),
    rule("SECRET", `(?i)[A-Za-z0-9_.-]*(?:${patternOf(secretNames)})[A-Za-z0-9_.-]*${quote}[ \\t]*[:=][ \\t]*${quote}(${secretCh}{8,})`, { markers: markersOf(secretNames), ok: secretValue, at: fieldAt, field: true }),
    rule("SECRET", `(?:^|[^A-Za-z0-9_.-])[A-Za-z0-9_.-]*_(?:KEY|PASS)${quote}[ \\t]*[:=][ \\t]*${quote}(${secretCh}{8,})`, { markers: fieldNamesMarkers("key", "key").concat(fieldNamesMarkers("pass", "pass")), ok: secretValue, at: namedSecretAt, field: true }),
    rule("SECRET", `(?im)^[ \\t]*(?:authorization|cookie)[ \\t]*:[ \\t]*(\\S[^\\r\\n]{7,})`, { markers: fieldNamesMarkers("authorization", "authorization").concat(fieldNamesMarkers("cookie", "cookie")), ok: headerValue }),
    rule("SECRET", `(?i)(?:^|[^A-Za-z0-9_.-])${quote}key${quote}[ \\t]*[:=][ \\t]*${quote}(${secretCh}{16,})`, { markers: fieldNamesMarkers("key", "key"), ok: secretValue, at: fieldAt, field: true }),
    rule("PASSWORD", cjkNamed(cjkPasswordNames), { fold: lowerAll(cjkPasswordNames), back: 64, ahead: 100, ok: notAVariable, field: true }),
    rule("SECRET", cjkNamed(cjkKeyNames), { fold: lowerAll(cjkKeyNames), back: 64, ahead: 100, at: keyAt, field: true }),
    rule("SECRET", lazyRe(`(?i)(?:${patternOf(secretNames)}|pwd|api[ ]key|access[ ]key|secret[ ]key|key|\\bpin(?:[ ]?code)?)${quote}[ \\t]*(?:[为為是][ \\t]*[:：]?|：)[ \\t]*(?:\\\\?["'“「])?(${secretCh}{3,}[A-Za-z0-9_\\-/+=~!@#%^&*])`), { fold: cjkCopulas, back: 24, ahead: 260, at: keyAt, field: true }),
    rule("EMAIL", lazyRe(`[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\\.[A-Za-z0-9-]+)*\\.[A-Za-z]{2,}`), { markers: ["@"], bound: alnum + "_%+-", ok: (v: string): boolean => realEmail(v, icann), at: emailAt, cat: catPersonal }),
    rule("ID_CARD", `[1-9]\\d{5}(?:18|19|20)\\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\\d|3[01])\\d{3}[\\dXx]`, { bound: alnum, ok: chineseID, cat: catPersonal }),
    rule("PHONE", `(?:\\+?86[- ]?)?1[3-9]\\d{9}`, { bound: alnum, cat: catPersonal }),
    rule("BANK_CARD", `[3-6]\\d{3}(?:[ -]?\\d{4}){2,3}(?:[ -]?\\d{1,3})?`, { bound: alnum, ok: luhn, cat: catPersonal }),
    ...moreRules,
  ];
}

/** A rule of the user's own passes a value only when written out in full. Ported from internal/redact/redact.go:notPlainKeyOrCode. */
export { notPlainKeyOrCode, digits };
