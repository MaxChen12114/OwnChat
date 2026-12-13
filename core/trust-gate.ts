// core/trust-gate.ts — admission gate for externally sourced bundles: pure verdict functions,
// no loader, no file IO, no window access, zero runtime imports. Ed25519 verification arrives as
// an injected port (TrustContext.crypto); this module never imports node:crypto itself.
//
// Why a single gate: once bundles can come from outside the repo, "may this load and what may it
// touch" must be decided in exactly one place. Scattered checks fail silently — a wrong verdict
// never turns red, it just quietly grants one permission too many.
//
// Scope boundary:
//   · Types, one error-code table, one pure verdict function. No loader, no file IO. Every
//     environment fact (capability universe, slot specs, builtin whitelist, trusted public keys,
//     the artifact digest, the crypto primitives) is injected by the caller via TrustContext; an
//     empty universe means reject-everything — fail-closed by design, not a bug.
//   · Signed tier: a real Ed25519 verification, not a decorative one. The signature covers the
//     canonical payload defined by canonicalBundlePayload() below; the trusted public keys and the
//     digest of the artifact actually on disk are injected (see tooling/trust/keys.json and
//     tooling/l0/bundle.mjs). Unknown keyId / bad key material / missing fields / a mutated payload
//     / an artifact whose digest does not match the manifest all deny. The `unsigned` tier stays
//     rejected and `core` still requires the builtin whitelist.
//   · Why `crypto` is a port and not an import (2026-12-05): this module is also emitted into
//     public/shared/core/trust-gate.js so the page judges runtime plugin packages with these very
//     rules. `import * as nodeCrypto from "node:crypto"` survives the emit as a bare browser ESM
//     import — a SyntaxError that kills the whole artifact, which check-syntax caught. The port
//     keeps one gate for both worlds: the build passes a node:crypto adapter, the page passes a
//     WebCrypto adapter or nothing at all (no port = a signed bundle cannot be verified, so it is
//     denied with TRUST_UNVERIFIED — fail-closed, never "skip the check").
//   · No loose escapes by the usual rules (no any / no assertions / no suppression comments).
//
// Deliberately NOT shared with the other two security filters (workflow-schema, zip-read,
// skills-import): a skill package must NOT contain code (it rejects .js entries), while a bundle
// IS code (it must ship entry.js/mjs). The admission directions are opposite, which is exactly
// why one shared gate would be wrong.
//
// The manifest carries a 7th required field `format` beyond the original six: classic scripts
// loaded as modules (or the reverse) die with a SyntaxError + white screen, a symptom that does
// not point at format at all. Failing at admission is cheaper than failing at runtime.
//
// Exit criteria: 30 days without change; and every bundle load in L3 must pass through the single
// `allow === true` verdict here.
//
// @module core/trust-gate

import type { CapabilityStatus } from "./capability";
import type { SlotId, SlotSpec } from "./slot-registry";

// Manifest shape (v0; the fields are the contract).

/** Trust source declaration. Note: this is a *claim*, not evidence — the gate never takes it at
 *  face value (see gate 4). */
export type BundleTrustLevel = "core" | "signed" | "unsigned";

/** Load mode. classic = plain script, module = type="module"; the two are incompatible. */
export type BundleEntryFormat = "module" | "classic";

/**
 * Manifest v0. `capabilities` / `slots` are *requests*, not grants — the grant result lives only
 * in `TrustVerdict.grants`, and any failed gate rejects the whole bundle. No partial grants: a
 * half-capability set makes tools silently missing, which shows up as "this feature sometimes
 * works" and is far harder to debug than a clean rejection.
 */
export interface BundleManifest {
  /** Bundle identity; also the key the builtin whitelist matches (the core tier only knows it). */
  readonly id: string;
  /** Semantic three-part version, e.g. `0.1.0`. */
  readonly version: string;
  /** Entry script path relative to the bundle root, e.g. `shell/mobile-entry.js`; no absolute
   *  paths / `..` / drive letters / NUL. */
  readonly entry: string;
  readonly format: BundleEntryFormat;
  readonly capabilities: readonly string[];
  readonly slots: readonly string[];
  readonly trust: BundleTrustLevel;
  /** Signing key identifier, required only for `trust:"signed"`. Matched against the injected
   *  trusted-key list; an unknown id denies (never "try every key"). */
  readonly keyId?: string;
  /** sha256 (full 64 lowercase hex) over the LF-normalised UTF-8 bytes of the shipped entry
   *  artifact, required only for `trust:"signed"`. The build tool recomputes it from the actual
   *  output and hands it to the gate as `ctx.artifactSha256`; a manifest that names any other
   *  bytes is rejected before anything is written. */
  readonly artifactSha256?: string;
  /** Base64 Ed25519 signature over canonicalBundlePayload(), required only for `trust:"signed"`.
   *  64-byte signature, canonical base64 (88 chars, `==` padding). */
  readonly signature?: string;
}

/** Required fields, in report order (stable order so tests can pin each one). */
export const BUNDLE_MANIFEST_REQUIRED_FIELDS: readonly string[] = [
  "id",
  "version",
  "entry",
  "format",
  "capabilities",
  "slots",
  "trust",
];

/** The signed extension fields, in report order. Required when `trust:"signed"`, forbidden on
 *  every other tier: signature material next to a core claim would be decoration, and letting it
 *  pass unnoticed invites "signed" bundles that never went through the verifier. */
