/**
 * The shared intermediate representation of the gateway: one request shape all four wire APIs
 * are read into, and one reply shape all four are rendered from. Everything here is a literal
 * TypeScript transcription of internal/gateway/ir.go — field names, constants and zero values
 * are kept as Go wrote them so the protocol files can be checked against it line by line.
 *
 * No environment is touched here: `json.RawMessage` becomes `unknown`, Go's `any` becomes
 * `unknown`, maps become `Readonly<Record<string, unknown>>`, and a nil pointer becomes an
 * optional field. The subscription-only fields of Request are kept as opaque `unknown` so the
 * wire shape stays whole without importing any subscription code.
 * @module services/gateway/ir
 */

/** What one block of a message holds. Ported from internal/gateway/ir.go:Kind. */
export type Kind =
  | "text"
  | "image"
  | "file"
  | "tool_call"
  | "tool_result"
  | "thinking"
  | "web_search"
  | "advisor";

/** Text. Ported from internal/gateway/ir.go:Text. */
export const Text: Kind = "text";
/** Image. Ported from internal/gateway/ir.go:Image. */
export const Image: Kind = "image";
/** File. Ported from internal/gateway/ir.go:File. */
export const File: Kind = "file";
/** ToolCall. Ported from internal/gateway/ir.go:ToolCall. */
export const ToolCall: Kind = "tool_call";
/** ToolResult. Ported from internal/gateway/ir.go:ToolResult. */
export const ToolResult: Kind = "tool_result";
/** Thinking. Ported from internal/gateway/ir.go:Thinking. */
export const Thinking: Kind = "thinking";
/** A web search run for the model. Ported from internal/gateway/ir.go:Search. */
export const Search: Kind = "web_search";
/** Claude Code's advisor run by magpie. Ported from internal/gateway/ir.go:Advice. */
export const Advice: Kind = "advisor";

/** The APIs a Part's sealed reasoning is in. Ported from internal/gateway/ir.go:sealAnthropic/sealResponses. */
export const sealAnthropic: string = "anthropic";
/** The APIs a Part's sealed reasoning is in. Ported from internal/gateway/ir.go:sealAnthropic/sealResponses. */
export const sealResponses: string = "responses";

/** One block of a message. Ported from internal/gateway/ir.go:Part. */
export interface Part {
  readonly Kind: Kind;
  /** text, thinking, or a tool result's output */
  readonly Text: string;

  // image or file
  readonly MediaType: string;
  /** base64 */
  readonly Data: string;
  readonly URL: string;
  /** low, high, auto, or Responses' original */
  readonly Detail: string;

  // tool_call
  readonly ID: string;
  readonly Name: string;
  /** a JSON object */
  readonly Args: unknown;

  /** a user message joined after tool results that this part opens */
  readonly opens?: boolean;

  // tool_result
  readonly CallID: string;
  readonly IsError: boolean;
  /** the images the tool returned beside its text */
  readonly Images: readonly Part[];
  /** native Responses notification with no call ID */
  readonly Standalone: Readonly<Record<string, unknown>> | undefined;
  /** recordings the tool returned, as File parts with an audio/* type */
  readonly Audio: readonly Part[];
  /** tools a tool's result loads, by name */
  readonly Loads: readonly string[];

  /** thinking: its signature (Anthropic's, or a Gemini thought's) */
  readonly Signature: string;
  /** the API that signed a thinking Part */
  readonly SignedBy: string;
  /** reasoning an upstream sealed, exactly as its API wrote it */
  readonly Sealed: unknown;
  /** the API that wrote Part.Sealed */
  readonly SealedBy: string;

  // web_search: Text is the query
  readonly Hits: readonly Hit[];

  /** opted-in Claude bridge breakpoint TTL; empty for none */
  readonly cache?: string;
  /** the part came from one content block of the client's own */
  readonly block?: boolean;
}

/** A page a web search found. Ported from internal/gateway/ir.go:Hit. */
export interface Hit {
  readonly title: string;
  readonly url: string;
  /** how old the search said the page is, "" when it didn't */
  readonly page_age?: string;
  /** what the search said of the page */
  readonly cited_text?: string;
}

/** One turn. Ported from internal/gateway/ir.go:Message. */
export interface Message {
  /** user | assistant; system | developer on Responses-to-Responses */
  readonly Role: string;
  readonly Parts: readonly Part[];
}

