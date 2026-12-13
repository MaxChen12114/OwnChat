// src/gateway/bridge.ts — Worker-side gateway bridge: mask a request, run its hooks, restore the reply.
// Everything the kernel needs from a host is an in-memory port here: no fs, no fs-backed key path,
// no window, no fetch. Every failure opens the gate — a bridge never holds a request back.
import { Redactor, type RedactPorts } from "../../services/gateway/redact/index.ts";
import { GatewayMasker, type MaskPorts, type MaskSettings } from "../../services/gateway/masking.ts";
import { beginHooks, type HookPorts, type Info, type JsHooks, type Reject } from "../../services/gateway/hooks.ts";
import type { KeyFilePort, RngPort, SubtlePort } from "../../services/gateway/redact/tag.ts";

/** What the Worker hands the bridge. `envKey` is env.GATEWAY_REDACT_KEY when configured. */
export interface GatewayBridgeDeps {
  now(): number;
  digest(t: string): Promise<string>;
  settings(): MaskSettings;
  hooks(): readonly JsHooks[];
  envKey?: string;
}

/** The two gates of one non-stream request. */
export interface GatewayBridge {
  onRequest(body: string, info: Info): Promise<{ readonly body: string; readonly reject: Reject | undefined }>;
  onResponse(body: string): string;
}

// A short, offline suffix table: the Worker has no ICANN list to read, so only the TLDs it knows
// are treated as public. The redactor's other predicates still decide whether a text is a domain.
const KNOWN_TLDS = new Set([
  "com", "net", "org", "edu", "gov", "mil", "io", "cn", "co", "uk", "de", "fr", "jp", "kr",
  "in", "br", "ru", "au", "ca", "nl", "se", "ch", "it", "es", "me", "ai", "app", "dev", "xyz",
  "info", "biz", "online", "site", "tech", "cloud", "top", "club", "work", "store",
]);

/** The key file is deliberately inert: a Worker cannot write one and setKeyPath is never called. */
const keyFile: KeyFilePort = {
  dir(path: string): string { return path; },
  async read(): Promise<Uint8Array | undefined> { return undefined; },
  async mkdir(): Promise<void> {},
  async write(): Promise<void> {},
};

/** Narrow without a cast: Web Crypto's key format is one of four wire names. */
function isKeyFormat(v: string): v is "raw" | "spki" | "pkcs8" {
  return v === "raw" || v === "spki" || v === "pkcs8";
}

/** Narrow without a cast: the usages a raw HMAC key may be imported for. */
function isKeyUsage(v: string): v is KeyUsage {
  return v === "sign" || v === "verify" || v === "encrypt" || v === "decrypt"
    || v === "deriveKey" || v === "deriveBits" || v === "wrapKey" || v === "unwrapKey";
}

/** Narrow without a cast: the kernel hands back the key it was given by importKey. */
function isCryptoKey(v: unknown): v is CryptoKey {
  return typeof v === "object" && v !== null && "algorithm" in v && "extractable" in v
    && "type" in v && "usages" in v;
}

/** Copy into a fresh ArrayBuffer-backed view, which is what Web Crypto accepts. */
function fresh(bytes: Uint8Array): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(bytes.length);
  out.set(bytes);
  return out;
}

/** Decode env.GATEWAY_REDACT_KEY; anything not exactly 32 bytes falls back to the RNG. */
function envKeyBytes(value: string | undefined): Uint8Array | undefined {
  if (typeof value !== "string" || value.trim() === "") return undefined;
  let raw: string;
  try { raw = atob(value.trim()); } catch { return undefined; }
  if (raw.length !== 32) return undefined;
  const out = new Uint8Array(32);
  for (let i = 0; i < 32; i++) out[i] = raw.charCodeAt(i);
  return out;
}

/** Hold a hook to its budget, then fail open on a throw, a timeout or a null. */
function withTimeout<T>(work: Promise<T>, ms: number): Promise<T | undefined> {
  return new Promise<T | undefined>((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(undefined);
    }, ms);
    work.then(
      (value: T): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(value);
      },
      (): void => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(undefined);
      },
    );
  });
}

/** Build one bridge. Call it once per request so the placeholder table is request-local. */
export function createGatewayBridge(deps: GatewayBridgeDeps): GatewayBridge {
  const fixed = envKeyBytes(deps.envKey);
  const subtle: SubtlePort = {
    importKey(format, keyData, algorithm, extractable, keyUsages): Promise<unknown> {
      const usable: KeyUsage[] = [];
      for (const u of keyUsages) if (isKeyUsage(u)) usable.push(u);
      if (!isKeyFormat(format)) return Promise.reject(new Error("unsupported key format"));
      return crypto.subtle.importKey(format, fresh(keyData), algorithm, extractable, usable);
    },
    sign(algorithm, key, data): Promise<ArrayBuffer> {
      if (!isCryptoKey(key)) return Promise.reject(new Error("invalid HMAC key"));
      return crypto.subtle.sign(algorithm, key, fresh(data));
    },
  };
  const rng: RngPort = {
    fill(bytes: Uint8Array): Uint8Array {
      if (fixed !== undefined && bytes.length === fixed.length) {
        bytes.set(fixed);
        return bytes;
      }
      const buf = new Uint8Array(bytes.length);
      crypto.getRandomValues(buf);
      bytes.set(buf);
      return bytes;
    },
  };
  const redactPorts: RedactPorts = {
    subtle, rng, keyFile,
    icann(tld: string): boolean { return KNOWN_TLDS.has(tld.toLowerCase()); },
    date(): string { return new Date(deps.now()).toISOString().slice(0, 10); },
    digest(text: string): Promise<string> { return deps.digest(text); },
  };
  const maskPorts: MaskPorts = {
    ...redactPorts,
    now(): number { return deps.now(); },
    after(ms: number, fn: () => void): { cancel(): void } {
      const timer = setTimeout(fn, ms);
      return { cancel(): void { clearTimeout(timer); } };
    },
    log(): void {},
    model(): undefined { return undefined; },
    onDisk(): boolean { return false; },
    download(): void {},
    rememberDefault(): void {},
  };
  const hookPorts: HookPorts = {
    withTimeout,
    log(): void {},
  };
  const masker = new GatewayMasker(deps.settings, new Redactor(redactPorts), maskPorts);

  return {
    async onRequest(body: string, info: Info): Promise<{ readonly body: string; readonly reject: Reject | undefined }> {
      try {
        const masked = await masker.JSONHits(body);
        const chain = beginHooks(info, deps.hooks(), hookPorts);
        if (chain === undefined) return { body: masked.body, reject: undefined };
        const out = await chain.Request(masked.body);
        // A rejected request goes out as it came in; the caller decides what to answer.
        return out.reject !== undefined ? { body, reject: out.reject } : { body: out.body, reject: undefined };
      } catch {
        return { body, reject: undefined };
      }
    },
    onResponse(body: string): string {
      // A whole reply is restored synchronously; response hooks belong to the streaming writer,
      // which this Worker path deliberately never installs. A restore failure returns the body.
      try {
        return masker.Restore(body, true);
      } catch {
        return body;
      }
    },
  };
}