export const BUNDLE_SIGNATURE_FIELDS: readonly string[] = ["keyId", "artifactSha256", "signature"];

/** Domain separator + schema tag of the signed payload. Bumping this invalidates every existing
 *  signature, which is exactly what a format change should do. */
export const BUNDLE_SIGNATURE_SCHEMA = "ownchat-bundle-manifest-v1";

/** The only accepted signature algorithm. `node:crypto` verifies Ed25519 with `verify(null, ...)`
 *  (the algorithm is implied by the key type; passing a digest name would break Ed25519). */
export const BUNDLE_SIGNATURE_ALGORITHM = "ed25519";

/** A public key the caller trusts. `spkiPem` is an SPKI PEM block (`-----BEGIN PUBLIC KEY-----`);
 *  private keys never live in this repo or in this interface. */
export interface BundlePublicKey {
  readonly keyId: string;
  /** Must be `ed25519`; anything else is rejected instead of being tried and failing obscurely. */
  readonly alg: string;
  readonly spkiPem: string;
}

/** Fields covered by the signature. `signature` itself, `trust` and any future presentation
 *  metadata are deliberately outside: the tier is routing (only "signed" reaches this verifier,
 *  every other tier is rejected elsewhere), and a signature cannot sign itself. */
export interface BundleSignedPayloadInput {
  readonly id: string;
  readonly version: string;
  readonly entry: string;
  readonly format: BundleEntryFormat;
  readonly capabilities: readonly string[];
  readonly slots: readonly string[];
  readonly keyId: string;
  readonly artifactSha256: string;
}

/**
 * Canonical bytes under the signature — the one definition the signer and the verifier share.
 *
 * `JSON.stringify` over a literal with this exact key order (property insertion order is
 * deterministic for string keys, and the arrays keep the declared capability/slot order, which is
 * also the grant order). No whitespace, no sorting, no locale: the same values always produce the
 * same UTF-8 bytes.
 *
 *     {"schema":"ownchat-bundle-manifest-v1","id":…,"version":…,"entry":…,"format":…,
 *      "capabilities":[…],"slots":[…],"keyId":…,"artifactSha256":…}
 *
 * Deliberately NOT "the manifest minus signature": a caller could then add a key that JSON
 * serialises differently elsewhere (or reorder fields through a generic serialiser) and still
 * verify, which makes the signed bytes depend on the serialiser instead of this list. The fields
 * are listed here so adding one is a visible, testable change.
 *
 * Ed25519 hashes the message internally; `verify(null, payloadBytes, key, signature)` must receive
 * these bytes unchanged — no pre-hash, no hex round-trip.
 */
export function canonicalBundlePayload(input: BundleSignedPayloadInput): string {
  return JSON.stringify({
    schema: BUNDLE_SIGNATURE_SCHEMA,
    id: input.id,
    version: input.version,
    entry: input.entry,
    format: input.format,
    capabilities: input.capabilities,
    slots: input.slots,
    keyId: input.keyId,
    artifactSha256: input.artifactSha256,
  });
}

export const BUNDLE_TRUST_LEVELS: readonly BundleTrustLevel[] = ["core", "signed", "unsigned"];
export const BUNDLE_ENTRY_FORMATS: readonly BundleEntryFormat[] = ["module", "classic"];

/**
 * Admission error codes. The string values are the contract: UI and logs use them verbatim, so
 * changing one is a contract change. Prefix classes: BAD_* shape / UNKNOWN_* out of universe /
 * MISSING_* undeclared / TRUST_* source tier.
 */
export type BundleIssueCode =
  | "BAD_ROOT"
  | "UNKNOWN_FIELD"
  | "MISSING_FIELD"
  | "MISSING_CAPABILITY_UNIVERSE"
  | "BAD_ID"
  | "BAD_VERSION"
  | "BAD_ENTRY"
  | "BAD_FORMAT"
  | "BAD_CAPABILITIES"
  | "BAD_CAPABILITY_SOURCE"
  | "BAD_SLOTS"
  | "UNKNOWN_CAPABILITY"
  | "UNKNOWN_SLOT"
  | "DUPLICATE_CAPABILITY"
  | "DUPLICATE_CAPABILITY_SOURCE"
  | "DUPLICATE_SLOT"
  | "BAD_TRUST"
  | "BAD_SIGNATURE_FIELD"
  | "TRUST_UNVERIFIED"
  | "TRUST_UNSIGNED"
  | "TRUST_NOT_BUILTIN"
  | "TRUST_UNKNOWN_KEY"
  | "TRUST_BAD_KEY"
  | "TRUST_BAD_SIGNATURE"
  | "TRUST_ARTIFACT_MISMATCH"
  | "CAPABILITY_NOT_READY"
  | "SLOT_OWNED_BY_INDEX";

/** One verdict opinion. Shape follows the workflow-schema error item so UI and logs need no
 *  second translation layer. */
export interface BundleIssue {
  readonly code: BundleIssueCode;
  /** Field path of the problem, e.g. `capabilities[2]`. */
  readonly field: string;
  readonly message: string;
}

/** The grant sheet. Empty = nothing granted (the only legal value when rejecting). */
export interface BundleGrants {
  readonly capabilities: readonly string[];
  readonly slots: readonly SlotId[];
}

export interface TrustVerdict {
  readonly allow: boolean;
  readonly grants: BundleGrants;
  readonly errors: readonly BundleIssue[];
  readonly warnings: readonly BundleIssue[];
}