/** A function the model may call. Ported from internal/gateway/ir.go:Tool. */
export interface Tool {
  readonly Name: string;
  readonly Description: string;
  /** JSON schema of the arguments */
  readonly Schema: unknown;
  /** the client asked for its arguments held to the schema */
  readonly Strict: boolean;
  /** a tool the client marked defer_loading */
  readonly Deferred: boolean;
}

/** A tool as a Responses client knows it. Ported from internal/gateway/ir.go:nsTool. */
export interface NsTool {
  readonly Namespace: string;
  readonly Name: string;
  readonly Search: boolean;
  readonly Custom: boolean;
}

/** Structured output the client asked for. Reconstructed from the fields read in ir.go/chat.go/anthropic.go/gemini.go (format.go is outside the reference snapshot). */
export interface Format {
  readonly Type: string;
  readonly Name: string;
  readonly Schema: unknown;
  /** the format was told in the system prompt instead */
  readonly told: boolean;
}

/** One call to a model, whichever API it arrived in. Ported from internal/gateway/ir.go:Request. */
export interface Request {
  /** Opaque gateway-internal cache marks; subscription code is intentionally not ported. */
  readonly clientCache?: unknown;
  readonly cacheTTL: string;
  readonly askedTTL: string;
  readonly bareTTL: boolean;
  readonly pickedTTL: string;
  readonly leanPrompt: boolean;
  readonly appendPrompt: boolean;
  readonly envElsewhere: boolean;
  readonly envInTurns: boolean;
  readonly envDir: string;
  readonly envUnknown: boolean;
  readonly remoteCaller: boolean;
  readonly instructionsKept: boolean;
  /** Opaque gateway-internal branch; subscription code is intentionally not ported. */
  readonly branch?: unknown;
  /** Opaque gateway-internal hook; subscription code is intentionally not ported. */
  readonly runTold?: unknown;
  readonly told: boolean;
  readonly replayed: boolean;
  readonly interactive: boolean;
  readonly tuiRefused: boolean;
  readonly unpasted: boolean;
  readonly hourMarks: boolean;
  readonly videoOff: boolean;
  readonly audioOn: boolean;
  readonly signer: string;
  readonly draws: boolean;
  readonly hideThoughts: boolean;
  readonly strictSaid: boolean;
  readonly openCodeOut: number;
  readonly subagent: boolean;
  readonly systemParts: readonly string[];
  readonly systemRaw: readonly unknown[];

  readonly Model: string;
  readonly System: string;
  readonly Messages: readonly Message[];
  readonly Tools: readonly Tool[];
  /** "" | auto | none | required | name:<tool> */
  readonly ToolChoice: string;
  readonly MaxTokens: number;
  readonly Temp: number | undefined;
  readonly TopP: number | undefined;
  readonly Stop: readonly string[];
  readonly Stream: boolean;
  /** low | medium | high | xhigh | max, when the client asked */
  readonly Effort: string;
  /** the client asked for visible reasoning */
  readonly Thinking: boolean;
  /** the client turned reasoning off */
  readonly ThinkOff: boolean;
  readonly Parallel: boolean | undefined;
  readonly WebSearch: boolean;
  readonly GoogleTools: readonly unknown[];
  readonly Advisor: string;
  readonly WebAccess: unknown;
  readonly Fast: boolean;
  readonly Ultrafast: boolean;
  readonly Tier: string;
  readonly OwnTier: boolean;
  readonly OwnEffort: boolean;
  readonly CacheKey: string;
  readonly Include: readonly string[];
  readonly ClientMetadata: unknown;
  readonly Text: unknown;
  readonly AccessPrograms: unknown;
  readonly Metadata: unknown;
  readonly ImageConfig: unknown;
  readonly GenConfig: Readonly<Record<string, unknown>> | undefined;
  readonly Safeguards: unknown;
  readonly SafeguardBeta: string;
  readonly Format: Format | undefined;
  readonly FormatTold: boolean;
  readonly GeminiCompat: boolean;
  readonly googleRefused: boolean;
  readonly OffLevel: string;
  readonly Resume: boolean;
  readonly LastIsTurn: boolean;
  readonly Namespaced: Readonly<Record<string, NsTool>> | undefined;
  readonly LoadedInPlace: boolean;
  readonly CR: boolean;
  readonly Free: Readonly<Record<string, readonly (readonly string[])[]>> | undefined;
}

