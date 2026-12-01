/**
 * PNG character cards: the `chara` / `ccv3` tEXt payload walk and the nested-PNG fallback.
 *
 * Why a byte-level walk and not a regex over the file text: cards from chub / characterhub are PNGs
 * whose JSON sits in a tEXt chunk (keyword \0 text), and reading the file as text destroys the
 * chunk structure. Written here from the PNG spec rather than ported — SillyTavern's implementation
 * is AGPL. Bytes and base64 arrive through {@link PngPorts} so this module stays free of
 * `atob` / `TextDecoder`.
 * @module services/ui/prompt-editor/png
 */

/** Bytes → text, and base64 → bytes. Injected so this module stays free of `atob`/`TextDecoder`. */
export interface PngPorts {
  fromBase64(b64: string): Uint8Array;
  decodeBytes(bytes: Uint8Array): string;
}

const PNG_SIGNATURE = 0x89504e47;

/**
 * Walk the PNG chunk list and return the `chara` / `ccv3` tEXt payloads.
 *
 * Cards from chub / characterhub are PNGs whose JSON sits in a tEXt chunk (keyword \0 text), so this
 * must be a byte-level walk: reading the file as text destroys the chunk structure. Written here
 * from the PNG spec rather than ported — SillyTavern's implementation is AGPL.
 */
export function pngTextChunks(bytes: Uint8Array): Record<string, string> {
  const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  if (bytes.length < 8 || dv.getUint32(0) !== PNG_SIGNATURE) throw new Error("不是 PNG（签名不符）");
  const found: Record<string, string> = {};
  let off = 8;
  while (off + 8 <= bytes.length) {
    const len = dv.getUint32(off);
    let type = "";
    for (let k = 0; k < 4; k++) type += String.fromCharCode(bytes[off + 4 + k]);
    const dataStart = off + 8;
    if (dataStart + len > bytes.length) break;
    if (type === "tEXt") {
      let nul = -1;
      for (let q = dataStart; q < dataStart + len; q++) {
        if (bytes[q] === 0) {
          nul = q;
          break;
        }
      }
      if (nul > 0) {
        let key = "";
        for (let a = dataStart; a < nul; a++) key += String.fromCharCode(bytes[a]);
        let txt = "";
        for (let b = nul + 1; b < dataStart + len; b++) txt += String.fromCharCode(bytes[b]);
        if (key === "chara" || key === "ccv3") found[key] = txt;
      }
    }
    off = dataStart + len + 4;
    if (type === "IEND") break;
  }
  if (!found["ccv3"] && !found["chara"]) {
    throw new Error("PNG 里没有 chara / ccv3 文本块（不是角色卡，或用了不支持的编码）");
  }
  return found;
}

/**
 * PNG card → parsed JSON. `ccv3` wins over `chara`. Some exports wrap the JSON in yet another PNG,
 * so a parse failure retries the decoded bytes as a PNG before giving up.
 */
export function pngCardToJson(bytes: Uint8Array, ports: PngPorts): unknown {
  const chunks = pngTextChunks(bytes);
  const pick = chunks["ccv3"] || chunks["chara"];
  const inner = ports.fromBase64(pick.trim());
  const json = ports.decodeBytes(inner);
  try {
    return JSON.parse(json);
  } catch {
    return pngCardToJson(inner, ports);
  }
}