/**
 * The external world the verdict needs, fully injected — the gate invents no lists of its own.
 * `capabilities` is the L1c status list (not a snapshot: the gate must distinguish "no such
 * capability" from "present but not ready").
 * `capabilityIds` is the *authorization universe* (in practice L1c's `CAPABILITY_IDS`) — the
 * ruler used to check that every injected status id actually exists; a missing declaration
 * rejects the bundle (gate 0).
 * `slots` is L1b's SLOT_SPECS (owner/area needed, not just ids).
 * `builtinIds` is the bundle-id whitelist shipped with the app; absent/empty = everything
 * non-builtin is rejected.
 * `publicKeys` are the trusted Ed25519 public keys (tooling/trust/keys.json loaded by the build
 * tool). Absent/empty = every signed bundle is rejected (fail-closed), never "skip verification".
 * `artifactSha256` is the digest of the artifact actually produced/read by the caller. Required
 * for a signed verdict: the signature binds the manifest to bytes, so without the caller's digest
 * there is nothing to compare against and the gate denies.
 */
export interface TrustContext {
  readonly capabilities: readonly CapabilityStatus[];
  readonly capabilityIds: readonly string[];
  readonly slots: readonly SlotSpec[];
  readonly builtinIds?: readonly string[];
  readonly publicKeys?: readonly BundlePublicKey[];
  readonly artifactSha256?: string;
  /** Ed25519 primitives. Absent = no verifier in this environment, so a signed bundle denies
   *  (TRUST_UNVERIFIED) instead of skipping the check. See resolveVerifier(). */
  readonly crypto?: BundleCryptoPort;
}

// ── The crypto port ──────────────────────────────────────────────────────────────────────────
//
// Three small functions, and deliberately no buffer/KeyObject type anywhere: the gate used to call
// node:crypto and Buffer directly, which made the module unpublishable to the browser (a bare
// `node:crypto` import inside the emitted IIFE is a SyntaxError: the whole artifact — including
// the capability universe checks a plugin needs — disappears). With a port, the same verdict code
// runs in the build and in the page.
//
// The port's contract is "verify or throw a verdict-detectable failure", never "return true when
// unsure": `parsePublicKey` returns null on bad material, `verify` returns false on any failure,
// and a throw is caught and turned into `false` by the gate.

/** Bytes of a base64 string, canonical-or-rejected. Implementations must reject non-canonical
 *  encodings (see isCanonicalBase64); the caller has already shape-checked, this is belt+braces. */
export interface BundleCryptoPort {
  /** Decode base64 to bytes; null when the string is not canonical base64. */
  decodeBase64(raw: string): Uint8Array | null;
  /** Parse a SPKI PEM into an opaque key handle; null when it is not an Ed25519 SPKI. */
  parsePublicKey(spkiPem: string): Ed25519KeyHandle | null;
  /** Verify an Ed25519 signature over `payload` (UTF-8) with `key`. False on any failure.
   *  `null` as the algorithm is mandatory for Ed25519 — the digest is part of the scheme. */
  verify(payload: string, signature: Uint8Array, key: Ed25519KeyHandle): boolean;
}

/** Opaque key handle. The gate never looks inside; only the port that produced it can use it. */
export interface Ed25519KeyHandle {
  readonly alg: string;
}

/**
 * Which verifier this verdict uses: exactly one place, the injected port. Nothing is read from a
 * global.
 *
 * The alternatives were considered and rejected. A global fallback worked, but it added a seventh
 * name to the frozen `window.__*` contract surface (check-contracts caught it immediately) for
 * something that is not a page capability at all — it is a parameter of one function. An explicit
 * ctx field keeps the contract surface unchanged and makes every caller state which crypto it has,
 * which is also the honest reading of fail-closed.
 *
 * Absent = null, and the signed branch denies with TRUST_UNVERIFIED. Never "skip the check".
 */
function resolveVerifier(ctx: TrustContext): BundleCryptoPort | null {
  const injected = ctx.crypto;
  if (injected === undefined || injected === null) return null;
  return injected;
}

const NO_GRANTS: BundleGrants = { capabilities: [], slots: [] };

// Shape checks — same lineage as zip-read / skills-import, but with the opposite direction: a
// bundle MUST have an executable entry.

/** 1~40 chars, lowercase start, segmented by dot/underscore/hyphen (`shell`, `agent.tools`,
 *  `img-gen` all valid). */
const BUNDLE_ID_RE = /^[a-z][a-z0-9._-]{0,39}$/;
const BUNDLE_VERSION_RE = /^\d+\.\d+\.\d+$/;
/** Entry must be .js / .mjs — the exact opposite of skills-import's executable-extension ban. */
const BUNDLE_ENTRY_RE = /^[A-Za-z0-9_][A-Za-z0-9_./-]*\.(?:js|mjs)$/;

/**
 * Entry path safety, aligned rule-by-rule with zip-read.safeName / skills-import.safePath:
 * relative, no backslash, no `..` segment, no empty segment, no drive letter, no NUL.
 * One extra rule: a `//` segment (`a//b.js` parses as host-absolute in some resolvers).
 */
function isSafeEntryPath(raw: string): boolean {
  const p = raw;
  if (!p) return false;
  if (p.indexOf("\0") >= 0) return false;
  if (p.charAt(0) === "/") return false;
  if (/^[A-Za-z]:/.test(p)) return false;
  if (p.indexOf("\\") >= 0) return false;
  const parts = p.split("/");
  for (let i = 0; i < parts.length; i++) {
    const seg = parts[i];
    if (seg === "" || seg === "." || seg === "..") return false;
  }
  return true;
}

