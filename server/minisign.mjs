// server/minisign.mjs — minisign verification and signing over node:crypto only.
//
// Why this exists: a downloaded UI bundle is code the desktop shell will execute with local
// privileges (IPC, filesystem, commands). The manifest therefore has to be signed with the SAME
// minisign key the Tauri updater already uses (`plugins.updater.pubkey` in tauri.conf.json), and
// the sidecar must refuse anything that does not verify. There is no second trust root.
//
// Formats implemented (classic minisign, Ed25519):
//   public key text:  "untrusted comment: …\n<base64(2-byte alg | 8-byte key id | 32-byte key)>"
//   signature text:   "untrusted comment: …\n<base64(2-byte alg | 8-byte key id | 64-byte sig)>\n
//                      trusted comment: …\n<base64(64-byte global sig)>"
//   signature file:   Tauri's updater writes base64(signature text) (one line); minisign itself
//                     writes the text. Both are accepted on read; we WRITE the Tauri form so the
//                     same file can be inspected with the updater's own tooling conventions.
//
// Algorithms: "ED" = Ed25519 over BLAKE2b-512(contents) (what `tauri signer sign` emits today),
//             "Ed" = legacy Ed25519 over the contents directly. Both verify; we sign with "ED".
//
// Node has EVP blake2b512 but not a 256-bit variant (createHash("blake2b512",{outputLength}) is
// rejected by OpenSSL), so the encrypted-secret-key checksum is NOT re-computed. Decryption is
// instead validated by re-deriving the Ed25519 public key from the decrypted 32-byte seed and
// comparing it with the stored public half — a stronger check with the same failure surface.
// Node's scrypt takes the same N/r/p parameters minisign derives from its opslimit/memlimit fields.

import crypto from "node:crypto";
import fs from "node:fs";

const ALG_ED = "Ed";
const ALG_ED_PREHASHED = "ED";
const KDF_SCRYPT = "Sc";
const KDF_NONE = "\0\0";
const CHK_ALG = "B2";
const SECRET_KEY_BYTES = 158;
const PUBLIC_KEY_BYTES = 42;
const SIGNATURE_BYTES = 74;

const PKCS8_ED25519_PREFIX = Buffer.from("302e020100300506032b657004220420", "hex");
const SPKI_ED25519_PREFIX = Buffer.from("302a300506032b6570032100", "hex");

/** Strict base64 (allows internal whitespace from wrapped env values, rejects other junk). */
function decodeBase64(value, label) {
  const raw = String(value == null ? "" : value).replace(/\s+/g, "");
  if (raw === "") throw new Error(`${label} 为空`);
  if (!/^[A-Za-z0-9+/]+={0,2}$/.test(raw) || raw.length % 4 !== 0) throw new Error(`${label} 不是合法 base64`);
  const bytes = Buffer.from(raw, "base64");
  if (bytes.length === 0) throw new Error(`${label} 解码为空`);
  return bytes;
}

function decodeBoxText(value, label) {
  let text = String(value == null ? "" : value).trim();
  if (text.includes("untrusted comment:")) return text;
  // Tauri stores keys as base64 of the minisign text; a bare base64 line is that form.
  const bytes = decodeBase64(text, label);
  text = bytes.toString("utf8");
  if (!text.includes("untrusted comment:")) throw new Error(`${label} 缺少 minisign 头（untrusted comment）`);
  return text;
}

function boxLines(text) {
  return String(text)
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line !== "");
}

// ─────────────────────────── public key / signature parsing ───────────────────────────

/** Parse a minisign/Tauri public key (base64 of the key text, or the text itself). */
export function parsePublicKey(input) {
  const text = decodeBoxText(input, "公钥");
  const lines = boxLines(text);
  if (lines.length < 2) throw new Error("公钥缺少 key 行");
  const raw = decodeBase64(lines[1], "公钥 key 行");
  if (raw.length !== PUBLIC_KEY_BYTES) throw new Error(`公钥长度错误：${raw.length}（应为 ${PUBLIC_KEY_BYTES}）`);
  const alg = raw.subarray(0, 2).toString("latin1");
  if (alg !== ALG_ED && alg !== ALG_ED_PREHASHED) throw new Error(`不支持的公钥算法：${JSON.stringify(alg)}`);
  return {
    alg,
    keynum: Buffer.from(raw.subarray(2, 10)),
    key: Buffer.from(raw.subarray(10, PUBLIC_KEY_BYTES)),
    keyObject: ed25519PublicKey(raw.subarray(10, PUBLIC_KEY_BYTES)),
  };
}

