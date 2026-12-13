/**
 * The little tests a rule calls to tell a secret from a word, an address from a file name, a
 * phone number from a decimal: transcribed from internal/redact/redact.go's helpers. They are
 * pure; the one table the snapshot doesn't carry (the public suffix list) is a port.
 * @module services/gateway/redact/words
 */

import { lazyRe, type Re } from "./types.ts";

/** What a password is called in Chinese, Japanese and Korean. Ported from internal/redact/redact.go:cjkPasswordNames. */
export const cjkPasswordNames: readonly string[] = ["密码", "密碼", "口令", "PIN码", "PIN碼", "PIN 码", "安全码", "安全碼", "パスワード", "暗証番号", "비밀번호", "암호", "비번"];
/** What a key, a secret or a token is called. Ported from internal/redact/redact.go:cjkKeyNames. */
export const cjkKeyNames: readonly string[] = [
  "密钥", "密鑰", "秘钥", "秘鑰", "私钥", "私鑰", "金钥", "金鑰", "令牌", "权杖", "權杖", "授权码", "授權碼",
  "秘密鍵", "トークン", "シークレット", "APIキー", "アクセスキー",
  "토큰", "비밀키", "API 키", "API키",
];
/** What stands between a name and its value in a Chinese message. Ported from internal/redact/redact.go:cjkCopulas. */
export const cjkCopulas: readonly string[] = ["为", "為", "是", "："];

/** The characters of a secret's value. Ported from internal/redact/redact.go:quote/secretCh. */
export const quote: string = `(?:\\\\?["'])?`;
/** The characters of a secret's value. Ported from internal/redact/redact.go:quote/secretCh. */
export const secretCh: string = `[A-Za-z0-9_\\-./+=~!@#%^&*]`;
/** Ported from internal/redact/redact.go:alnum/tokenCh/digits. */
export const alnum: string = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
/** Ported from internal/redact/redact.go:alnum/tokenCh/digits. */
export const tokenCh: string = alnum + "_-";
/** Ported from internal/redact/redact.go:alnum/tokenCh/digits. */
export const digits: string = "0123456789";

/** Names as fold has them, in lower case. Ported from internal/redact/redact.go:lowerAll. */
export function lowerAll(names: readonly string[]): string[] {
  return names.map((n) => n.toLowerCase());
}

/** A value after one of names. Ported from internal/redact/redact.go:cjkNamed. */
export function cjkNamed(names: readonly string[]): Re {
  return lazyRe(`(?i)(?:${names.join("|")})[ \\t]*(?:[:：=][ \\t]*|[为為是][ \\t]*[:：]?[ \\t]*|は[ \\t]*|는[ \\t]*)?(?:\\\\?["'“「])?(${secretCh}{3,63}[A-Za-z0-9_\\-/+=~!@#%^&*])`);
}

/** Field names and the marker each implies. Ported from internal/redact/redact.go:fieldNames. */
interface FieldName {
  readonly re: string;
  readonly marker: string;
}
type FieldNames = readonly FieldName[];

/** What a field holding a secret has in its name. Ported from internal/redact/redact.go:secretNames. */
export const secretNames: FieldNames = [
  { re: "password", marker: "pass" }, { re: "passwd", marker: "pass" },
  { re: "passphrase", marker: "pass" },
  { re: "secret", marker: "secret" },
  { re: "token", marker: "token" },
  { re: "api[_-]?key", marker: "key" }, { re: "access[_-]?key", marker: "key" },
  { re: "private[_-]?key", marker: "key" }, { re: "priv[_-]?key", marker: "key" },
  { re: "credential", marker: "credential" },
];

/** Alternation of the patterns. Ported from internal/redact/redact.go:fieldNames.pattern. */
export function patternOf(f: FieldNames): string {
  return f.map((n) => n.re).join("|");
}

/** Each name's marker in lower case, upper case and capitalised. Ported from internal/redact/redact.go:fieldNames.markers. */
export function markersOf(f: FieldNames): string[] {
  const out: string[] = [];
  for (const n of f) {
    for (const m of [n.marker, n.marker.toUpperCase(), n.marker.slice(0, 1).toUpperCase() + n.marker.slice(1)]) {
      if (!out.includes(m)) out.push(m);
    }
  }
  return out;
}