function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function isStringArray(v: unknown): v is readonly string[] {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (typeof v[i] !== "string") return false;
  return true;
}

function issue(code: BundleIssueCode, field: string, message: string): BundleIssue {
  return { code: code, field: field, message: message };
}

// ── Signature field shapes ───────────────────────────────────────────────────────────────────
// keyId: 1~64 chars, starts alphanumeric (a leading `-` would read as a CLI flag in scripts).
const BUNDLE_KEY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/;
/** Full sha256 digest, lowercase hex. Truncated hashes are display-only and never signed. */
const SHA256_HEX_RE = /^[0-9a-f]{64}$/;
const CANONICAL_BASE64_RE = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Canonical Ed25519 signature test: base64 must be the canonical re-encoding of exactly 64 bytes.
 * A lenient decoder (Node's Buffer.from and the browser's atob are both lenient — they ignore junk
 * and short input) would accept "AAAA" as "a signature" and report a confusing mismatch. So the
 * shape is proved without trusting any decoder: 88 chars, canonical alphabet, and the arithmetic
 * fact that 64 bytes encode as exactly 22 four-char quanta whose last one carries one byte + "==".
 * When a port is present its decoder confirms the byte count; without one, the arithmetic stands.
 */
function isEd25519Signature(raw: string, port: BundleCryptoPort | null): boolean {
  if (raw.length !== 88) return false;
  if (!CANONICAL_BASE64_RE.test(raw)) return false;
  if (raw.charAt(86) !== "=" || raw.charAt(87) !== "=") return false;
  if (port === null) return true;
  const bytes = port.decodeBase64(raw);
  return bytes !== null && bytes.length === 64;
}

/** SPKI parser. Any parse failure or non-Ed25519 key returns null; the caller turns that into a
 *  denial, never an exception out of the verdict (a thrown verdict is a partially judged bundle). */
function parseEd25519PublicKey(spkiPem: string, port: BundleCryptoPort): Ed25519KeyHandle | null {
  try {
    const key = port.parsePublicKey(spkiPem);
    if (key === null || key.alg !== BUNDLE_SIGNATURE_ALGORITHM) return null;
    return key;
  } catch (e) {
    return null;
  }
}

/**
 * Gate 4's signed branch: bind the declaration to the artifact and check the Ed25519 signature.
 *
 * Fail-closed at every step, and each failure has its own code so a log points at the actual
 * cause instead of a generic "unverified":
 *   · shape of the three signed fields (already checked in gate 2, re-checked because ctx and the
 *     manifest arrive from runtime);
 *   · the caller must supply the artifact digest, and it must equal the manifest's — a valid
 *     signature over a manifest naming bytes we did not build is still the wrong bundle;
 *   · exactly one trusted key must match keyId (zero = unknown, two = ambiguous order, both deny);
 *   · the key material must parse as Ed25519 SPKI;
 *   · the signature must verify over canonicalBundlePayload().
 * Ed25519 verification is `verify(null, bytes, key, signature)`: the `null` is mandatory (the
 * digest is part of the Ed25519 scheme; naming a hash algorithm makes `verify` throw).
 *
 * The verifier is the injected port. No port means the environment cannot verify — which is a
 * denial (TRUST_UNVERIFIED), not a skip: "I cannot check this" and "this checked out" must never
 * produce the same verdict.
 */
