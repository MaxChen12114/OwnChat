/**
 * Protocol relay: the difference between "the client speaks OpenAI Chat" and "the upstream speaks
 * something else", filled in with the pieces that already exist.
 *
 * Nothing here parses a protocol of its own. Requests go Chat body → parseChat → IR → the
 * Anthropic/Gemini body builder; replies go upstream SSE → the Anthropic/Gemini decoder → IR event
 * → ChatEncoder → OpenAI Chat SSE. This file only owns the plumbing between those two halves:
 * which builder to call, how an SSE frame is read, and how an encoder's SseWriter becomes text.
 *
 * Used exclusively when `provider.wire !== "chat"`. The Chat wire keeps the Worker's original
 * byte-for-byte passthrough and never runs any of this (zero CPU, the red line for the free plan).
 * @module services/gateway/relay
 */

import { parseChat } from "./chat.ts";
import { anthropicBody } from "./anthropic-body.ts";
import { AnthropicDecoder } from "./anthropic-decode.ts";
import { ChatEncoder } from "./chat-encode.ts";
import { buildGemini } from "./gemini-body.ts";
import { GeminiDecoder } from "./gemini-decode.ts";
import { Collector, jsonText } from "./ir-core.ts";
import type { Event, GatewayPorts, Result, SseWriter } from "./ir.ts";

/** The two non-Chat wires this relay knows how to speak. */
export type RelayWire = "anthropic" | "gemini";

/**
 * The data payload of one SSE line, or undefined when the line is not a data field.
 *
 * Loose on purpose: `data:` and `data: ` both occur in the wild (the SSE spec says one optional
 * space, real servers differ), and Anthropic also writes `event:` / `id:` lines that a decoder
 * must never see. A line that doesn't start with `data:` is skipped by the caller.
 */
function dataOf(line: string): string | undefined {
  const raw = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (!raw.startsWith("data:")) return undefined;
  const rest = raw.slice(5);
  return rest.startsWith(" ") ? rest.slice(1) : rest;
}

/**
 * An SseWriter that collects frames as text instead of writing to a socket.
 *
 * ChatEncoder only calls `event("", json)` (OpenAI Chat chunks carry no event name) and, through
 * keepalive, `comment()`. The name branch is kept because SseWriter is the shared interface and
 * another encoder may one day use it.
 */
class SseText implements SseWriter {
  private out = "";

  event(name: string, data: string): void {
    if (name !== "") this.out += "event: " + name + "\n";
    // A data value may hold newlines; every line of it needs its own data: field, and SSE readers
    // join them back with "\n". JSON frames are single-line, so this is insurance, not the norm.
    for (const line of data.split("\n")) this.out += "data: " + line + "\n";
    this.out += "\n";
  }

  comment(text: string): void {
    this.out += ": " + text + "\n\n";
  }

  begin(): void {}

  /** Take everything written since the last call. */
  take(): string {
    const s = this.out;
    this.out = "";
    return s;
  }
}

/** The decoder half of one wire: same `decode(data, emit, ports)` shape on both. */
interface WireDecoder {
  decode(data: string, emit: (ev: Event) => void, ports: GatewayPorts): void;
}

/** Pick the decoder for a wire. */
function decoderFor(wire: RelayWire): WireDecoder {
  return wire === "anthropic" ? new AnthropicDecoder() : new GeminiDecoder();
}

/**
 * ① Request side: an OpenAI Chat body as the body the upstream protocol expects.
 *
 * `host` is Anthropic's cache/effort hint (api.anthropic.com, or a proxy's host); Gemini's builder
 * has no host parameter, so it is unused there. `replay` is false: thinking blocks in the history
 * are only replayed when the upstream itself signed them, and a Chat client's reasoning_content
 * carries no Anthropic signature.
 */
export function buildUpstreamBody(
  wire: RelayWire,
  chatBody: string,
  model: string,
  host: string,
  ports: GatewayPorts,
): string {
  const r = parseChat(chatBody);
  if (wire === "anthropic") return anthropicBody(r, model, host, false, ports);
  return buildGemini(r, model);
}

/**
 * Feed one SSE data payload through a decoder → encoder pair, tolerating a malformed frame.
 *
 * A line the decoder cannot read is skipped and logged rather than thrown: one broken keepalive
 * or a proxy's stray comment must not take down a whole reply. Errors the protocol itself reports
 * (`type:"error"`) arrive as KError events and reach the client as a Chat error frame.
 */
function feedFrame(
  decoder: WireDecoder,
  encoder: ChatEncoder,
  data: string,
  ports: GatewayPorts,
): void {
  try {
    decoder.decode(data, (ev) => encoder.event(ev), ports);
  } catch (e) {
    ports.log("relay: skipped unreadable SSE frame: " + String(e));
  }
}

