/**
 * Anthropic only accepts tool_use ids of [A-Za-z0-9_-]. An id that came from another vendor is
 * encoded once with a stable prefix; the same id comes back unchanged on the next turn. The
 * reply id and the base64 alphabet are handled here too. Port of the id helpers in
 * internal/gateway/anthropic.go.
 * @module services/gateway/anthropic-ids
 */

/** Prefix that marks an encoded call id. Ported from internal/gateway/anthropic.go:anthropicIDMark. */
export const anthropicIDMark = "mp_";

/** The only characters Anthropic accepts in a call id. */
const safeIDChars = /^[A-Za-z0-9_-]+$/;

/** A safe id, or the prefix plus its base64url. Ported from internal/gateway/anthropic.go:safeCallID. */
export function safeCallID(mark: string, id: string): string {
  if (safeIDChars.test(id) && !id.startsWith(mark)) return id;
  return mark + base64URLEncode(id);
}

/** The id safeCallID was given, or id itself. Ported from internal/gateway/anthropic.go:rawCallID. */
export function rawCallID(mark: string, id: string): string {
  if (!id.startsWith(mark) || !safeIDChars.test(id)) return id;
  const raw = base64URLDecode(id.slice(mark.length));
  if (raw === undefined || raw === "" || !isUTF8(raw) || safeCallID(mark, raw) !== id) return id;
  return raw;
}

/** An id for an Anthropic client. Ported from internal/gateway/anthropic.go:anthropicOutID. */
export function anthropicOutID(id: string): string {
  if (id === "") return id;
  return safeCallID(anthropicIDMark, id);
}

/** An id that came from an Anthropic client. Ported from internal/gateway/anthropic.go:anthropicInID. */
export function anthropicInID(id: string): string {
  return rawCallID(anthropicIDMark, id);
}

/** A reply id as Anthropic writes it. Ported from internal/gateway/anthropic.go:anthropicID. */
export function anthropicID(id: string, newID: () => string): string {
  if (id === "") return "msg_" + newID();
  if (id.startsWith("msg_")) return id;
  return "msg_" + id.replace(/^chatcmpl-/, "");
}

/** base64url without padding, as Go's RawURLEncoding does. */
function base64URLEncode(s: string): string {
  const bytes = utf8Bytes(s);
  let bits = "";
  for (const b of bytes) bits += b.toString(2).padStart(8, "0");
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let out = "";
  for (let i = 0; i < bits.length; i += 6) {
    const chunk = bits.slice(i, i + 6).padEnd(6, "0");
    out += alphabet[Number.parseInt(chunk, 2)];
  }
  return out;
}

/** Decode base64url without padding; undefined when it is not one. */
function base64URLDecode(s: string): string | undefined {
  if (!/^[A-Za-z0-9_-]*$/.test(s)) return undefined;
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  let bits = "";
  for (const c of s) {
    const i = alphabet.indexOf(c);
    if (i < 0) return undefined;
    bits += i.toString(2).padStart(6, "0");
  }
  const bytes: number[] = [];
  for (let i = 0; i + 8 <= bits.length; i += 8) bytes.push(Number.parseInt(bits.slice(i, i + 8), 2));
  return utf8Text(bytes);
}

/** UTF-8 bytes of a string. */
function utf8Bytes(s: string): number[] {
  const out: number[] = [];
  for (const c of s) {
    const cp = c.codePointAt(0);
    if (cp === undefined) continue;
    if (cp < 0x80) out.push(cp);
    else if (cp < 0x800) out.push(0xc0 | (cp >> 6), 0x80 | (cp & 0x3f));
    else if (cp < 0x10000) out.push(0xe0 | (cp >> 12), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
    else out.push(0xf0 | (cp >> 18), 0x80 | ((cp >> 12) & 0x3f), 0x80 | ((cp >> 6) & 0x3f), 0x80 | (cp & 0x3f));
  }
  return out;
}

/** UTF-8 text of bytes, or undefined on an invalid sequence. */
function utf8Text(bytes: readonly number[]): string | undefined {
  const out: number[] = [];
  for (let i = 0; i < bytes.length;) {
    const b = bytes[i];
    if (b === undefined) return undefined;
    let cp: number;
    let n: number;
    if (b < 0x80) {
      cp = b;
      n = 1;
    } else if (b >= 0xc2 && b <= 0xdf) {
      cp = b & 0x1f;
      n = 2;
    } else if (b >= 0xe0 && b <= 0xef) {
      cp = b & 0x0f;
      n = 3;
    } else if (b >= 0xf0 && b <= 0xf4) {
      cp = b & 0x07;
      n = 4;
    } else {
      return undefined;
    }
    if (i + n > bytes.length) return undefined;
    for (let j = 1; j < n; j++) {
      const next = bytes[i + j];
      if (next === undefined || (next & 0xc0) !== 0x80) return undefined;
      cp = (cp << 6) | (next & 0x3f);
    }
    if (cp > 0x10ffff || (cp >= 0xd800 && cp <= 0xdfff)) return undefined;
    out.push(cp);
    i += n;
  }
  return String.fromCodePoint(...out);
}

/** Whether a byte string is valid UTF-8. */
function isUTF8(s: string): boolean {
  return utf8Text(utf8Bytes(s)) !== undefined;
}