function checkSignedBundle(input: BundleSignedPayloadInput & { readonly signature: unknown }, ctx: TrustContext): BundleIssue[] {
  // The port is resolved first but not enforced first: every failure below is a specific denial
  // that stays true whether or not this environment can do crypto (unknown keyId is unknown
  // either way). The port only becomes load-bearing at the actual verify step, which keeps the
  // reported code pointing at the real cause instead of collapsing into a generic "unverified".
  const port = resolveVerifier(ctx);
  if (typeof input.signature !== "string" || !isEd25519Signature(input.signature, port)) {
    return [issue("BAD_SIGNATURE_FIELD", "signature", "signature 必须是 64 字节的规范 base64")];
  }
  const declaredArtifact = input.artifactSha256;
  if (!SHA256_HEX_RE.test(declaredArtifact)) {
    return [issue("BAD_SIGNATURE_FIELD", "artifactSha256", "artifactSha256 必须是 64 位小写十六进制 sha256")];
  }
  const actualArtifact = ctx.artifactSha256;
  if (typeof actualArtifact !== "string" || !SHA256_HEX_RE.test(actualArtifact)) {
    return [issue("TRUST_ARTIFACT_MISMATCH", "artifactSha256",
      "调用方未提供产物摘要，签名无法绑定到实际产物（fail-closed，不跳过校验）")];
  }
  if (actualArtifact !== declaredArtifact) {
    return [issue("TRUST_ARTIFACT_MISMATCH", "artifactSha256",
      "manifest 声明的产物摘要与实际产物不一致：manifest 未被篡改则是产物换了，两者都必须重签")];
  }
  const keys = ctx.publicKeys === undefined ? [] : ctx.publicKeys;
  let matched: BundlePublicKey | null = null;
  for (let i = 0; i < keys.length; i++) {
    const candidate = keys[i];
    if (!candidate || candidate.keyId !== input.keyId) continue;
    if (matched !== null) {
      return [issue("TRUST_BAD_KEY", "ctx.publicKeys",
        "同一 keyId 注入了多把公钥：" + input.keyId + "（哪把生效取决于数组顺序，不可审计）")];
    }
    matched = candidate;
  }
  if (matched === null) {
    return [issue("TRUST_UNKNOWN_KEY", "keyId",
      "未知签名 keyId：" + input.keyId + "（公钥源见 tooling/trust/keys.json）")];
  }
  if (matched.alg !== BUNDLE_SIGNATURE_ALGORITHM) {
    return [issue("TRUST_BAD_KEY", "ctx.publicKeys",
      "公钥算法必须是 " + BUNDLE_SIGNATURE_ALGORITHM + "，收到：" + String(matched.alg))];
  }
  // Now the port is load-bearing: everything is structurally sound, the only open question is the
  // signature itself, and an environment without a verifier cannot answer it. Deny, never skip.
  if (port === null) {
    return [issue("TRUST_UNVERIFIED", "crypto",
      "当前环境没有 Ed25519 验证端口（Node 侧需 import tooling/trust/node-crypto-port.mjs，页面侧由 trust-gate 接线安装），signed 包无法校验")];
  }
  const keyObject = parseEd25519PublicKey(matched.spkiPem, port);
  if (keyObject === null) {
    return [issue("TRUST_BAD_KEY", "ctx.publicKeys",
      "公钥无法解析为 Ed25519 SPKI（或声明成别的密钥类型）：" + input.keyId)];
  }
  const payload = canonicalBundlePayload(input);
  let verified = false;
  try {
    const sigBytes = port.decodeBase64(input.signature);
    if (sigBytes !== null) verified = port.verify(payload, sigBytes, keyObject);
  } catch (e) {
    verified = false;
  }
  if (!verified) {
    return [issue("TRUST_BAD_SIGNATURE", "signature",
      "Ed25519 签名校验失败：payload 被改动、签名不属于该公钥，或配对的两半不一致")];
  }
  return [];
}

// Gate 0: the authorization universe. The ruler is checked before the thing being measured.
//
// Why the gate validates the *injected* capability statuses, not just the bundle's request: gate
// 3 decides "known / unknown capability" using ctx.capabilities as the universe. If that
// injection itself is polluted:
//   · an id the app never had → treated as known and granted; the bundle gets a capability the
//     host can never satisfy;
//   · the same id twice → which entry wins depends on array order, making the grant
//     nondeterministic — and nondeterminism in a security decision equals unauditability.
// Neither failure throws; both just quietly over-grant. So the ruler must prove itself first:
// ids inside the caller-declared capabilityIds, no duplicates, state one of the three legal
// values. Any violation rejects the whole bundle (not just that one entry): when the ruler is
// untrustworthy, "which capabilities are legal" fails as a whole, and dropping one entry would
// leave the illusion of a half-valid grant.

function checkCapabilityUniverse(ctx: TrustContext): BundleIssue[] {
  const out: BundleIssue[] = [];
  const universe = ctx.capabilityIds;
  if (universe === undefined) {
    // Required by types, but ctx comes from runtime (the L3 loader may be plain JS) — absence
    // must reject, never degrade into "skip the check", or this gate becomes bypassable decor.
    out.push(issue("MISSING_CAPABILITY_UNIVERSE", "ctx.capabilityIds",
      "未声明授权宇宙，无法核对注入的能力位，整包拒（应传 L1c 的 CAPABILITY_IDS）"));
    return out;
  }
  const seen: string[] = [];
  for (let i = 0; i < ctx.capabilities.length; i++) {
    const status = ctx.capabilities[i];
    const id = status.id;
    // Emptiness via length, not `id === ""`: CapabilityId is a literal union without the empty
    // string, so TS2367 would flag that comparison as a typo — while the runtime value this line
    // guards against is exactly the empty string.
    if (typeof id !== "string" || id.length === 0) {
      out.push(issue("BAD_CAPABILITY_SOURCE", "ctx.capabilities[" + i + "]", "注入的能力位 id 必须是非空字符串"));
      continue;
    }
    if (seen.indexOf(id) >= 0) {
      out.push(issue("DUPLICATE_CAPABILITY_SOURCE", "ctx.capabilities[" + i + "]", "同一能力位被注入两次: " + id + "（授权会取决于数组顺序）"));
      continue;
    }
    seen.push(id);
    // The core of gate 0: an injected id must be inside the universe the caller declared.
    if (universe.indexOf(id) < 0) {
      out.push(issue("BAD_CAPABILITY_SOURCE", "ctx.capabilities[" + i + "]", "注入的能力位不在授权宇宙内: " + id));
    }
    if (status.state !== "ready" && status.state !== "off-user" && status.state !== "off-env") {
      out.push(issue("BAD_CAPABILITY_SOURCE", "ctx.capabilities[" + i + "]", "能力位状态非法: " + String(status.state)));
    }
  }
  return out;
}

// Admission pipeline. Order is fixed: gate 0 universe → shape → identity → grants → source →
// grant sheet.
//
// Why the order cannot change: each later gate relies on shapes already narrowed by the earlier
// ones. Checking trust before structure means deciding *whether* to validate using an unvalidated
// `trust` — the canonical bypassable pattern. Gate 0 runs first because it validates not the
// manifest but the ruler the other gates measure with.
// Gates 1–3 collect all errors (fix every field in one pass); gate 4 only makes sense once 1–3
// are clean (checking a whitelist with a dirty id produces a fake rejection reason). Any gate-0
// error returns immediately: with a broken ruler, per-item errors are all false conclusions.

