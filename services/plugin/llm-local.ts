// services/plugin/llm-local.ts — the `llm` host service's real backend: our own /api/chat.
//
// WHY THIS EXISTS
//
// services/plugin/dsh-services.ts ships a deliberately empty `llm.stream` — "this host has no model
// backend" in the honest form. That default is right for an install with nothing configured, but
// this host DOES have a backend: its own Worker, reachable at its own origin, speaking the same
// `/api/chat` the page uses. This module is the adapter that connects the two, so a Cordis plugin
// calling `ctx.llm.stream(...)` reaches the model instead of an empty generator.
//
// THE CONTRACT, VERIFIED AGAINST THE SOURCE (not guessed)
//
//   · Request: POST <origin>/api/chat, `Authorization: Bearer <CHAT_PASSWORD>`, JSON body.
//     `handleChat` reads payload.messages / .mode / .providerId / .customProvider / .stream /
//     .unlockToken / .temperature / .max_tokens and a dozen persona fields
//     (src/worker/chat.ts:24-58 and the payload.* grep across the file).
//   · Unlock is NOT the Bearer token: `isUnlocked` reads `payload.unlockToken` only, and
//     auth.ts:82-89 says so explicitly. Bearer authenticates the DEVICE (checkAuth), unlockToken
//     authorizes the CONTENT TIER. They are different things and this module carries both.
//   · Streaming: `stream: true` makes the Worker return the upstream body VERBATIM
//     (chat.ts:396-402, "X-Stream-Mode: passthrough"). So the SSE frames are the provider's own
//     OpenAI-compatible ones: `data: {"choices":[{"delta":{"content":"…"}}]}`, ending with
//     `data: [DONE]`. The deltas are already incremental — no accumulate-then-diff conversion.
//   · Non-streaming (`wantStream` false): the Worker returns the provider's full JSON,
//     `{choices:[{message:{content}}]}`, after `gateway.onResponse` restored any masked values.
//
// WHICH ONE THIS USES: streaming, always. A DSH plugin asks for a stream and consumes chunks; asking
// for the non-streaming form and slicing the finished string would make every reply arrive at once,
// which is exactly the perceived behaviour a stream exists to avoid.
//
// @module services/plugin/llm-local

import type { HostStreamOptions } from "./dsh-services.ts";

/** What the adapter needs from the host it lives in. All callbacks, so nothing is captured early:
 *  the port is bound before the server listens and the origin/port are only known afterwards. */
export interface LocalLlmOptions {
  /** Host origin, e.g. `http://127.0.0.1:8787`. Read per request. */
  readonly baseUrl: () => string;
  /** CHAT_PASSWORD, sent as `Authorization: Bearer`. Read per request (it can be rotated). */
  readonly password: () => string;
  /** The content-tier unlock token, sent as `payload.unlockToken`. Absent/empty = locked tier. */
  readonly unlockToken?: () => string;
  /** Which provider/model to use when the plugin does not name one. Empty = the host default. */
  readonly selection?: () => { readonly provider: string; readonly model: string };
  /** Injected for tests; defaults to the global fetch. */
  readonly fetchImpl?: typeof fetch;
  /** Where a malformed frame's diagnostics go. Defaults to silence. */
  readonly onWarn?: (message: string) => void;
}

/** One text delta, in the shape `BlockAssembler.push` consumes. */
interface TextChunk {
  readonly type: "text";
  readonly text: string;
}

/** A message as `/api/chat` expects it. `content` is a string; the Worker's normalize step handles
 *  richer forms, but a DSH plugin builds plain strings (its own shim's message factory produces
 *  `{role, content, source}`), so this is the shape that actually arrives. */
interface ChatMessage {
  readonly role: string;
  readonly content: unknown;
}

/** The body we send. Only the fields this adapter sets, plus the caller's messages — the Worker's
 *  prompt assembly fills the rest from its own defaults, which is what keeps a plugin reply
 *  consistent with a page reply. */
interface ChatRequestBody {
  readonly messages: readonly ChatMessage[];
  readonly mode: string;
  readonly stream: true;
  readonly providerId?: string;
  readonly model?: string;
  readonly temperature?: number;
  readonly reasoning_effort?: string;
  readonly max_tokens?: number;
  readonly unlockToken?: string;

}

function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Extract the text delta from one parsed SSE frame. Returns null for frames that are not text
 *  (role announcements, usage trailers, tool-call deltas, provider-specific extensions). */
function textOfFrame(frame: unknown): string | null {
  if (!isRecord(frame)) return null;
  const choices = frame["choices"];
  if (!Array.isArray(choices) || choices.length === 0) return null;
  const first: unknown = choices[0];
  if (!isRecord(first)) return null;
  const delta = first["delta"];
  if (!isRecord(delta)) return null;
  const content = delta["content"];
  // Some providers send `content: null` on the opening role frame; a non-string is simply not text.
  return typeof content === "string" && content !== "" ? content : null;
}