/** Go zero values of Request, before a reader fills it. Ported from internal/gateway/ir.go:Request. */
export function newRequest(): Request {
  return {
    cacheTTL: "", askedTTL: "", bareTTL: false, pickedTTL: "", leanPrompt: false,
    appendPrompt: false, envElsewhere: false, envInTurns: false, envDir: "", envUnknown: false,
    remoteCaller: false, instructionsKept: false, told: false, replayed: false, interactive: false,
    tuiRefused: false, unpasted: false, hourMarks: false, videoOff: false, audioOn: false,
    signer: "", draws: false, hideThoughts: false, strictSaid: false, openCodeOut: 0, subagent: false,
    systemParts: [], systemRaw: [], Model: "", System: "", Messages: [], Tools: [], ToolChoice: "",
    MaxTokens: 0, Temp: undefined, TopP: undefined, Stop: [], Stream: false, Effort: "", Thinking: false,
    ThinkOff: false, Parallel: undefined, WebSearch: false, GoogleTools: [], Advisor: "",
    WebAccess: undefined, Fast: false, Ultrafast: false, Tier: "", OwnTier: false, OwnEffort: false,
    CacheKey: "", Include: [], ClientMetadata: undefined, Text: undefined, AccessPrograms: undefined,
    Metadata: undefined, ImageConfig: undefined, GenConfig: undefined, Safeguards: undefined,
    SafeguardBeta: "", Format: undefined, FormatTold: false, GeminiCompat: false, googleRefused: false,
    OffLevel: "", Resume: false, LastIsTurn: false, Namespaced: undefined, LoadedInPlace: false,
    CR: false, Free: undefined,
  };
}

/** What a streamed event carries. Ported from internal/gateway/ir.go:EventKind. */
export type EventKind = number;
/** MsgID, Model, Usage (input side). Ported from internal/gateway/ir.go:KStart. */
export const KStart: EventKind = 0;
/** Text. Ported from internal/gateway/ir.go:KText. */
export const KText: EventKind = 1;
/** Text (reasoning). Ported from internal/gateway/ir.go:KThink. */
export const KThink: EventKind = 2;
/** Text (thinking signature). Ported from internal/gateway/ir.go:KSig. */
export const KSig: EventKind = 3;
/** ID, Name. Ported from internal/gateway/ir.go:KToolStart. */
export const KToolStart: EventKind = 4;
/** Text (partial JSON of the arguments). Ported from internal/gateway/ir.go:KToolArgs. */
export const KToolArgs: EventKind = 5;
/** Stop. Ported from internal/gateway/ir.go:KStop. */
export const KStop: EventKind = 6;
/** Usage. Ported from internal/gateway/ir.go:KUsage. */
export const KUsage: EventKind = 7;
/** Text. Ported from internal/gateway/ir.go:KError. */
export const KError: EventKind = 8;
/** Text (query), Hits. Ported from internal/gateway/ir.go:KSearch. */
export const KSearch: EventKind = 9;
/** Name (media type), Text (base64). Ported from internal/gateway/ir.go:KImage. */
export const KImage: EventKind = 10;
/** A new block of reasoning begins. Ported from internal/gateway/ir.go:KThinkStart. */
export const KThinkStart: EventKind = 11;
/** Text is reasoning sealed whole. Ported from internal/gateway/ir.go:KSealed. */
export const KSealed: EventKind = 12;
/** Text is Gemini's thoughtSignature on the text before it. Ported from internal/gateway/ir.go:KTextSig. */
export const KTextSig: EventKind = 13;
/** A keepalive. Ported from internal/gateway/ir.go:KAlive. */
export const KAlive: EventKind = 14;
/** Claude Code's advisor run by magpie. Ported from internal/gateway/ir.go:KAdvice. */
export const KAdvice: EventKind = 15;

/** One thing a streaming reply said. Ported from internal/gateway/ir.go:Event. */
export interface Event {
  readonly Kind: EventKind;
  /** upstream HTTP status for KError, when known */
  readonly Status: number;
  readonly Text: string;
  readonly ID: string;
  readonly Name: string;
  readonly MsgID: string;
  readonly Model: string;
  /** stop | length | tool | filter */
  readonly Stop: string;
  readonly AnthropicStop: string;
  readonly StopSequence: string | undefined;
  /** source error or safety-filter code */
  readonly Code: string;
  readonly RequestID: string;
  readonly Usage: Usage;
  readonly Hits: readonly Hit[];
  readonly SafeguardResults: unknown;
  readonly StopDetails: unknown;
  /** estimated_tokens on an empty thinking_delta */
  readonly Estimated: number | undefined;
  /** for KError, how long the vendor said to wait, in milliseconds */
  readonly Wait: number;
  /** for KError, when the limit renews, in milliseconds */
  readonly Resets: number;
  /** for KError, the vendor's own error */
  readonly Said: unknown;
}

