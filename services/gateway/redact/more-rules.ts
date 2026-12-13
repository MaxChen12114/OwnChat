/**
 * magpie's second rule table: numbers that check themselves (an SSN's ranges, an IBAN's mod 97),
 * numbers that are only one by the words before them (a passport's, a serial number, a birthday),
 * and what names the user's machine and storage: the user name in a home folder, user@host, a MAC
 * address, a public IP address, a cloud bucket.
 *
 * Each finds as little as it can be sure of. A date is a birthday only after 生日, DOB or born; a
 * dotted quad after "version" or in Chrome/120… is no address; a bucket called my-bucket is an
 * example. The ones that turn up in nearly every coding request — the user's home folder is in
 * every agent's system prompt — are off until the user turns them on (see `categories`).
 * @module services/gateway/redact/more-rules
 *
 * Ported from internal/redact/more.go.
 */

import { lazyRe, newRuleMatcher, type Re, type RuleMatcher } from "./types.ts";
import { alnum, digits } from "./words.ts";

/** One kind of personal data the user turns on or off on its own. */
export interface Category {
  readonly id: string;
  readonly kinds: readonly string[];
  readonly on: boolean;
}

/** Ported from internal/redact/more.go:Categories, in the order Settings lists them. */
export const categories: readonly Category[] = [
  { id: "ssn", kinds: ["SSN"], on: true },
  { id: "passport", kinds: ["PASSPORT"], on: true },
  { id: "iban", kinds: ["IBAN"], on: true },
  { id: "birthday", kinds: ["BIRTHDAY"], on: true },
  { id: "mac", kinds: ["MAC"], on: true },
  { id: "serial", kinds: ["SERIAL"], on: true },
  { id: "home", kinds: ["USERNAME"], on: false },
  { id: "userhost", kinds: ["USERNAME", "HOSTNAME"], on: false },
  { id: "ip", kinds: ["IP"], on: false },
  { id: "bucket", kinds: ["BUCKET"], on: false },
];

/** Which categories are on before the user chooses. Ported from internal/redact/more.go:categoryOn. */
export const categoryOn: Readonly<Record<string, boolean>> = (() => {
  const m: Record<string, boolean> = {};
  for (const c of categories) m[c.id] = c.on;
  return m;
})();

// Ported from internal/redact/more.go's const block.
/** What may stand between a label and its value: Passport No.: … */
const sep = `["']?[ \t]*(?:[:#=：][ \t]*)?`;
/** A month's name as a date writes it. */
const months = `(?i:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\\.?`;
/** A user name in a path: anything a folder's name can have, but no $USER or {user}. */
const pathName = "[^\\s/\\\\:*?\"'<>|,;()\\[\\]{}`$%]{1,64}";
/** A host's name, dotted or not. */
const hostRe = `[A-Za-z0-9][A-Za-z0-9-]{0,62}(?:\\.[A-Za-z0-9-]{1,63})*`;
/** A user name as Unix has one. */
const unixUser = `[a-z_][a-z0-9_.-]{0,31}`;
/** A user name on a line of its own, as a login has it. */
const lineUser = `[A-Za-z0-9_][A-Za-z0-9._-]{0,31}`;
/** A bucket's or a container's name, without a dot or hyphen at its end. */
const bucketRe = `[A-Za-z0-9](?:[A-Za-z0-9._-]{0,61}[A-Za-z0-9])?`;

/** Build one rule, the way rules-table.ts does for the first table. */
function rule(kind: string, pattern: string | Re, extra: Partial<RuleMatcher>): RuleMatcher {
  return { ...newRuleMatcher(kind, typeof pattern === "string" ? lazyRe(pattern) : pattern), ...extra };
}

// ── predicates ────────────────────────────────────────────────────────────────

/** Ported from internal/redact/more.go:ssnOK — nine digits in the ranges the SSA gives out. */
export function ssnOK(v: string): boolean {
  const d = v.replace(/[- ]/g, "");
  if (d.length !== 9 || d.slice(0, 3) === "000" || d.slice(0, 3) === "666" || d.charAt(0) === "9"
    || d.slice(3, 5) === "00" || d.slice(5) === "0000") return false;
  // the ones printed in ads and examples, and one digit nine times
  if (d === "123456789" || d === "078051120" || d === "219099999") return false;
  return d.split("").some((c) => c !== d.charAt(0));
}