/** Result of interpreting one SSE frame: text to yield, "this stream is over", or nothing useful.
 *  A discriminated union instead of `string | null | sentinel` so the three outcomes narrow cleanly
 *  (a bare `unknown` return made `chunk !== DONE` leave chunk as `unknown`). */
type FrameOutcome =
  | { readonly kind: "text"; readonly text: string }
  | { readonly kind: "done" }
  | { readonly kind: "skip" };

function parseSseData(data: string): FrameOutcome {
  const trimmed = data.trim();
  if (trimmed === "") return { kind: "skip" };
  if (trimmed === "[DONE]") return { kind: "done" };
  let parsed: unknown;
  try {
    parsed = JSON.parse(trimmed);
  } catch (e) {
    // A malformed frame is skipped, not fatal: SSE streams from some providers carry keep-alive
    // comments and occasional partial writes, and throwing here would truncate a working reply.
    return { kind: "skip" };
  }
  const text = textOfFrame(parsed);
  return text === null ? { kind: "skip" } : { kind: "text", text: text };
}

/**
 * Build the `stream` implementation for `createHostLlm`.
 *
 * The returned function is an async generator, so a caller does `for await (const chunk of
 * port.stream(opts))`. Errors surface as a thrown rejection ON FIRST PULL — which is where a caller
 * is already inside try/catch around the iteration — rather than at call time, because the request
 * is only worth sending once someone starts reading.
 */
export function createLocalLlmStream(
  options: LocalLlmOptions,
): (o: HostStreamOptions) => AsyncIterable<unknown> {
  const fetchImpl: typeof fetch = options.fetchImpl === undefined ? fetch : options.fetchImpl;

  function selectModel(o: HostStreamOptions): string {
    if (typeof o.model === "string" && o.model.trim() !== "") return o.model.trim();
    if (options.selection !== undefined) {
      const selection = options.selection();
      if (selection.model.trim() !== "") return selection.model;
    }
    return "";
  }

  function selectProvider(o: HostStreamOptions): string {
    if (typeof o.provider === "string" && o.provider.trim() !== "") return o.provider.trim();
    if (options.selection !== undefined) {
      const selection = options.selection();
      if (selection.provider.trim() !== "") return selection.provider;
    }
    return "";
  }

  function buildBody(o: HostStreamOptions): ChatRequestBody {
    const providerId = selectProvider(o);
    const model = selectModel(o);
    const messages: ChatMessage[] = [];
    if (Array.isArray(o.messages)) {
      for (const m of o.messages) {
        if (!isRecord(m)) continue;
        const role = m["role"];
        if (typeof role !== "string") continue;
        messages.push({ role: role, content: m["content"] });
      }
    }
    // The system prompt the plugin built travels as a leading system message, which is the shape
    // /api/chat's own history normalization already understands (chat-messages.ts appendUpstreamHistory
    // keeps a leading system message in place).
    if (typeof o.system === "string" && o.system !== "") {
      messages.unshift({ role: "system", content: o.system });
    }
    const body: {
      messages: ChatMessage[];
      mode: string;
      stream: true;
      providerId?: string;
      model?: string;
      temperature?: number;
      reasoning_effort?: string;
      max_tokens?: number;
      unlockToken?: string;

    } = {
      messages: messages,
      // "fast" would route to the paid tier; a plugin's background work (a pet's idle chatter) has
      // no business spending a paid call, so the free tier is the default and the caller opts in by
      // naming a providerId explicitly.
      mode: "free",
      stream: true,
    };
    if (providerId !== "") body.providerId = providerId;
    if (model !== "") {
      // `model` is the field /api/chat reads for model selection, and resolveProvider passes it
      // through to the resolved provider. `customProvider` is deliberately NOT set: that block means
      // "connect to a user-supplied endpoint" and normalizeByoProvider returns null unless it also
      // carries an `endpoint` (src/model/providers.ts:265-267). Sending a lone `{model}` there would
      // be noise that looks like a BYO request; naming the model plainly is the correct signal.
      body.model = model;
    }
    if (typeof o.temperature === "number" && Number.isFinite(o.temperature)) body.temperature = o.temperature;
    if (typeof o.reasoningEffort === "string" && o.reasoningEffort !== "") body.reasoning_effort = o.reasoningEffort;
    if (options.unlockToken !== undefined) {
      const token = options.unlockToken();
      if (token !== "") body.unlockToken = token;
    }
    return body;
  }

  return async function* stream(o: HostStreamOptions): AsyncIterable<unknown> {
    const password = options.password();
    if (password === "") {
      // No device password means /api/chat answers 401 before doing any work. Failing here with a
      // message that names the cause is more useful than a 401 body, and it keeps the plugin's own
      // error surface consistent (it shows the message).
      throw new Error("llm-local: 宿主的 CHAT_PASSWORD 未配置，无法调用 /api/chat");
    }
    const base = options.baseUrl().replace(/\/+$/, "");
    const url = base + "/api/chat";
    const response = await fetchImpl(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer " + password,
      },
      body: JSON.stringify(buildBody(o)),
      // The caller's abort signal, when it carries one. HostStreamOptions.signal is declared as a
      // minimal `{aborted}` shape because the DSH type is vague, so it is handed through as-is only
      // when it really is an AbortSignal.
      signal: o.signal instanceof AbortSignal ? o.signal : undefined,
    });

    if (!response.ok) {
      // A non-2xx must throw with the body's first 200 chars: the Worker returns readable errors
      // ("Upstream returned invalid JSON", a BYO-required message, an auth failure) and losing them
      // would turn every misconfiguration into the same opaque failure.
      let detail = "";
      try {
        detail = (await response.text()).slice(0, 200);
      } catch (e) {
        detail = "(响应体不可读)";
      }
      if (options.onWarn !== undefined) options.onWarn("llm-local: /api/chat " + String(response.status) + " " + detail);
      throw new Error("llm-local: /api/chat 返回 " + String(response.status) + "：" + detail);
    }
    if (response.body === null) {
      throw new Error("llm-local: /api/chat 没有响应体（流式响应为空）");
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    let buffer = "";
    try {
      for (;;) {
        const read = await reader.read();
        if (read.done) break;
        buffer += decoder.decode(read.value, { stream: true });
        // SSE frames are separated by a blank line. Only COMPLETE frames are consumed; a trailing
        // partial stays in the buffer for the next read, which is what keeps a frame split across
        // two TCP segments from being parsed as garbage.
        for (;;) {
          const sep = buffer.indexOf("\n\n");
          if (sep < 0) break;
          const rawFrame = buffer.slice(0, sep);
          buffer = buffer.slice(sep + 2);
          const outcome = frameText(rawFrame);
          if (outcome.kind === "done") return;
          if (outcome.kind === "text") yield { type: "text", text: outcome.text } satisfies TextChunk;
        }
      }
      // Flush whatever the last read left behind (a stream that ends without a trailing blank line).
      const tail = frameText(buffer);
      if (tail.kind === "text") yield { type: "text", text: tail.text } satisfies TextChunk;
    } finally {
      // Release the reader on every path: an early `return` (a [DONE] frame) otherwise leaves the
      // underlying stream open, and with a keep-alive connection that is a leaked socket per call.
      try {
        reader.cancel();
      } catch (e) {
        // Already closed, or the transport died. Nothing to do and nothing worth surfacing.
      }
    }
  };
}