/** ② Response side, whole text: upstream SSE text → OpenAI Chat SSE text. */
export function translateSseText(
  wire: RelayWire,
  rawSseText: string,
  model: string,
  ports: GatewayPorts,
): string {
  const writer = new SseText();
  const encoder = new ChatEncoder(writer, ports, model);
  const decoder = decoderFor(wire);
  for (const line of rawSseText.split("\n")) {
    const data = dataOf(line);
    if (data === undefined) continue;
    feedFrame(decoder, encoder, data, ports);
  }
  encoder.finish();
  return writer.take();
}

/**
 * ② Response side, streaming: upstream SSE bytes → OpenAI Chat SSE bytes.
 *
 * The buffer work is the part that matters: a chunk boundary can cut a UTF-8 sequence (the
 * TextDecoder's stream:true mode holds the partial sequence) or a line (the buffer keeps it until
 * its newline arrives). `event:` / `id:` / comment lines are dropped here — both decoders read
 * data payloads only.
 *
 * An upstream read failure propagates as a stream error: the response status has long been sent,
 * so the only honest signal left is a broken stream, not a 502 that never happened. A decoder or
 * encoder failure on a single frame is contained by feedFrame; a failure in finish() is written
 * as one Chat error frame so the client sees why the reply stopped.
 */
export function relayResponseStream(
  upstream: ReadableStream<Uint8Array>,
  wire: RelayWire,
  model: string,
  ports: GatewayPorts,
): ReadableStream<Uint8Array> {
  const text = new TextDecoder();
  const bytes = new TextEncoder();
  const writer = new SseText();
  const encoder = new ChatEncoder(writer, ports, model);
  const decoder = decoderFor(wire);
  let buf = "";
  // A whole-body fallback: some Gemini-compatible proxies ignore alt=sse and answer with one JSON
  // document. Until the first data: line is seen this mirrors the raw text; a normal stream drops
  // it at the first data frame, so the cost is bounded by what the upstream actually sent.
  let raw = "";
  let sawData = false;

  /** Take complete lines out of the buffer and feed them. */
  const drain = (controller: TransformStreamDefaultController<Uint8Array>): void => {
    for (;;) {
      const at = buf.indexOf("\n");
      if (at < 0) return;
      const line = buf.slice(0, at);
      buf = buf.slice(at + 1);
      const data = dataOf(line);
      if (data === undefined) continue;
      sawData = true;
      raw = "";
      feedFrame(decoder, encoder, data, ports);
    }
  };

  /** Flush encoder output to the consumer. */
  const emit = (controller: TransformStreamDefaultController<Uint8Array>): void => {
    const out = writer.take();
    if (out !== "") controller.enqueue(bytes.encode(out));
  };

  return upstream.pipeThrough(
    new TransformStream<Uint8Array, Uint8Array>({
      transform(chunk, controller) {
        const piece = text.decode(chunk, { stream: true });
        buf += piece;
        if (!sawData) raw += piece;
        drain(controller);
        emit(controller);
      },
      flush(controller) {
        buf += text.decode();
        if (buf !== "") {
          const data = dataOf(buf);
          if (data !== undefined) {
            sawData = true;
            feedFrame(decoder, encoder, data, ports);
          }
          buf = "";
        }
        if (!sawData && raw.trim() !== "") {
          // One JSON body instead of SSE: both decoders (Gemini natively, Anthropic via its
          // event shapes) get the whole text as a single payload; a body neither can read is
          // simply no events, and finish() still closes the Chat stream.
          feedFrame(decoder, encoder, raw, ports);
          raw = "";
        }
        try {
          encoder.finish();
        } catch (e) {
          ports.log("relay: finish failed: " + String(e));
          writer.event("", jsonText({
            error: { message: "relay could not finish the stream: " + String(e), type: "api_error" },
          }));
        }
        emit(controller);
      },
    }),
  );
}

/**
 * ③ The reply as an IR Result, for a non-streaming caller.
 *
 * Anthropic's non-stream entry point is avoided on purpose: the relay always asks that upstream
 * for a stream (same endpoint, same price) and reads it with the proven decoder, instead of
 * writing a second reader for the whole-message JSON shape.
 */
export function decodeSseToResult(
  wire: RelayWire,
  rawSseText: string,
  ports: GatewayPorts,
): Result {
  const decoder = decoderFor(wire);
  const col = new Collector();
  for (const line of rawSseText.split("\n")) {
    const data = dataOf(line);
    if (data === undefined) continue;
    try {
      decoder.decode(data, (ev) => col.add(ev), ports);
    } catch (e) {
      ports.log("relay: skipped unreadable SSE frame: " + String(e));
    }
  }
  return col.finish();
}
