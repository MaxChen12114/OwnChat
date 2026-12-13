/**
 * Events out as an OpenAI Chat Completions SSE stream. The encoder is fed events by the caller
 * and writes frames through the injected SseWriter, so no socket or response object is touched.
 * Port of the chatEncoder section of internal/gateway/chat.go.
 * @module services/gateway/chat-encode
 */

import {
  KError, KStart, KText, KTextSig, KThink, KToolArgs, KToolStart,
  newEvent, type Event, type GatewayPorts, type SseWriter, type Result,
} from "./ir.ts";
import { Collector, jsonText, isRecord } from "./ir-core.ts";
import { textSigDetail } from "./wire.ts";
import { usageChat } from "./chat-usage.ts";
import { renderChat, stopToChat } from "./chat-body.ts";

/** Encode events as Chat Completions chunks. Ported from internal/gateway/chat.go:chatEncoder. */
export class ChatEncoder {
  private model: string;
  private id = "";
  private created = 0;
  private started = false;
  private tool = -1;
  private sigs = 0;
  private col = new Collector();

  /** Create an encoder writing to an injected SSE sink. */
  // Field assignments, not parameter properties: Node strip-only mode rejects them.
  private readonly w: SseWriter;
  private readonly ports: GatewayPorts;

  constructor(w: SseWriter, ports: GatewayPorts, model: string) {
    this.w = w;
    this.ports = ports;
    this.model = model;
  }

  /** Write one chunk. Ported from internal/gateway/chat.go:chatEncoder.chunk. */
  private chunk(delta: Readonly<Record<string, unknown>> | undefined, finish: unknown, usage: unknown): void {
    const choices: unknown[] = [];
    if (delta !== undefined || finish !== undefined) {
      choices.push({ index: 0, delta: delta === undefined ? {} : delta, finish_reason: finish === undefined ? null : finish });
    }
    this.w.event("", jsonText({
      id: this.id, object: "chat.completion.chunk", created: this.created,
      model: this.model, choices, usage: usage === undefined ? null : usage,
    }));
  }

  /** Open the stream. Ported from internal/gateway/chat.go:chatEncoder.start. */
  private start(ev: Event): void {
    if (this.started) return;
    this.started = true;
    this.tool = -1;
    this.id = ev.MsgID;
    this.created = Math.floor(this.ports.now() / 1000);
    if (this.id === "") this.id = "chatcmpl-" + this.ports.newID();
    if (!this.id.startsWith("chatcmpl-")) this.id = "chatcmpl-" + this.id;
    if (ev.Model !== "") this.model = ev.Model;
    this.chunk({ role: "assistant", content: "" }, undefined, undefined);
  }

  /** Encode one event. Ported from internal/gateway/chat.go:chatEncoder.event. */
  event(ev: Event): void {
    if (ev.Kind !== KStart && !this.started) this.start({ ...ev, Kind: KStart, Text: "", MsgID: "", Model: "" });
    switch (ev.Kind) {
      case KStart:
        this.start(ev);
        break;
      case KText:
        if (ev.Text !== "") this.chunk({ content: ev.Text }, undefined, undefined);
        break;
      case KThink:
        if (ev.Text !== "") this.chunk({ reasoning_content: ev.Text }, undefined, undefined);
        break;
      case KTextSig:
        if (ev.Text !== "") {
          this.chunk({ reasoning_details: [textSigDetail(ev.Text, this.sigs)] }, undefined, undefined);
          this.sigs++;
        }
        break;
      case KToolStart: {
        this.tool++;
        let id = ev.ID;
        if (id === "") id = "call_" + this.ports.newID();
        this.chunk({ tool_calls: [{ index: this.tool, id, type: "function", function: { name: ev.Name, arguments: "" } }] }, undefined, undefined);
        break;
      }
      case KToolArgs:
        if (this.tool >= 0 && ev.Text !== "") {
          this.chunk({ tool_calls: [{ index: this.tool, function: { arguments: ev.Text } }] }, undefined, undefined);
        }
        break;
      case KError: {
        let typ = "api_error";
        if (ev.Status === 413 && ev.Code !== "context_length_exceeded") typ = "request_too_large";
        const failed: Record<string, unknown> = { message: ev.Text, type: typ };
        if (ev.Code !== "") failed.code = ev.Code;
        if (!isNil(ev.Said)) {
          const said: unknown = ev.Said;
          if (typeof said === "string") {
            const parsed: unknown = JSON.parse(said);
            const body: Readonly<Record<string, unknown>> = isRecord(parsed) ? parsed : {};
            const inner: Readonly<Record<string, unknown>> = isRecord(body.error) ? body.error : {};
            if (typeof inner.code === "string") failed.code = inner.code;
            if (typeof inner.param === "string") failed.param = inner.param;
          }
        }
        if (ev.Resets !== 0) failed["Retry-After"] = Math.max(0, Math.ceil((ev.Resets - this.ports.now()) / 1000));
        this.w.event("", jsonText({ error: failed }));
        break;
      }
    }
    this.col.add(ev);
  }

  /** A keepalive comment, as OpenAI-compatible servers send one. Ported from internal/gateway/chat.go:chatEncoder.keepalive. */
  keepalive(): void {
    this.w.comment("keepalive");
  }

  /** Close the stream. Ported from internal/gateway/chat.go:chatEncoder.finish. */
  finish(): void {
    if (!this.started) this.start(newEvent(KStart));
    const res = this.col.finish();
    this.chunk(undefined, stopToChat(res.Stop), undefined);
    this.chunk(undefined, undefined, usageChat(res.Usage));
    this.w.event("", "[DONE]");
  }

  /** Render the same reply without streaming. Ported from internal/gateway/chat.go:renderChat. */
  render(res: Result): string {
    return renderChat(res, this.model, this.ports);
  }
}

/** Whether a raw JSON value is null or absent. */
function isNil(v: unknown): boolean {
  return v === undefined || v === null || v === "null";
}