export function evaluateBundle(input: unknown, ctx: TrustContext): TrustVerdict {
  const errors: BundleIssue[] = [];
  const warnings: BundleIssue[] = [];

  // ── Gate 0: authorization universe (self-check of the ruler; runs before everything because
  // every later gate's "known / unknown" is measured with it) ──
  const universeErrors = checkCapabilityUniverse(ctx);
  if (universeErrors.length > 0) {
    return {
      allow: false,
      grants: NO_GRANTS,
      errors: universeErrors,
      warnings: warnings,
    };
  }

  // ── Gate 1: shape ──
  if (!isRecord(input)) {
    return {
      allow: false,
      grants: NO_GRANTS,
      errors: [issue("BAD_ROOT", "", "manifest 必须是对象")],
      warnings: warnings,
    };
  }
  const raw = input;
  const declared = Object.keys(raw);
  for (let i = 0; i < declared.length; i++) {
    const key = declared[i];
    if (BUNDLE_MANIFEST_REQUIRED_FIELDS.indexOf(key) >= 0) continue;
    // Signature fields are known optional fields (see BUNDLE_SIGNATURE_FIELDS); their presence
    // rules are checked below, so a typo like `singature` is still UNKNOWN_FIELD.
    if (BUNDLE_SIGNATURE_FIELDS.indexOf(key) >= 0) continue;
    // Unknown fields must reject, not be ignored: a silently ignored typo like `capabilites`
    // lets the bundle pass admission with zero requests while its author believes the wanted
    // permissions are declared — the symptom is features that work only sometimes.
    errors.push(issue("UNKNOWN_FIELD", key, "未知字段: " + key + "（拼写错误会被静默忽略，故直接拒）"));
  }
  for (let i = 0; i < BUNDLE_MANIFEST_REQUIRED_FIELDS.length; i++) {
    const key = BUNDLE_MANIFEST_REQUIRED_FIELDS[i];
    if (raw[key] === undefined) errors.push(issue("MISSING_FIELD", key, "缺少必填字段: " + key));
  }

  // ── Gate 2: identity (id / version / entry / format) ──
  const idValue = raw["id"];
  if (idValue !== undefined) {
    if (typeof idValue !== "string" || !BUNDLE_ID_RE.test(idValue)) {
      errors.push(issue("BAD_ID", "id", "id 必须是 1~40 位小写字母开头的 [a-z0-9._-]"));
    }
  }
  const versionValue = raw["version"];
  if (versionValue !== undefined) {
    if (typeof versionValue !== "string" || !BUNDLE_VERSION_RE.test(versionValue)) {
      errors.push(issue("BAD_VERSION", "version", "version 必须是 x.y.z 三段数字"));
    }
  }
  const entryValue = raw["entry"];
  if (entryValue !== undefined) {
    if (typeof entryValue !== "string" || !BUNDLE_ENTRY_RE.test(entryValue) || !isSafeEntryPath(entryValue)) {
      errors.push(issue("BAD_ENTRY", "entry", "entry 必须是包内相对路径且以 .js/.mjs 结尾"));
    }
  }
  // Tier check without a type assertion: `as` would count against the escape ratchet, and plain
  // value comparison is all that is needed — the enum tables exist for external declaration only.
  const formatValue = raw["format"];
  if (formatValue !== undefined) {
    if (formatValue !== "module" && formatValue !== "classic") {
      errors.push(issue("BAD_FORMAT", "format", "format 必须是 module / classic"));
    }
  }
  const trustValue = raw["trust"];
  if (trustValue !== undefined) {
    if (trustValue !== "core" && trustValue !== "signed" && trustValue !== "unsigned") {
      errors.push(issue("BAD_TRUST", "trust", "trust 必须是 core / signed / unsigned"));
    }
  }

  // ── Gate 2b: signature extension fields (presence + shape, not yet the crypto check) ──
  // Presence is tied to the tier: signed requires all three; core/unsigned must carry none.
  // Signature material on a non-signed manifest would be visible decoration — and a reviewer who
  // sees `signature` next to `trust:"core"` could believe verification happened.
  const keyIdValue = raw["keyId"];
  const artifactValue = raw["artifactSha256"];
  const signatureValue = raw["signature"];
  if (trustValue === "signed") {
    for (let i = 0; i < BUNDLE_SIGNATURE_FIELDS.length; i++) {
      const field = BUNDLE_SIGNATURE_FIELDS[i];
      if (raw[field] === undefined) {
        errors.push(issue("MISSING_FIELD", field, "trust:signed 必须带签名扩展字段: " + field));
      }
    }
    if (keyIdValue !== undefined) {
      if (typeof keyIdValue !== "string" || !BUNDLE_KEY_ID_RE.test(keyIdValue)) {
        errors.push(issue("BAD_SIGNATURE_FIELD", "keyId", "keyId 必须是 1~64 位 [A-Za-z0-9._-]，且首字符为字母或数字"));
      }
    }
    if (artifactValue !== undefined) {
      if (typeof artifactValue !== "string" || !SHA256_HEX_RE.test(artifactValue)) {
        errors.push(issue("BAD_SIGNATURE_FIELD", "artifactSha256", "artifactSha256 必须是 64 位小写十六进制 sha256（截断值只用于展示，不可签名）"));
      }
    }
    if (signatureValue !== undefined) {
      if (typeof signatureValue !== "string" || !isEd25519Signature(signatureValue, null)) {
        errors.push(issue("BAD_SIGNATURE_FIELD", "signature", "signature 必须是 64 字节 Ed25519 签名的规范 base64（88 字符，== 结尾）"));
      }
    }
  } else if (trustValue !== undefined) {
    for (let i = 0; i < BUNDLE_SIGNATURE_FIELDS.length; i++) {
      const field = BUNDLE_SIGNATURE_FIELDS[i];
      if (raw[field] !== undefined) {
        errors.push(issue("BAD_SIGNATURE_FIELD", field, "签名扩展字段只能出现在 trust:signed（当前 " + String(trustValue) + "）"));
      }
    }
  }

  // ── Gate 3: grants (every requested capability / slot must be known, no duplicates) ──
  const capabilityGrants: string[] = [];
  const capsValue = raw["capabilities"];
  if (capsValue !== undefined) {
    if (!isStringArray(capsValue)) {
      errors.push(issue("BAD_CAPABILITIES", "capabilities", "capabilities 必须是字符串数组"));
    } else {
      const seen: string[] = [];
      for (let i = 0; i < capsValue.length; i++) {
        const name = capsValue[i];
        if (seen.indexOf(name) >= 0) {
          errors.push(issue("DUPLICATE_CAPABILITY", "capabilities[" + i + "]", "能力位重复申请: " + name));
          continue;
        }
        seen.push(name);
        let known = false;
        for (let j = 0; j < ctx.capabilities.length; j++) {
          const status = ctx.capabilities[j];
          if (status.id !== name) continue;
          known = true;
          capabilityGrants.push(status.id);
          // Admission and readiness are decoupled: whitelisted means granted; an environment that
          // is not ready is folded away by policy at the tool layer. Otherwise "the remote PC is
          // off today" would turn into "this bundle is permanently broken".
          if (status.state !== "ready") {
            warnings.push(issue("CAPABILITY_NOT_READY", "capabilities[" + i + "]", "能力位当前未就绪: " + name + "（" + status.state + "）"));
          }
          break;
        }
        if (!known) {
          // Whole-bundle rejection, not dropping one entry — see the BundleManifest note
          // (a half-granted set is harder to debug than a clean rejection).
          errors.push(issue("UNKNOWN_CAPABILITY", "capabilities[" + i + "]", "未知能力位: " + name));
        }
      }
    }
  }

  const slotGrants: SlotId[] = [];
  const slotsValue = raw["slots"];
  if (slotsValue !== undefined) {
    if (!isStringArray(slotsValue)) {
      errors.push(issue("BAD_SLOTS", "slots", "slots 必须是字符串数组"));
    } else {
      const seenSlots: string[] = [];
      for (let i = 0; i < slotsValue.length; i++) {
        const name = slotsValue[i];
        if (seenSlots.indexOf(name) >= 0) {
          errors.push(issue("DUPLICATE_SLOT", "slots[" + i + "]", "槽位重复申请: " + name));
          continue;
        }
        seenSlots.push(name);
        let known = false;
        for (let j = 0; j < ctx.slots.length; j++) {
          const spec = ctx.slots[j];
          if (spec.id !== name) continue;
          known = true;
          slotGrants.push(spec.id);
          // index-inline slots get their content from inline scripts in index.html today
          // (agentConsoleSlot / fishbowlSlot and friends). A bundle mounting there would
          // double-mount, and until L0a lands the inline script writes the same node.
          if (spec.owner === "index-inline") {
            warnings.push(issue("SLOT_OWNED_BY_INDEX", "slots[" + i + "]", "槽位现由 index.html 内联脚本持有，抢挂会双挂: " + name));
          }
          break;
        }
        if (!known) {
          errors.push(issue("UNKNOWN_SLOT", "slots[" + i + "]", "未知槽位: " + name));
        }
      }
    }
  }

  // ── Gate 4: source (whitelist only; the trust claim is never taken at face value) ──
  // Skipped while gates 1–3 have errors: checking the whitelist with a dirty id yields a fake
  // "not builtin" reason that misleads debugging.
  if (errors.length === 0 && typeof trustValue === "string") {
    const level = trustValue;
    if (level === "core") {
      const builtin = ctx.builtinIds === undefined ? [] : ctx.builtinIds;
      let listed = false;
      for (let i = 0; i < builtin.length; i++) {
        if (builtin[i] === idValue) { listed = true; break; }
      }
      if (!listed) {
        errors.push(issue("TRUST_NOT_BUILTIN", "trust", "声明 core 但不在内置白名单: " + String(idValue) + "（声明不是证据）"));
      }
    } else if (level === "signed") {
      // Gate 2b proved presence/shape only when the manifest was clean; re-narrow here so the
      // crypto call never runs on an unchecked value (ctx and manifests come from runtime).
      if (
        typeof idValue === "string" &&
        typeof versionValue === "string" &&
        typeof entryValue === "string" &&
        (formatValue === "module" || formatValue === "classic") &&
        typeof keyIdValue === "string" &&
        typeof artifactValue === "string" &&
        typeof signatureValue === "string"
      ) {
        const signedErrors = checkSignedBundle({
          id: idValue,
          version: versionValue,
          entry: entryValue,
          format: formatValue,
          capabilities: capabilityGrants,
          slots: slotGrants,
          keyId: keyIdValue,
          artifactSha256: artifactValue,
          signature: signatureValue,
        }, ctx);
        for (let i = 0; i < signedErrors.length; i++) errors.push(signedErrors[i]);
      } else {
        errors.push(issue("BAD_SIGNATURE_FIELD", "signature", "签名扩展字段形状未通过校验，无法验证"));
      }
    } else if (level === "unsigned") {
      errors.push(issue("TRUST_UNSIGNED", "trust", "未签名 bundle 不予准入"));
    }
  }

  // ── Gate 5: grant sheet ──
  const allow = errors.length === 0;
  return {
    allow: allow,
    // Rejected bundles always get empty grants: with even one error, no partial capability goes
    // out (avoiding the "rejected but the card still mounted" illusion).
    grants: allow ? { capabilities: capabilityGrants, slots: slotGrants } : NO_GRANTS,
    errors: errors,
    warnings: warnings,
  };
}

