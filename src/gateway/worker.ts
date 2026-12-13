// src/gateway/worker.ts — the Worker host around src/gateway/bridge.ts.
//
// bridge.ts is the portable kernel: it takes a clock, a digest, a settings reader and a hook list,
// and touches no global. This module is the one place that answers those four questions for a
// Cloudflare Worker, so the three call sites that need masking — /api/chat, /api/summarize and the
// search probe — share one definition instead of drifting into three copies.
//
// What is masked: secrets and personal data in the text the user and the agent wrote. What is not:
// anything a vendor checks against something it wrote (a thinking signature, Gemini's thought
// signature, encrypted reasoning) — MaskJSON decides those, not this file.
//
// What this host deliberately does NOT do:
//   · Streaming requests are untouched. Their bytes go out exactly as they came (the SSE red line),
//     and restoring placeholders across a stream needs RedactWriter, which is its own piece of work.
//   · A BYO endpoint never sees the gateway. It is the user's own server; handing it a body full of
//     placeholders would send it text the vendor never wrote.
//   · With no GATEWAY_REDACT_KEY the bridge is not built at all, so behaviour is byte-identical to
//     the build before this file existed.
// @module src/gateway/worker
import { createGatewayBridge, type GatewayBridge } from "./bridge.ts";
import type { MaskSettings } from "../../services/gateway/masking.ts";
import type { Info } from "../../services/gateway/hooks.ts";
import { kindCats } from "../../services/gateway/redact/types.ts";

/**
 * The privacy defaults a Worker masks with: secrets and personal data, nothing else.
 *
 * There is no settings page on this side and no local PII model, so every knob that only exists to
 * serve a desktop UI stays at its inert value: no user words, no user rules, no allow list, no
 * shape-masking, and the model explicitly off (RedactModelOff) rather than merely absent — the
 * masker reads that flag before it ever asks the host for a model.
 */
export function workerMaskSettings(): MaskSettings {
  return {
    Redact: true,
    RedactPersonal: true,
    RedactWords: [],
    RedactWordsAnyCase: false,
    RedactWordsWhole: false,
    RedactRules: [],
    // Every personal category the kernel knows, so "Personal" means personal data rather than only
    // email. USERNAME stays off inside kindCats itself: a bare user name is not a credential.
    RedactKinds: { ...kindCats },
    RedactActions: {},
    RedactAllow: [],
    RedactShape: false,
    RedactModel: false,
    RedactModelOff: true,
    RedactModelAuto: false,
    RedactModelName: "",
    RedactModelScore: 0,
  };
}

/** What decides whether one upstream call runs through the gateway. */
export interface GatewayGate {
  /** The call is an SSE stream: passthrough, never masked. */
  readonly stream: boolean;
  /** The call goes to the user's own endpoint: never masked. */
  readonly byo: boolean;
  /** env.GATEWAY_REDACT_KEY, as deployed. */
  readonly envKey: string | undefined;
}

/**
 * Whether one upstream call runs through the masking gateway.
 *
 * Three conditions, each one a red line rather than a preference: a stream has no restore path yet
 * (see the module note); a BYO endpoint is the user's own server; and no key means the operator has
 * not turned the gateway on, in which case nothing about the request should change.
 */
export function shouldUseGateway(gate: GatewayGate): boolean {
  if (gate.stream) return false;
  if (gate.byo) return false;
  return typeof gate.envKey === "string" && gate.envKey.trim() !== "";
}

/** SHA-256 as lowercase hex, which is what the redactor's rule memo expects. */
async function digest(text: string): Promise<string> {
  const bytes = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(text));
  let hex = "";
  for (const b of new Uint8Array(bytes)) hex += b.toString(16).padStart(2, "0");
  return hex;
}

/**
 * Build one bridge for one request, so its placeholder table is request-local: a value masked in
 * this request is the only one that can come back in its reply.
 */
export function createWorkerGateway(envKey: string): GatewayBridge {
  return createGatewayBridge({
    now: () => Date.now(),
    digest: digest,
    settings: workerMaskSettings,
    hooks: () => [],
    envKey: envKey,
  });
}

/** The `Info` a non-stream call reports to the hooks. */
export function workerInfo(protocol: string, model: string, path: string): Info {
  return { Protocol: protocol, Model: model, Stream: false, Path: path, Agent: "", Caller: undefined };
}

/** A masked body, or the hook's refusal the caller answers with. */
export interface MaskedBody {
  readonly body: string;
  readonly rejected: boolean;
  readonly status: number;
  readonly message: string;
}

/**
 * Mask one JSON request body, returning the body to send.
 *
 * A rejected request comes back with its original body and the reject, and the caller answers it;
 * a mask that throws comes back with the original body (fail-open, the bridge's own contract).
 */
export async function maskUpstreamBody(gateway: GatewayBridge, body: string, info: Info): Promise<MaskedBody> {
  const out = await gateway.onRequest(body, info);
  if (out.reject !== undefined) {
    return { body: body, rejected: true, status: out.reject.Status, message: out.reject.Message };
  }
  return { body: out.body, rejected: false, status: 0, message: "" };
}