/** The three forms of one field name, for a rule's markers. Ported from internal/redact/redact.go:fieldNames{{...}}.markers. */
export function fieldMarkers(re: string, marker: string): string[] {
  return markersOf([{ re, marker }]);
}

/** Turn away what stands in for a value. Ported from internal/redact/redact.go:notAVariable. */
export function notAVariable(v: string): boolean {
  if (v.length === 0 || "$%{<[*".includes(v[0])) return false;
  return v.replace(/^[*xX.]+|[*xX.]+$/g, "") !== "";
}

/** A key's or token's value, not a word or a number. Ported from internal/redact/redact.go:keyValue. */
export function keyValue(v: string): boolean {
  if (!notAVariable(v)) return false;
  const letter = [...v].some((r) => r >= "A" && r <= "Z" || r >= "a" && r <= "z");
  return letter && (/[0-9]/.test(v) || v.length >= 16);
}

/** What stands between a name and a key's value. Ported from internal/redact/redact.go:keySeparators. */
export const keySeparators: readonly string[] = ["为", "為", "是", "：", ":", "=", "は", "는"];
/** What a number counts when one follows it. Ported from internal/redact/redact.go:quantityUnits. */
export const quantityUnits: readonly string[] = ["位", "比特", "字节", "字節", "个", "個", "次", "秒", "毫秒", "分钟", "分鐘", "小时", "小時", "天", "年", "bit", "byte", "ms", "sec", "min", "ビット", "バイト", "비트", "바이트"];

/** A path of identifiers. Ported from internal/redact/redact.go:identPath. */
export const identPath: Re = lazyRe(`^[A-Za-z_][A-Za-z0-9_]*(?:\\.[A-Za-z0-9_]+)*$`);