// Tool prerequisite validation (§5.3 decision a).
//
// `requires` holds *tool prerequisites* (workspace / network / pcToken); host toggles like
// unlocked / pcEnabled may appear in requires as usage conditions. This is a different taxonomy
// from the bundle's capabilities (host grants):
//   · a missing capability → whole-bundle rejection (the five gates above);
//   · an unknown/duplicate requires entry → only that tool is rejected; the bundle is still
//     admitted (tool-level fail-closed).
// The two taxonomies must stay separate: "the network is down" must kill the networked tool, not
// the whole bundle. Mixing the semantics pollutes host toggles and prerequisites with each other.
// Readiness (is the network up, is the token present) is judged at runtime by the capability
// provider, not in the gate; the gate only checks that a name is in the known prerequisite list
// or the injected universe — an unknown name is a declaration error, rejected rather than
// silently ignored.

/** Known *non-toggle* prerequisites. Host toggles (unlocked/pcEnabled etc.) are not listed here —
 *  they are validated against the injected capability universe (same discipline as gate 0: the
 *  ruler only ever comes from injection; the gate keeps no second copy). Adding a prerequisite =
 *  change this list plus pin it in tests. */
export const TOOL_PREREQUISITE_IDS: readonly string[] = [
  "workspace",
  "network",
  "pcToken",
];

