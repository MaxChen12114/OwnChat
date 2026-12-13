// Browser wiring for core/trust-gate.ts: the same admission judgement the build runs, available to
// the page so a plugin package fetched at runtime is judged by the shipped gate rather than by a
// second, weaker copy.
//
// Why publish the function and not a verdict: the gate's answer depends on the manifest, the
// capability universe and the builtin whitelist, all of which are only known once the page has them.
// A precomputed verdict would be a snapshot of one build's inputs.
//
// Ed25519: the gate takes crypto as an injected port (TrustContext.crypto), so this file owns the
// page-side implementation. It is published alongside the gate rather than installed as a global:
// `window` global was tried and immediately failed check-contracts, which is correct — a
// crypto parameter of one function is not a page capability, and the frozen `window.__*` surface is
// the capability contract. Callers that judge a signed manifest pass `crypto: trustGate.crypto`.
//
// Today no signed bundle reaches the browser (every published package is trust:"core"), so the
// adapter is only exercised by tests. Leaving it out would make a future signed package fail with a
// "no verifier" verdict that looks like a bug in the package instead of a missing host feature.
(function (g) {
  "use strict";
  if (g.trustGate) return;

  // Canonical base64 -> bytes, or null. atob is lenient, so the re-encode comparison is the test:
  // decode succeeds and re-encodes to the exact input string, or this is not canonical base64.
  function decodeBase64(raw) {
    var bin;
    try { bin = g.atob(raw); } catch (e) { return null; }
    var out = new Uint8Array(bin.length);
    for (var i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
    var re = "";
    for (var j = 0; j < out.length; j++) re += String.fromCharCode(out[j]);
    if (g.btoa(re) !== raw) return null;
    return out;
  }

  // SPKI PEM -> { alg, bytes }. WebCrypto imports keys as raw bytes, so the handle carries the DER
  // body and `alg` is what the gate reads. PEM armour is stripped, not decoded as base64 text.
  function parsePublicKey(spkiPem) {
    if (typeof spkiPem !== "string") return null;
    var body = spkiPem.replace(/-----BEGIN PUBLIC KEY-----/g, "")
      .replace(/-----END PUBLIC KEY-----/g, "")
      .replace(/[\r\n\t ]/g, "");
    if (body === "") return null;
    var bytes = decodeBase64(body);
    if (bytes === null) return null;
    return { alg: "ed25519", bytes: bytes };
  }

  // Synchronous signature check. WebCrypto's verify() is promise-only and the gate's verdict is a
  // pure synchronous function (making it async would change every caller, build tools included).
  // No shipping browser exposes a synchronous Ed25519 verify as of 2026-12, so this answers false —
  // the same fail-closed answer the gate gives with no port at all, never "allow". The upgrade path
  // is recorded rather than silently skipped: an async evaluateBundle is the prerequisite.
  function verify(payload, signature, handle) {
    return false;
  }

  g.trustGate = {
    v: 1,
    evaluateBundle: evaluateBundle,
    BUNDLE_MANIFEST_REQUIRED_FIELDS: BUNDLE_MANIFEST_REQUIRED_FIELDS,
    crypto: Object.freeze({ decodeBase64: decodeBase64, parsePublicKey: parsePublicKey, verify: verify }),
  };
})(window);

import type * as TrustGate from "../../../core/trust-gate.ts";
declare const evaluateBundle: typeof TrustGate.evaluateBundle;
declare const BUNDLE_MANIFEST_REQUIRED_FIELDS: typeof TrustGate.BUNDLE_MANIFEST_REQUIRED_FIELDS;
export type {};