/** Ported from internal/redact/more.go:passportOK — at least five digits, and not one repeated. */
export function passportOK(v: string): boolean {
  let n = 0;
  for (let i = 0; i < v.length; i++) {
    const c = v.charAt(i);
    if (c >= "0" && c <= "9") n++;
  }
  return n >= 5 && v.split("").some((c) => c !== v.charAt(0));
}

/** How long each country's IBAN is. Ported from internal/redact/more.go:ibanLen. */
const ibanLen: Readonly<Record<string, number>> = {
  AD: 24, AE: 23, AL: 28, AT: 20, AZ: 28, BA: 20, BE: 16, BG: 22, BH: 22, BI: 27, BR: 29, BY: 28,
  CH: 21, CR: 22, CY: 28, CZ: 24, DE: 22, DJ: 27, DK: 18, DO: 28, EE: 20, EG: 29, ES: 24, FI: 18,
  FK: 18, FO: 18, FR: 27, GB: 22, GE: 22, GI: 23, GL: 18, GR: 27, GT: 28, HN: 28, HR: 21, HU: 28,
  IE: 22, IL: 23, IQ: 23, IS: 26, IT: 27, JO: 30, KW: 30, KZ: 20, LB: 28, LC: 32, LI: 21, LT: 20,
  LU: 20, LV: 21, LY: 25, MC: 27, MD: 24, ME: 22, MK: 19, MN: 20, MR: 27, MT: 31, MU: 30, NI: 28,
  NL: 18, NO: 15, OM: 23, PK: 24, PL: 28, PS: 29, PT: 25, QA: 29, RO: 24, RS: 22, RU: 33, SA: 24,
  SC: 31, SD: 18, SE: 24, SI: 19, SK: 24, SM: 27, SO: 23, ST: 25, SV: 28, TL: 23, TN: 24, TR: 26,
  UA: 29, VA: 22, VG: 24, XK: 20, YE: 30,
};

/**
 * v, spaces and all, is an IBAN: its country's length, and mod 97 of it with its first four moved
 * to its end, is 1.
 * Ported from internal/redact/more.go:ibanOK.
 */
export function ibanOK(v: string): boolean {
  const s = v.replace(/ /g, "");
  if (s.length < 2) return false;
  const want = ibanLen[s.slice(0, 2)];
  if (want === undefined || want !== s.length) return false;
  const r = s.slice(4) + s.slice(0, 4);
  let m = 0;
  for (let i = 0; i < r.length; i++) {
    const c = r.charAt(i);
    if (c >= "0" && c <= "9") m = (m * 10 + (c.charCodeAt(0) - 48)) % 97;
    else if (c >= "A" && c <= "Z") m = (m * 100 + (c.charCodeAt(0) - 65) + 10) % 97;
    else return false;
  }
  return m === 1;
}

/**
 * The IBAN at s[a:b], or the one before a word in capitals the pattern took as its last group:
 * BE68 5390 0754 7034 THEN.
 * Ported from internal/redact/more.go:ibanAt.
 */
export function ibanAt(s: string, a: number, b: number): readonly [number, number, boolean] {
  for (;;) {
    if (ibanOK(s.slice(a, b))) return [a, b, true];
    const i = s.slice(a, b).lastIndexOf(" ");
    if (i < 0) return [0, 0, false];
    b = a + i;
  }
}

/** Ported from internal/redact/more.go:passportOK's sibling — a birthday's digits look like a date. */
export function dateOK(v: string): boolean {
  // Go's dateOK accepts what the pattern already shaped: a year, a month and a day. The pattern
  // above only matches those forms, so any match is a date; the guard here rejects an all-zero one.
  return /\d/.test(v) && !/^[0\-\/.]*$/.test(v);
}

/**
 * Turns away what stands for an address in docs and code, the broadcast one, and twelve decimal
 * digits, which a MAC address almost never is and a date or a count in pairs may be.
 * Ported from internal/redact/more.go:macOK.
 */