/** keyValue at s[a:b], or six digits after a name, unless it is a path, version or time. Ported from internal/redact/redact.go:keyAt. */
export function keyAt(s: string, a: number, b: number): boolean {
  const v = s.slice(a, b);
  if (pathValue(v) || versionValue(v) || timestampValue(v)) return false;
  if (keyValue(v)) return true;
  if (v.length < 6 || v.replace(/[0-9]/g, "") !== "") return false;
  const before = s.slice(0, a).replace(/[ \t"'“「\\]+$/, "");
  const after = s.slice(b).replace(/^[ \t]+/, "");
  return keySeparators.some((c) => before.endsWith(c)) && !quantityUnits.some((u) => after.startsWith(u));
}

/** A value that looks like a secret, not code. Ported from internal/redact/redact.go:secretValue. */
export function secretValue(v: string): boolean {
  if (!notAVariable(v) || v.startsWith("process.env") || v.startsWith("os.")) return false;
  return /[0-9]/.test(v) && [...v].some((r) => r >= "A" && r <= "Z" || r >= "a" && r <= "z");
}

/** Code naming a secret is not the secret. Ported from internal/redact/redact.go:notCode. */
export function notCode(s: string, a: number, b: number): boolean {
  if (!identPath.matchString(s.slice(a, b))) return true;
  const rest = s.slice(b).replace(/^[ \t]+/, "");
  if (rest.startsWith("(")) return false;
  if (a > 0 && (s[a - 1] === '"' || s[a - 1] === "'") || !s.slice(0, a).replace(/[ \t]+$/, "").endsWith(":")) return true;
  return rest === "" || !";,)}]|?&<>".includes(rest[0]);
}

/** A value that is the next field's assignment is not this one's. Reconstructed from redact.go:rule.field's comment (fieldvalue.go is outside the snapshot). */
export function fieldAt(s: string, a: number, b: number): boolean {
  const rest = s.slice(b).replace(/^[ \t]+/, "");
  return !/^(?:\\?["'])?[A-Za-z0-9_.\-]+(?:\\?["'])?[ \t]*[:=]/.test(rest);
}

/** An upper-case name that only ends in key is code, not a secret. Ported from internal/redact/redact.go:notAPlainKey. */
export function notAPlainKey(s: string, a: number, b: number): boolean {
  let i = a;
  while (i > 0 && `"' \t:=`.includes(s[i - 1])) i--;
  const end = i;
  while (i > 0 && (alnum + "_.-").includes(s[i - 1])) i--;
  const name = s.slice(i, end).toLowerCase();
  return !name.endsWith("sort_key") && !name.endsWith("cache_key") && !name.endsWith("prompt_cache_key") && !name.endsWith("public_key");
}

/** Both boundaries on a name that only ends in _KEY or _PASS. Ported from internal/redact/redact.go:notPlainKeyOrCode. */
export function notPlainKeyOrCode(s: string, a: number, b: number): boolean {
  return notAPlainKey(s, a, b) && notCode(s, a, b);
}

/** notPlainKeyOrCode with the value-side reading the SECRET rules gained. Ported from internal/redact/redact.go:namedSecretAt. */
export function namedSecretAt(s: string, a: number, b: number): boolean {
  return notPlainKeyOrCode(s, a, b) && fieldAt(s, a, b);
}

/** The alternate, non-ASCII helpers fieldvalue.go supplies at redact.go:keyAt's call. */
function pathValue(v: string): boolean {
  return v.startsWith("~/.ssh/") || v.startsWith("/etc/") || v.includes("/.ssh/");
}
/** A version is not a key. Reconstructed from internal/redact/redact.go:keyAt's comment. */
function versionValue(v: string): boolean {
  return /^\d+(?:\.\d+){1,}(?:[-+][\w.-]+)?$/.test(v);
}
/** A moment is not a key. Reconstructed from internal/redact/redact.go:keyAt's comment. */
function timestampValue(v: string): boolean {
  return /^\d{4}-\d{2}-\d{2}(?:[T ]\d{2}:\d{2}(?::\d{2})?)?$/.test(v);
}

/** Whether s[a] is inside a URL's authority. Ported from internal/redact/redact.go:inUserinfo. */
export function inUserinfo(s: string, a: number): boolean {
  let i = a;
  while (i > 0 && !" \t\r\n/?#\"'<>@`".includes(s[i - 1])) i--;
  if (i < 3 || s[i - 1] !== "/" || s[i - 2] !== "/" || s[i - 3] !== ":") return false;
  const j = i - 3;
  let k = j;
  while (k > 0 && /[A-Za-z0-9+.-]/.test(s[k - 1])) k--;
  while (k < j && !/[A-Za-z]/.test(s[k])) k++;
  return k < j;
}

/** Where an email can be. Ported from internal/redact/redact.go:emailAt/notUserinfo. */
export function emailAt(s: string, a: number, b: number): boolean {
  if (a > 0 && s[a - 1] === ".") return false;
  if (b + 1 < s.length && s[b] === "." && tokenCh.includes(s[b + 1])) return false;
  return !inUserinfo(s, a);
}

/** A password in user:password@host is hidden only if it isn't written again in the URL. Ported from internal/redact/redact.go:hiddenInURL. */
export function hiddenInURL(s: string, a: number, b: number): boolean {
  const pw = s.slice(a, b);
  const i = s.slice(0, a).lastIndexOf("//");
  if (i < 0 || s[a - 1] !== ":") return true;
  if (s.slice(i + 2, a - 1) === pw) return false;
  let end = b + 1;
  while (end < s.length && !" \t\r\n\"'<>`\\)]}".includes(s[end])) end++;
  if (b + 1 > end) return true;
  for (const part of s.slice(b + 1, end).split(/[/.?#&=;,@]+/)) {
    if (part === pw) return false;
  }
  return true;
}

/** Names a binary's tables are reached through. Ported from internal/redact/redact.go:linkerWords. */
export const linkerWords: Readonly<Record<string, boolean>> = { plt: true, got: true, sec: true, iplt: true, igot: true };
/** Prompt files that are no address. Ported from internal/redact/redact.go:docFiles. */
export const docFiles: Readonly<Record<string, boolean>> = {
  "agents.md": true, "claude.md": true, "gemini.md": true, "readme.md": true, "skill.md": true,
  "changelog.md": true, "contributing.md": true, "license.md": true, "lessons.md": true, "todo.md": true,
  "copilot-instructions.md": true, "crush.md": true, "qwen.md": true, "iflow.md": true, "warp.md": true,
};
/** TLDs an organisation's own mail can end in. Ported from internal/redact/redact.go:localTLDs. */
export const localTLDs: Readonly<Record<string, boolean>> = { local: true, internal: true, lan: true, corp: true, home: true, intranet: true, localdomain: true };

/** Whether tld is one mail can be sent to. Ported from internal/redact/redact.go:mailTLD, with the public suffix list injected. */
export function mailTLD(tld: string, icann: (tld: string) => boolean): boolean {
  return localTLDs[tld] === true || icann(tld);
}

/** Whether host can be a mail domain. Ported from internal/redact/redact.go:mailHost. */
export function mailHost(local: string, host: string): boolean {
  if (local.endsWith("@") || !host.includes(".") || host.replace(/^\.+|\.+$/g, "") !== host) return false;
  let linker = true;
  for (const l of host.split(".")) {
    if (l === "" || /[\u0000-\u007f]/.test(l) && [...l].some((r) => r !== "-" && !(r >= "a" && r <= "z") && !(r >= "0" && r <= "9"))) return false;
    if (linkerWords[l] !== true) linker = false;
  }
  return !linker;
}

/** File extensions that are no top-level domain. Ported from internal/redact/redact.go:fileExt. */
export const fileExt: Readonly<Record<string, boolean>> = {
  jpg: true, jpeg: true, png: true, gif: true, webp: true, svg: true, heic: true, heif: true,
  avif: true, bmp: true, tif: true, tiff: true, ico: true, icns: true, pdf: true,
  svgz: true, apng: true, jxl: true, psd: true, eps: true, lottie: true,
  mp4: true, m4v: true, webm: true, mkv: true, avi: true, mp3: true, m4a: true, wav: true,
  ogg: true, flac: true, aac: true, ttf: true, otf: true, woff: true, woff2: true, eot: true,
  json: true, yaml: true, yml: true, toml: true, xml: true, txt: true, csv: true, tsv: true,
  log: true, html: true, htm: true, css: true, scss: true, less: true, js: true, mjs: true,
  cjs: true, jsx: true, ts: true, tsx: true, doc: true, docx: true, xls: true, xlsx: true,
  ppt: true, pptx: true, gz: true, tgz: true, tar: true, rar: true, "7z": true, dmg: true,
};
/** Extensions that are top-level domains too, portable only with a scale before. Ported from internal/redact/redact.go:scaleExt. */
export const scaleExt: Readonly<Record<string, boolean>> = { zip: true, mov: true, md: true, map: true };
/** A scale before such an extension. Ported from internal/redact/redact.go:scaleRe. */
export const scaleRe: Re = lazyRe(`^[0-9]+(?:\\.[0-9]+)?x$`);

/** Whether what follows an @ is the end of a file's name. Ported from internal/redact/redact.go:fileHost. */
export function fileHost(host: string): boolean {
  const dot = host.lastIndexOf(".");
  const ext = host.slice(dot + 1);
  return fileExt[ext] === true || dot > 0 && scaleExt[ext] === true && scaleRe.matchString(host.slice(0, dot));
}

/** Host with the file extensions at its end taken off. Ported from internal/redact/redact.go:fileStem. */
export function fileStem(host: string): string {
  for (;;) {
    const dot = host.lastIndexOf(".");
    if (dot < 0 || fileExt[host.slice(dot + 1)] !== true) return host;
    host = host.slice(0, dot);
  }
}

/** Whether a matched address is someone's. Ported from internal/redact/redact.go:realEmail. */
export function realEmail(v: string, icann: (tld: string) => boolean): boolean {
  const at = v.lastIndexOf("@");
  if (v.slice(0, at).toLowerCase() === "git") return false;
  let host = v.slice(at + 1).toLowerCase();
  if (!mailHost(v.slice(0, at), host)) return false;
  if (fileHost(host)) {
    host = fileStem(host);
    if (!host.includes(".") || fileHost(host) || !mailHost(v.slice(0, at), host)) return false;
  }
  if (docFiles[host] === true || !mailTLD(host.slice(host.lastIndexOf(".") + 1), icann)) return false;
  for (const fake of ["example.com", "example.org", "example.net", "localhost", ".test", ".invalid", ".example"]) {
    if (host === fake.slice(1) && fake.startsWith(".") || host === fake || host.endsWith(fake)) return false;
  }
  return !host.startsWith("noreply") && !v.includes("noreply@");
}

/** The check digit of a Chinese ID. Ported from internal/redact/redact.go:chineseID. */
export function chineseID(v: string): boolean {
  const w = [7, 9, 10, 5, 8, 4, 2, 1, 6, 3, 7, 9, 10, 5, 8, 4, 2];
  let sum = 0;
  for (let i = 0; i < 17; i++) sum += (v.charCodeAt(i) - 48) * w[i];
  return v.slice(17).toUpperCase() === "10X98765432"[sum % 11];
}

/** Luhn's check for a bank card. Ported from internal/redact/redact.go:luhn. */
export function luhn(v: string): boolean {
  const ds: number[] = [];
  for (const r of v) if (r >= "0" && r <= "9") ds.push(Number(r));
  if (ds.length < 15 || ds.length > 19) return false;
  let sum = 0;
  for (let i = 0; i < ds.length; i++) {
    let d = ds[ds.length - 1 - i];
    if (i % 2 === 1) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
  }
  return sum % 10 === 0;
}

/** A cache of any-case patterns, standing in for internal/redact/redact.go:anyCases. */
export class AnyCases {
  private readonly cache = new Map<string, RegExp>();
  /** w as written but in any case. Ported from internal/redact/redact.go:anyCase. */
  of(w: string): RegExp {
    const hit = this.cache.get(w);
    if (hit !== undefined) return hit;
    const escaped = w.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const re = new RegExp(escaped, "gi");
    this.cache.set(w, re);
    return re;
  }
}

/** A letter, digit or _ of a script that puts spaces between words. Ported from internal/redact/redact.go:wordRune. */
export function wordRune(r: string): boolean {
  if (r === "_") return true;
  if (!/[\p{L}\p{N}]/u.test(r)) return false;
  return !/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u.test(r);
}

/** Whether s[a:b] is a word of its own. Ported from internal/redact/redact.go:wholeWord. */
export function wholeWord(s: string, a: number, b: number): boolean {
  const body = s.slice(a, b);
  const first = [...body][0];
  const last = [...body].slice(-1)[0];
  if (first === undefined || last === undefined) return false;
  if (wordRune(first) && a > 0) {
    const before = [...s.slice(0, a)];
    const r = before.slice(-1)[0];
    const n = r === undefined ? 0 : r.length;
    if (r !== undefined && wordRune(r)) return false;
    if (/[0-9]/.test(first) && r === ".") {
      const p = [...s.slice(0, a - n)].slice(-1)[0];
      if (p !== undefined && /[0-9]/.test(p)) return false;
    }
  }
  if (wordRune(last) && b < s.length) {
    const after = [...s.slice(b)];
    const r = after[0];
    const n = r === undefined ? 0 : r.length;
    if (r !== undefined && wordRune(r)) return false;
    if (/[0-9]/.test(last) && r === ".") {
      const f = [...s.slice(b + n)][0];
      if (f !== undefined && /[0-9]/.test(f)) return false;
    }
  }
  return true;
}

/** A placeholder's body, as a model may write it back. Ported from internal/redact/redact.go:placeholderBody. */
export const placeholderBody: Re = lazyRe(`[A-Za-z][A-Za-z0-9_]*_[A-Za-z2-7]{8}`);

/** Whether c is a word byte. Ported from internal/redact/redact.go:isWordByte. */
export function isWordByte(c: string): boolean {
  return /[A-Za-z0-9_]/.test(c);
}

/** Whether pre ends in a percent-encoded brace. Ported from internal/redact/redact.go:encodedBefore. */
export function encodedBefore(pre: string): boolean {
  while (pre.endsWith("%20")) pre = pre.slice(0, -3);
  return pre.length >= 3 && pre.slice(-3).toLowerCase() === "%7b";
}

/** Whether a rune is a letter. Ported from internal/redact/redact.go:isLetter. */
export function isLetter(c: string): boolean {
  return /[A-Za-z]/.test(c);
}

/** Any of subs is in s. Ported from internal/redact/redact.go:containsAny. */
export function containsAny(s: string, subs: readonly string[]): boolean {
  return subs.some((x) => s.includes(x));
}

/** s with only its ASCII letters in lower case. Ported from internal/redact/redact.go:lowerASCII. */
export function lowerASCII(s: string): string {
  let i = 0;
  while (i < s.length && !(s[i] >= "A" && s[i] <= "Z")) i++;
  if (i === s.length) return s;
  const b = [...s];
  for (; i < b.length; i++) {
    const c = b[i];
    if (c >= "A" && c <= "Z") b[i] = String.fromCharCode(c.charCodeAt(0) + 32);
  }
  return b.join("");
}