/** Parse a signature (base64 of the signature text = Tauri updater format, or the text itself). */
export function parseSignature(input) {
  const text = decodeBoxText(input, "签名");
  const lines = boxLines(text);
  if (lines.length < 2) throw new Error("签名缺少数据行");
  const raw = decodeBase64(lines[1], "签名数据行");
  if (raw.length !== SIGNATURE_BYTES) throw new Error(`签名长度错误：${raw.length}（不支持非 Ed25519 签名）`);
  const alg = raw.subarray(0, 2).toString("latin1");
  if (alg !== ALG_ED && alg !== ALG_ED_PREHASHED) throw new Error(`不支持的签名算法：${JSON.stringify(alg)}`);
  let trustedComment = null;
  let globalSig = null;
  if (lines.length >= 3) {
    if (!lines[2].startsWith("trusted comment:")) throw new Error("签名第 3 行必须是 trusted comment");
    trustedComment = lines[2].slice("trusted comment:".length).trim();
    if (lines[3] !== undefined) {
      globalSig = decodeBase64(lines[3], "全局签名");
      if (globalSig.length !== 64) throw new Error(`全局签名长度错误：${globalSig.length}`);
    }
  } else if (lines.length === 3) {
    throw new Error("签名格式不完整");
  }
  return {
    alg,
    keynum: Buffer.from(raw.subarray(2, 10)),
    sig: Buffer.from(raw.subarray(10, SIGNATURE_BYTES)),
    trustedComment,
    globalSig,
  };
}

function ed25519PublicKey(raw32) {
  const der = Buffer.concat([SPKI_ED25519_PREFIX, Buffer.from(raw32)]);
  return crypto.createPublicKey({ key: der, format: "der", type: "spki" });
}

function ed25519PrivateKey(seed32) {
  const der = Buffer.concat([PKCS8_ED25519_PREFIX, Buffer.from(seed32)]);
  return crypto.createPrivateKey({ key: der, format: "der", type: "pkcs8" });
}

function derivePublicKey(seed32) {
  const pub = crypto.createPublicKey(ed25519PrivateKey(seed32));
  const der = pub.export({ format: "der", type: "spki" });
  return Buffer.from(der.subarray(der.length - 32));
}

/**
 * Verify `dataBytes` against a minisign signature.
 * @returns {{ ok: boolean, reason?: string, trustedComment?: string|null }}
 */
export function verifySignature(dataBytes, signatureInput, publicKeyInput) {
  let key;
  let sig;
  try {
    key = parsePublicKey(publicKeyInput);
    sig = parseSignature(signatureInput);
  } catch (e) {
    return { ok: false, reason: (e && e.message) || String(e) };
  }
  if (!sig.keynum.equals(key.keynum)) return { ok: false, reason: "签名 key id 与公钥不匹配" };
  const message = sig.alg === ALG_ED_PREHASHED
    ? crypto.createHash("blake2b512").update(dataBytes).digest()
    : Buffer.from(dataBytes);
  let valid = false;
  try {
    valid = crypto.verify(null, message, key.keyObject, sig.sig);
  } catch (e) {
    return { ok: false, reason: `签名校验抛错：${(e && e.message) || e}` };
  }
  if (!valid) return { ok: false, reason: "签名与内容不匹配（内容被篡改或签名文件不对应）" };
  // The trusted comment is covered by the global signature, so verifying it also pins any
  // version/file fields a signer chose to embed there.
  if (sig.globalSig && sig.trustedComment !== null) {
    const globalMessage = Buffer.concat([sig.sig, Buffer.from(sig.trustedComment, "utf8")]);
    try {
      if (!crypto.verify(null, globalMessage, key.keyObject, sig.globalSig)) {
        return { ok: false, reason: "trusted comment 的全局签名不匹配" };
      }
    } catch (e) {
      return { ok: false, reason: `全局签名校验抛错：${(e && e.message) || e}` };
    }
  }
  return { ok: true, trustedComment: sig.trustedComment };
}

// ─────────────────────────── secret key (signing) ───────────────────────────

/**
 * Read the private key value Tauri uses: the full contents of the key file (base64 of the minisign
 * secret-key text), a path to that file, or the text itself. Mirrors `tauri signer sign`.
 */