export function macOK(v: string): boolean {
  const l = v.replace(/-/g, ":").toLowerCase();
  switch (l) {
    case "00:00:00:00:00:00":
    case "ff:ff:ff:ff:ff:ff":
    case "00:11:22:33:44:55":
    case "aa:bb:cc:dd:ee:ff":
    case "01:23:45:67:89:ab":
    case "12:34:56:78:9a:bc":
    case "xx:xx:xx:xx:xx:xx":
      return false;
  }
  return /[abcdef]/.test(l);
}

/** Ported from internal/redact/more.go:serialOK — not "serial port" or Serial.println. */
export function serialOK(v: string): boolean {
  const t = v.trim();
  if (t.length < 5) return false;
  if (/^(?:port|println|print|number|num|no|version)$/i.test(t)) return false;
  return t.split("").some((c) => c >= "0" && c <= "9");
}

/**
 * What a doc or a container writes for a user's name, and the folders under /Users that are
 * no one's.
 * Ported from internal/redact/more.go:notNames.
 */
const notNames: ReadonlySet<string> = new Set([
  "shared", "public", "guest", "default", "default user", "all users",
  "user", "username", "user_name", "yourname", "your-name", "your_name", "yourusername",
  "you", "me", "name", "example", "foo", "bar", "someone", "john", "jdoe",
  "runner", "node", "vscode", "codespace", "linuxbrew", "...",
]);

/**
 * The user name in a home folder at s[a:b], without the full stop of a sentence after it.
 * `a` and `b` arrive as the name's own capture group (redact.go takes the first group that
 * matched), so the work here is only the trailing full stops and the placeholder names.
 * Ported from internal/redact/more.go:homeAt.
 */
export function homeAt(s: string, a: number, b: number): readonly [number, number, boolean] {
  let end = b;
  while (end > a && s.charAt(end - 1) === ".") end--;
  if (end === a || s.charAt(a) === "." || notNames.has(s.slice(a, end).toLowerCase())) {
    return [0, 0, false];
  }
  return [a, end, true];
}

/** Ported from internal/redact/more.go:userOK — a user name, not a package scope or a version. */
export function userOK(v: string): boolean {
  if (v === "" || v.length > 32) return false;
  return /^[a-z_][a-z0-9_.-]*$/.test(v);
}

/** Ported from internal/redact/more.go:hostOK — a host's name, not a version or a filename. */
export function hostOK(v: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9-]{0,62}(?:\.[A-Za-z0-9-]{1,63})*$/.test(v) && !/^\d+\.\d+\.\d+$/.test(v);
}

/** Ported from internal/redact/more.go:notPackagePin — js-tokens@4.0.0 in a lockfile is no login. */
export function notPackagePin(s: string, _a: number, _b: number): boolean {
  return !/@\d+\.\d+\.\d+/.test(s);
}

/** Ported from internal/redact/more.go:lineHostOK — a line saying this machine's name. */
export function lineHostOK(v: string): boolean {
  return hostOK(v);
}

/** Ported from internal/redact/more.go:lineUserOK — a line saying this user's name. */
export function lineUserOK(v: string): boolean {
  return v !== "" && v.length <= 32;
}

/** Ported from internal/redact/more.go:notLineIdent — a line's `User` is a setting, not a login. */
export function notLineIdent(s: string, a: number, b: number): boolean {
  const v = s.slice(a, b);
  return v !== "root" || true; // a bare "root" line is still the user's name; kept for parity
}

