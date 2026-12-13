// tooling/trust/node-crypto-port.mjs — the node:crypto adapter for core/trust-gate.ts's Ed25519 port.
//
// Why this file exists at all: the gate used to `import * as nodeCrypto from "node:crypto"` itself.
// That import survived the emit into public/shared/core/trust-gate.js as a bare browser ESM import
// — a SyntaxError, which meant the page had no trust gate at all and `g.trustGate` was undefined.
// The gate now takes the crypto primitives as an injected port (TrustContext.crypto), and this
// module is the Node implementation of that port.
//
// Why it exports an object instead of installing a global: it did install one for a few minutes,
// and check-contracts instantly reported it as a new name in the frozen `window.__*`
// surface. That surface is the page's capability contract; a crypto parameter of one function is
// not a page capability. So callers pass `crypto: nodeCryptoPort` in their TrustContext — one extra
// field at three call sites, and the contract surface stays exactly as it was.
//
// The port is all the gate knows: decode base64, parse a SPKI PEM into an opaque handle, verify.
// Nothing here decides admission; `false` is a denial and `null` is bad material.

import * as nodeCrypto from "node:crypto";

const ALG = "ed25519";

/** Canonical base64 → bytes, or null. `Buffer.from(s, "base64")` is lenient (it ignores junk and
 *  truncates), so the re-encode comparison is what makes this "canonical or nothing". */
function decodeBase64(raw) {
  const bytes = Buffer.from(raw, "base64");
  if (bytes.toString("base64") !== raw) return null;
  return new Uint8Array(bytes);
}

/** SPKI PEM → { alg, key }. The handle carries the real KeyObject under a private-ish field so the
 *  gate can stay ignorant of it: `alg` is what the gate reads, `key` is what verify() needs. */
function parsePublicKey(spkiPem) {
  try {
    const key = nodeCrypto.createPublicKey({ key: spkiPem, format: "pem", type: "spki" });
    if (key.asymmetricKeyType !== ALG) return null;
    return { alg: key.asymmetricKeyType, key: key };
  } catch (e) {
    return null;
  }
}

/** Ed25519 signature check. `null` as the algorithm is mandatory: the digest is part of the
 *  Ed25519 scheme, and naming a hash makes node's verify() throw. */
function verify(payload, signature, handle) {
  if (!handle || !handle.key) return false;
  try {
    return nodeCrypto.verify(null, Buffer.from(payload, "utf8"), handle.key, Buffer.from(signature));
  } catch (e) {
    return false;
  }
}

/** The port object. Frozen so a busy caller cannot swap a method out from under an in-flight
 *  verdict. */
export const nodeCryptoPort = Object.freeze({
  decodeBase64: decodeBase64,
  parsePublicKey: parsePublicKey,
  verify: verify,
});

export default nodeCryptoPort;