export function resolvePrivateKeyInput(value) {
  const text = String(value == null ? "" : value).trim();
  if (text === "") throw new Error("TAURI_SIGNING_PRIVATE_KEY 为空");
  if (!text.includes("untrusted comment:") && !text.includes("\n")) {
    // A short single-line value that names an existing file is the "path" form Tauri's build
    // accepts; anything else is treated as the literal base64 key below.
    try {
      if (fs.existsSync(text) && fs.statSync(text).isFile()) return fs.readFileSync(text, "utf8");
    } catch (e) {
      /* not a path; fall through to literal */
    }
  }
  return text;
}

/** minisign's scrypt parameter derivation (helpers.rs raw_scrypt_params, N_LOG2_MAX = 20). */
export function scryptParamsFromLimits(opslimit, memlimit) {
  const ops = Math.max(32768, Number(opslimit) || 0);
  const mem = Number(memlimit) || 0;
  const r = 8;
  let nLog2 = 1;
  let p;
  if (ops < Math.floor(mem / 32)) {
    p = 1;
    const maxn = Math.floor(ops / (r * 4));
    while (nLog2 < 63) {
      if (2 ** nLog2 > maxn / 2) break;
      nLog2 += 1;
    }
  } else {
    const maxn = Math.floor(mem / (r * 128));
    while (nLog2 < 63) {
      if (2 ** nLog2 > maxn / 2) break;
      nLog2 += 1;
    }
    const maxrp = Math.min(0x3fffffff, Math.floor(ops / 4 / 2 ** nLog2));
    p = Math.floor(maxrp / r);
  }
  if (nLog2 > 20) throw new Error("私钥 scrypt 参数过大");
  const N = 2 ** nLog2;
  return {
    N,
    r,
    p: Math.max(1, p),
    // OpenSSL's default cap is 32 MiB; N=32768,r=8 needs exactly that plus overhead.
    maxmem: Math.max(64 * 1024 * 1024, 256 * N * r),
  };
}

/**
 * Decrypt and validate a minisign secret key.
 * @returns {{ sigAlg: string, keynum: Buffer, seed: Buffer, publicKey: Buffer }}
 */
export function loadSecretKey(privateKeyValue, password = "") {
  const text = decodeBoxText(resolvePrivateKeyInput(privateKeyValue), "私钥");
  const lines = boxLines(text);
  if (lines.length < 2) throw new Error("私钥缺少 key 行");
  let raw = decodeBase64(lines[1], "私钥 key 行");
  if (raw.length !== SECRET_KEY_BYTES) throw new Error(`私钥长度错误：${raw.length}（应为 ${SECRET_KEY_BYTES}）`);

  const sigAlg = raw.subarray(0, 2).toString("latin1");
  const kdfAlg = raw.subarray(2, 4).toString("latin1");
  const chkAlg = raw.subarray(4, 6).toString("latin1");
  if (sigAlg !== ALG_ED && sigAlg !== ALG_ED_PREHASHED) throw new Error(`不支持的私钥算法：${JSON.stringify(sigAlg)}`);
  if (chkAlg !== CHK_ALG) throw new Error(`不支持的私钥校验算法：${JSON.stringify(chkAlg)}`);
  if (kdfAlg !== KDF_SCRYPT && kdfAlg !== KDF_NONE) throw new Error(`不支持的私钥加密算法：${JSON.stringify(kdfAlg)}`);

  raw = Buffer.from(raw); // decrypted in place below; never mutate the caller's buffer
  if (kdfAlg === KDF_SCRYPT) {
    const salt = raw.subarray(6, 38);
    const opslimit = raw.readBigUInt64LE(38);
    const memlimit = raw.readBigUInt64LE(46);
    const params = scryptParamsFromLimits(opslimit, memlimit);
    let stream;
    try {
      stream = crypto.scryptSync(Buffer.from(String(password), "utf8"), salt, 104, params);
    } catch (e) {
      throw new Error(`私钥解密失败（scrypt）：${(e && e.message) || e}`);
    }
    // stream covers keynum(8) | sk(64) | chk(32), exactly the bytes at offset 54..158.
    for (let i = 0; i < 104; i++) raw[54 + i] ^= stream[i];
  }

  const keynum = Buffer.from(raw.subarray(54, 62));
  const seed = Buffer.from(raw.subarray(62, 94));
  const pub = Buffer.from(raw.subarray(94, 126));
  const derived = derivePublicKey(seed);
  if (!derived.equals(pub)) throw new Error("私钥解密失败（密码错误或密钥损坏）");
  return { sigAlg, keynum, seed, publicKey: pub };
}