/** Go zero values of Event. Ported from internal/gateway/ir.go:Event. */
export function newEvent(kind: EventKind): Event {
  return {
    Kind: kind, Status: 0, Text: "", ID: "", Name: "", MsgID: "", Model: "", Stop: "",
    AnthropicStop: "", StopSequence: undefined, Code: "", RequestID: "", Usage: newUsage(),
    Hits: [], SafeguardResults: undefined, StopDetails: undefined, Estimated: undefined,
    Wait: 0, Resets: 0, Said: undefined,
  };
}

/** Token counts. Ported from internal/gateway/ir.go:Usage. */
export interface Usage {
  readonly Input: number;
  readonly Output: number;
  readonly CacheRead: number;
  readonly CacheWrite: number;
  readonly CacheWrite1h: number;
  readonly cacheCreationReported: boolean;
  readonly cacheCreationHasCounts: boolean;
  readonly cacheUnknown: boolean;
  readonly searches: number;
  readonly restart: boolean;
  readonly Reasoning: number;
  readonly Served: string;
  readonly Upstream: string;
  readonly Counted: string;
  readonly RequestID: string;
  readonly ResponseID: string;
  readonly ErrType: string;
  readonly Stop: string;
  readonly Tier: string;
  readonly Deferred: Usage | undefined;
  readonly Estimated: Usage | undefined;
  readonly Credits: number | undefined;
  readonly advised: AdvisedUse | undefined;
}

/** Advisor calls one reply reported. Ported from internal/gateway/ir.go:advisedUse. */
export interface AdvisedUse {
  /** magpie's id of the advisor model the request named */
  readonly model: string;
  readonly calls: readonly AdvisorCall[];
}

/** One advisor_message iteration. Ported from internal/gateway/ir.go:advisorCall. */
export interface AdvisorCall {
  readonly served: string;
  readonly use: Usage;
}

/** Go zero values of Usage. Ported from internal/gateway/ir.go:Usage. */
export function newUsage(): Usage {
  return {
    Input: 0, Output: 0, CacheRead: 0, CacheWrite: 0, CacheWrite1h: 0,
    cacheCreationReported: false, cacheCreationHasCounts: false, cacheUnknown: false,
    searches: 0, restart: false, Reasoning: 0, Served: "", Upstream: "", Counted: "",
    RequestID: "", ResponseID: "", ErrType: "", Stop: "", Tier: "",
    Deferred: undefined, Estimated: undefined, Credits: undefined, advised: undefined,
  };
}

/** A whole reply, for non-streaming clients. Ported from internal/gateway/ir.go:Result. */
export interface Result {
  readonly ID: string;
  readonly Model: string;
  readonly Parts: readonly Part[];
  readonly Stop: string;
  readonly AnthropicStop: string;
  readonly StopSequence: string | undefined;
  readonly Usage: Usage;
  readonly SafeguardResults: unknown;
  readonly StopDetails: unknown;
}

/** Go zero values of Result. Ported from internal/gateway/ir.go:Result. */
export function newResult(): Result {
  return {
    ID: "", Model: "", Parts: [], Stop: "", AnthropicStop: "", StopSequence: undefined,
    Usage: newUsage(), SafeguardResults: undefined, StopDetails: undefined,
  };
}

/** An SSE frame sink, injected in place of Go's *sseWriter (which owns the HTTP response). */
export interface SseWriter {
  /** Write a named SSE event. */
  event(name: string, data: string): void;
  /** Write an SSE comment, used as a keepalive. */
  comment(text: string): void;
  /** Signal the start of a stream, where the wire needs a handshake. */
  begin(): void;
}

/** Environment ports injected into the pure protocol functions (no globals, no direct I/O). */
export interface GatewayPorts {
  /** Wall clock, standing in for time.Now()/time.Since(). */
  now(): number;
  /** A fresh id, standing in for internal/gateway/anthropic.go:newID. */
  newID(): string;
  /** Diagnostic log sink, standing in for log.Printf. */
  log(message: string): void;
}