/** Pull the text out of one raw SSE frame block. Handles multi-line `data:` accumulation (the SSE
 *  spec allows a frame to carry several data lines, concatenated with newlines). */
function frameText(rawFrame: string): FrameOutcome {
  const lines = rawFrame.split("\n");
  const dataLines: string[] = [];
  for (const line of lines) {
    // `: comment` and `event: name` lines are not payload. Ignoring them is what makes the Worker's
    // optional `: ping` heartbeat transparent here.
    if (!line.startsWith("data:")) continue;
    dataLines.push(line.slice(5).replace(/^ /, ""));
  }
  if (dataLines.length === 0) return { kind: "skip" };
  return parseSseData(dataLines.join("\n"));
}

/**
 * A catalog of what this host can offer, for `createHostLlm({ catalog })`.
 *
 * Deliberately NOT implemented as a probe: asking the Worker for its model list would spend a
 * request on every plugin boot, and the list is the operator's own configuration. A caller that has
 * the list (the Worker's `/config.js`, or a settings read) passes it in; this type only documents
 * the shape. An empty catalog is the honest default.
 */
export interface LlmCatalogEntry {
  readonly provider: string;
  readonly label: string;
  readonly models: readonly string[];
}

/** Turn a catalog into the four read methods `HostLlm` needs. */
export function catalogReader(catalog: readonly LlmCatalogEntry[]): {
  listProviders(): readonly { readonly id: string; readonly name: string }[];
  listConfigurableProviders(): readonly { readonly id: string; readonly name: string }[];
  listModels(providerId: string): readonly { readonly id: string; readonly name?: string }[];
  resolveModelInfo(providerId: string, modelId: string): { readonly id: string; readonly name?: string } | null;
} {
  const byProvider = new Map<string, LlmCatalogEntry>();
  for (const entry of catalog) byProvider.set(entry.provider, entry);
  const providers = catalog.map((e) => ({ id: e.provider, name: e.label }));
  return {
    listProviders() {
      return providers;
    },
    listConfigurableProviders() {
      return providers;
    },
    listModels(providerId) {
      const entry = byProvider.get(providerId);
      if (entry === undefined) return [];
      return entry.models.map((m) => ({ id: m, name: m }));
    },
    resolveModelInfo(providerId, modelId) {
      const entry = byProvider.get(providerId);
      if (entry === undefined) return null;
      return entry.models.some((m) => m === modelId) ? { id: modelId, name: modelId } : null;
    },
  };
}