/**
 * Sign bytes the way `tauri signer sign` does: prehashed Ed25519 ("ED"), trusted comment covering
 * timestamp/file, global signature over sig + trusted comment, base64-wrapped signature text.
 * @returns {{ signature: string, text: string, trustedComment: string }}
 */
export function signData(dataBytes, secretKey, options = {}) {
  const untrustedComment = options.untrustedComment || "signature from tauri secret key";
  const trustedComment = options.trustedComment
    || `timestamp:${Math.floor((options.now || Date.now()) / 1000)}${options.fileName ? `\tfile:${options.fileName}` : ""}`;
  if (/[\r\n\t]/.test(untrustedComment)) throw new Error("untrusted comment 不能含换行或制表符");
  if (/[\r\n]/.test(trustedComment)) throw new Error("trusted comment 不能含换行");
  const privateKey = ed25519PrivateKey(secretKey.seed);
  const prehash = crypto.createHash("blake2b512").update(dataBytes).digest();
  const sig = crypto.sign(null, prehash, privateKey);
  const packet = Buffer.concat([Buffer.from(ALG_ED_PREHASHED, "latin1"), secretKey.keynum, sig]);
  const global = crypto.sign(null, Buffer.concat([sig, Buffer.from(trustedComment, "utf8")]), privateKey);
  const text = [
    `untrusted comment: ${untrustedComment}`,
    packet.toString("base64"),
    `trusted comment: ${trustedComment}`,
    global.toString("base64"),
    "",
  ].join("\n");
  return { signature: Buffer.from(text, "utf8").toString("base64"), text, trustedComment };
}

// ─────────────────────────── fixtures (tests only) ───────────────────────────

/**
 * Build a minisign key pair from a fixed 32-byte seed. Tests use this to exercise sign/verify
 * end-to-end without any real secret. Production never calls it.
 * @returns {{ publicKey: string, privateKey: string, keynum: Buffer }}
 */
export function createKeyPairFromSeed(seed32, options = {}) {
  const seed = Buffer.from(seed32);
  if (seed.length !== 32) throw new Error("seed 必须是 32 字节");
  const keynum = Buffer.from(options.keynum || Buffer.from("0011223344556677", "hex"));
  if (keynum.length !== 8) throw new Error("keynum 必须是 8 字节");
  const pub = derivePublicKey(seed);
  const sigAlg = options.sigAlg === ALG_ED_PREHASHED ? ALG_ED_PREHASHED : ALG_ED;
  const kdfAlg = options.encrypted === false ? KDF_NONE : KDF_SCRYPT;
  const salt = Buffer.from(options.salt || Buffer.alloc(32, 7));
  const opslimit = BigInt(options.opslimit === undefined ? 1048576 : options.opslimit);
  const memlimit = BigInt(options.memlimit === undefined ? 33554432 : options.memlimit);

  let body = Buffer.concat([
    Buffer.from(sigAlg, "latin1"),
    Buffer.from(kdfAlg, "latin1"),
    Buffer.from(CHK_ALG, "latin1"),
    salt,
    bigUInt64LE(opslimit),
    bigUInt64LE(memlimit),
    keynum,
    seed,
    pub,
    Buffer.alloc(32), // checksum is not validated; see the module header
  ]);
  if (kdfAlg === KDF_SCRYPT) {
    const params = scryptParamsFromLimits(opslimit, memlimit);
    const stream = crypto.scryptSync(Buffer.from(String(options.password || ""), "utf8"), salt, 104, params);
    for (let i = 0; i < 104; i++) body[54 + i] ^= stream[i];
  }
  const keyIdHex = Buffer.from(keynum).reverse().toString("hex").toUpperCase();
  const privateText = `untrusted comment: minisign encrypted secret key\n${body.toString("base64")}\n`;
  const publicPacket = Buffer.concat([Buffer.from(sigAlg, "latin1"), keynum, pub]);
  const publicText = `untrusted comment: minisign public key: ${keyIdHex}\n${publicPacket.toString("base64")}\n`;
  return {
    publicKey: Buffer.from(publicText, "utf8").toString("base64"),
    privateKey: Buffer.from(privateText, "utf8").toString("base64"),
    keynum,
  };
}

function bigUInt64LE(value) {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64LE(BigInt(value));
  return buf;
}