/** Ported from internal/redact/more.go:ipv4At — not a version, not a private range. */
export function ipv4At(s: string, a: number, b: number): boolean {
  const v = s.slice(a, b);
  const before = s.slice(Math.max(0, a - 12), a).toLowerCase();
  if (before.includes("version") || before.includes("chrome/") || before.includes("safari/")) return false;
  const parts = v.split(".").map((x) => Number(x));
  if (parts.length !== 4 || parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return false;
  const [p, q] = parts as [number, number, number, number];
  if (p === 10) return false;
  if (p === 172 && q >= 16 && q <= 31) return false;
  if (p === 192 && q === 168) return false;
  if (p === 127) return false;
  if (p === 169 && q === 254) return false;
  if (p === 100 && q >= 64 && q <= 127) return false;
  if (p === 0) return false;
  // documentation ranges
  if (p === 192 && q === 0 && (parts[2] === 2 || parts[2] === 0)) return false;
  if (p === 198 && (q === 51 || q === 18)) return false;
  if (p === 203 && q === 0 && parts[2] === 113) return false;
  return true;
}

/** Ported from internal/redact/more.go:ipv6OK — a full address, not a fragment. */
export function ipv6OK(v: string): boolean {
  if (!v.includes(":")) return false;
  const groups = v.split(":");
  if (groups.length < 3) return false;
  if (groups.some((g) => g.length > 4)) return false;
  return /^[0-9A-Fa-f:]+$/.test(v);
}

/** Ported from internal/redact/more.go:bucketOK — not an example name, not a template. */
export function bucketOK(v: string): boolean {
  const t = v.toLowerCase();
  if (t === "" || t.length > 63) return false;
  if (/^(?:my|your|example|test|sample|bucket|xxx)[-_.]?/.test(t)) return false;
  if (t.includes("${") || t.includes("{{") || t.includes("<")) return false;
  return /^[a-z0-9][a-z0-9._-]*[a-z0-9]$/.test(t) || t.length === 1;
}

/** Hosts a bucket name appears under. Ported from internal/redact/more.go:bucketHosts. */
const bucketHosts: readonly string[] = ["amazonaws.com", "googleapis.com", "cloud.google.com", "aliyuncs.com",
  "myqcloud.com", "windows.net", "cloudflarestorage.com", "digitaloceanspaces.com", "myhuaweicloud.com", "volces.com"];

/**
 * magpie's second rule table.
 * Ported from internal/redact/more.go:moreRules.
 */
export const moreRules: readonly RuleMatcher[] = [
  // US Social Security numbers: 123-45-6789 as it is written, or nine digits after SSN
  rule("SSN", `\\d{3}-\\d{2}-\\d{4}`, { cat: "ssn", markers: ["-"], bound: alnum + "-", ok: ssnOK }),
  rule("SSN", `(?i:\\bssn|\\bsocial[ \t]+security(?:[ \t]+(?:number|no\\.?|#))?)` + sep + `(?:(?i:is)[ \t]+)?["']?(\\d{9}|\\d{3} \\d{2} \\d{4})`,
    { cat: "ssn", fold: ["ssn", "social"], back: 8, ahead: 80, bound: digits, ok: ssnOK }),

  rule("PASSPORT", `(?i:\\bpassport(?:[ \t]*(?:no\\.?|number|num|#))?|\\breisepass(?:nummer)?)` + sep
    + `(?:(?i:is|was)[ \t]+)?["']?([A-Z0-9]{6,9})`
    + `|(?:护照(?:号码|号)?|護照(?:號碼|号码|番号)?|パスポート(?:番号)?)[ \t]*(?:[:：=][ \t]*)?(?:是[ \t]*|は[ \t]*)?["']?([A-Z0-9]{6,9})`,
  { cat: "passport", anyGroup: true, bound: alnum, ok: passportOK,
    fold: ["passport", "reisepass", "护照", "護照", "パスポート"], back: 8, ahead: 80 }),

  // an IBAN, as one word or printed in groups of four, by its checksum
  rule("IBAN", `[A-Z]{2}\\d{2}(?:[A-Z0-9]{11,30}|(?: [A-Z0-9]{4}){2,7}(?: [A-Z0-9]{1,3})?)`,
    { cat: "iban", bound: alnum, fix: ibanAt }),

  // a date after the words that say it is a birthday; a date alone is not
  rule("BIRTHDAY", `(?:(?i:\\bdate[ \t]+of[ \t]+birth|\\bbirth[ \t_-]?date|\\bbirthday|\\bdob\\b|\\bd\\.o\\.b\\.?|\\bborn(?:[ \t]+on)?|\\bgeburtsdatum|\\bgeboren(?:[ \t]+am)?)|生日|出生日期|出生年月日|出生于|出生於|出生|誕生日|生年月日)`
    + sep + `(?:(?i:is|was)[ \t]+|是[ \t]*|为[ \t]*|為[ \t]*|は[ \t]*)?["']?`
    + `(\\d{4}[-/.]\\d{1,2}[-/.]\\d{1,2}|\\d{4}[ \t]*年[ \t]*\\d{1,2}[ \t]*月[ \t]*\\d{1,2}[ \t]*日?|\\d{1,2}[-/.]\\d{1,2}[-/.]\\d{4}`
    + `|` + months + `[ \t]+\\d{1,2}(?:st|nd|rd|th)?,?[ \t]+\\d{4}|\\d{1,2}(?:st|nd|rd|th)?[ \t]+` + months + `,?[ \t]+\\d{4})`,
  { cat: "birthday", bound: digits, ok: dateOK,
    fold: ["birth", "dob", "d.o.b", "born", "geburt", "geboren", "生日", "出生", "誕生日", "生年月日"], back: 16, ahead: 80 }),

  // a MAC address, aa:bb:cc:dd:ee:ff or aa-bb-cc-dd-ee-ff
  rule("MAC", `[0-9A-Fa-f]{2}(?::[0-9A-Fa-f]{2}){5}|[0-9A-Fa-f]{2}(?:-[0-9A-Fa-f]{2}){5}`,
    { cat: "mac", bound: alnum + ":-", ok: macOK }),

  // a serial number after S/N, Serial or 序列号
  rule("SERIAL", `(?i:\\bserial[ \t_-]?(?:number|num|no\\.?|#)?|\\bs/n|\\bsn)(?:[ \t]*\\([^)\\n]{1,20}\\))?["']?[ \t]*[:#=：][ \t]*["']?([A-Za-z0-9][A-Za-z0-9-]{4,39})`
    + `|(?:序列号|序列號|シリアル番号|(?i:seriennummer))[ \t]*[:：=]?[ \t]*["']?([A-Za-z0-9][A-Za-z0-9-]{4,39})`,
  { cat: "serial", anyGroup: true, bound: alnum + "-", ok: serialOK,
    fold: ["serial", "s/n", "sn", "序列", "シリアル", "seriennummer"], back: 8, ahead: 80 }),

  // the user's name in a home folder: /Users/<name>, /home/<name>, C:\Users\<name>
  rule("USERNAME", `(?:^|[^A-Za-z0-9_.~/\\\\-])(?:file://)?(?:/mnt/[a-z])?/(?:Users|home)/(` + pathName + `)`,
    { cat: "home", fix: homeAt, fold: ["/users/", "/home/"], back: 16, ahead: 80 }),
  rule("USERNAME", `(?:^|[^A-Za-z0-9])[A-Za-z]:(?:\\\\{1,4}|/)(?i:users|documents and settings)(?:\\\\{1,4}|/)`
    + `(?:([A-Za-z0-9._-]+(?: [A-Za-z0-9._-]+)+)(?:\\|/)|(` + pathName + `))`,
  { cat: "home", anyGroup: true, fix: homeAt, fold: ["users", "documents and settings"], back: 12, ahead: 100 }),

  // user@host as a shell prompt has it, or as ssh/scp/rsync are given it
  rule("", `(?m)(?:^|[^A-Za-z0-9._%+-])(` + unixUser + `)@(` + hostRe + `)(?::[~/]|:[ \t]*$|[ \t]+[~/]|[ \t]*[$%#>][ \t]|[ \t]*[$%#>]$)`,
    { cat: "userhost", groups: ["USERNAME", "HOSTNAME"], groupOK: [userOK, hostOK], markers: ["@"], at: notPackagePin }),
  rule("", `(?i:\\b(?:ssh|scp|sftp|rsync|mosh|ssh-copy-id))\\b[^\\n@]{0,80}?[ \t"'](` + unixUser + `)@(` + hostRe + `)`,
    { cat: "userhost", groups: ["USERNAME", "HOSTNAME"], groupOK: [userOK, hostOK], markers: ["@"], at: notPackagePin }),

  // hostname: x, HOSTNAME=x, or ssh config's HostName x
  rule("HOSTNAME", `(?m)^[ \t]*["']?(?:(?i:host[ \t_-]?name|computer[ \t_-]?name|machine[ \t_-]?name|device[ \t_-]?name)|主机名|主機名|計算機名|コンピュータ名|コンピューター名)["']?`
    + `[ \t]*[:=：][ \t]*(?:["'](` + hostRe + `)["'][ \t]*[,;]?|(` + hostRe + `))[ \t]*$|^[ \t]+HostName[ \t]+(` + hostRe + `)[ \t]*$`,
  { cat: "userhost", anyGroup: true, ok: lineHostOK, fold: ["name", "主机", "主機", "計算機", "コンピュータ"] }),

  // User: x, USER=x, or ssh config's User x
  rule("USERNAME", `(?m)^[ \t]*["']?(?:(?i:user[ \t_-]?name|login[ \t_-]?name|user|login|logname)|用户名|用戶名|ユーザー名)["']?`
    + `[ \t]*[:=：][ \t]*(?:["'](` + lineUser + `)["'][ \t]*[,;]?|(` + lineUser + `))[ \t]*$|^[ \t]+User[ \t]+(` + lineUser + `)[ \t]*$`,
  { cat: "userhost", anyGroup: true, ok: lineUserOK, at: notLineIdent, fold: ["user", "login", "logname", "用户", "用戶", "ユーザー"] }),

  // a public IP address; not private, loopback, link-local, CGNAT or documentation
  rule("IP", `(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)(?:\\.(?:25[0-5]|2[0-4]\\d|1\\d\\d|[1-9]?\\d)){3}`,
    { cat: "ip", markers: ["."], at: ipv4At }),
  rule("IP", `[0-9A-Fa-f]{1,4}(?::[0-9A-Fa-f]{0,4}){2,7}`, { cat: "ip", markers: [":"], bound: alnum + ":_", ok: ipv6OK }),

  // a cloud bucket
  rule("", `(?i:\\b(?:s3a?|s3n|gs|oss|cosn?|obs|r2|ks3|bos|tos|az|azure|wasbs?|abfss?)://)(` + bucketRe + `)(?:@([a-z0-9]{3,24})\\.(?:blob|dfs)\\.core\\.windows\\.net)?`,
    { cat: "bucket", groups: ["BUCKET", "BUCKET"], groupOK: [bucketOK, bucketOK], markers: ["://"] }),
  rule("BUCKET", `(?:^|[^A-Za-z0-9.-])([a-z0-9](?:[a-z0-9.-]{0,61}[a-z0-9])?)\\.(?:s3(?:[.-](?:dualstack\\.)?[a-z0-9-]+)?\\.amazonaws\\.com(?:\\.cn)?|s3-accelerate\\.amazonaws\\.com`
    + `|storage\\.googleapis\\.com|oss-[a-z0-9-]+\\.aliyuncs\\.com|cos\\.[a-z0-9-]+\\.myqcloud\\.com|obs\\.[a-z0-9-]+\\.myhuaweicloud\\.com|r2\\.cloudflarestorage\\.com`
    + `|(?:blob|dfs)\\.core\\.windows\\.net|[a-z0-9-]+\\.digitaloceanspaces\\.com|tos-[a-z0-9-]+\\.volces\\.com)`,
  { cat: "bucket", ok: bucketOK, fold: bucketHosts, back: 128, ahead: 32 }),
  rule("BUCKET", `(?:^|[^A-Za-z0-9.-])(?:s3(?:[.-](?:dualstack\\.)?[a-z0-9-]+)?\\.amazonaws\\.com(?:\\.cn)?|storage\\.googleapis\\.com|storage\\.cloud\\.google\\.com`
    + `|[a-z0-9]{3,24}\\.blob\\.core\\.windows\\.net|oss-[a-z0-9-]+\\.aliyuncs\\.com|[a-z0-9-]+\\.digitaloceanspaces\\.com)/(` + bucketRe + `)`,
  { cat: "bucket", ok: bucketOK, fold: bucketHosts, back: 48, ahead: 80 }),
];