export interface ToolPrereqEntry {
  readonly id: string;
  readonly requires?: readonly string[];
}

/** Injected universe: the caller passes the full capability id set (L1c's CAPABILITY_IDS); the
 *  gate ships no list of its own. */
export interface ToolPrereqContext {
  readonly capabilityIds: readonly string[];
}

export type ToolPrereqIssueCode = "BAD_TOOL_ID" | "UNKNOWN_PREREQUISITE" | "DUPLICATE_PREREQUISITE";

export interface ToolPrereqIssue {
  readonly code: ToolPrereqIssueCode;
  readonly id: string;
  readonly field: string;
  readonly message: string;
}

export interface ToolPrereqVerdict {
  readonly ok: boolean;
  /** Rejected tool ids (tool-level fail-closed: only the bad ones, never the whole bundle). */
  readonly rejected: readonly string[];
  readonly issues: readonly ToolPrereqIssue[];
}

/** Per-tool prerequisite check: bad tools land in rejected, good ones are unaffected. A requires
 *  entry is legal when it is in the prerequisite list OR in the injected capability universe
 *  (a host toggle may double as a prerequisite); anything else is a declaration error and rejects
 *  that tool. */
export function validateToolPrerequisites(entries: readonly ToolPrereqEntry[], ctx: ToolPrereqContext): ToolPrereqVerdict {
  const issues: ToolPrereqIssue[] = [];
  const rejected: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const e = entries[i];
    const id = e && typeof e.id === "string" ? e.id : "";
    if (!id) {
      issues.push({ code: "BAD_TOOL_ID", id: "", field: "entries[" + i + "].id", message: "工具缺 id（无法定位，整条拒绝）" });
      rejected.push("");
      continue;
    }
    const seen: Record<string, boolean> = {};
    const requires = e.requires;
    if (requires === undefined || requires === null) continue;
    if (!Array.isArray(requires)) {
      issues.push({ code: "BAD_TOOL_ID", id: id, field: "entries[" + i + "].requires", message: "requires 应为数组" });
      rejected.push(id);
      continue;
    }
    let bad = false;
    for (let r = 0; r < requires.length; r++) {
      const name = requires[r];
      const inPrereq = typeof name === "string" && TOOL_PREREQUISITE_IDS.indexOf(name) >= 0;
      const inUniverse = !inPrereq && typeof name === "string" && ctx.capabilityIds.indexOf(name) >= 0;
      if (typeof name !== "string" || (!inPrereq && !inUniverse)) {
        issues.push({ code: "UNKNOWN_PREREQUISITE", id: id, field: "entries[" + i + "].requires[" + r + "]", message: "未知先决条件：" + String(name) + "（先决清单：" + TOOL_PREREQUISITE_IDS.join(",") + "；能力位须在注入宇宙内）" });
        bad = true;
        continue;
      }
      if (seen[name]) {
        issues.push({ code: "DUPLICATE_PREREQUISITE", id: id, field: "entries[" + i + "].requires[" + r + "]", message: "重复先决条件：" + name });
        bad = true;
      }
      seen[name] = true;
    }
    if (bad) rejected.push(id);
  }
  return { ok: rejected.length === 0, rejected: rejected, issues: issues };
}
