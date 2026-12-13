/**
 * Events out as an Anthropic Messages SSE stream, plus the non-streaming render. The encoder
 * writes through an injected SseWriter and keeps a collector to know what the reply contained.
 * Port of the tail of internal/gateway/anthropic.go.
 * @module services/gateway/anthropic-encode
 */

import {
  KAdvice, KAlive, KError, KImage, KSearch, KSealed, KSig, KStart, KStop, KText, KTextSig,
  KThink, KThinkStart, KToolArgs, KToolStart, KUsage, newEvent, type Event, type GatewayPorts,
  type Hit, type Result, type SseWriter,
} from "./ir.ts";
import { argsOf, Collector, isNil, jsonText, str } from "./ir-core.ts";
import { anthropicID, anthropicOutID } from "./anthropic-ids.ts";
import { anthropicStop, stopToAnthropic, toAnthropicUsage } from "./anthropic-decode.ts";

/** advisorTool as the encoder writes it. Ported from internal/gateway/anthropic.go:advisorTool's call sites. */
const advisorTool = "advisor_20260301";

/** A web_search_tool_result block of the pages a search found. Ported from internal/gateway/anthropic.go:searchResultBlock. */
export function searchResultBlock(id: string, hits: readonly Hit[]): Readonly<Record<string, unknown>> {
  const results: Record<string, unknown>[] = [];
  for (const h of hits) {
    results.push({
      type: "web_search_result", title: h.title, url: h.url,
      encrypted_content: "", page_age: h.page_age !== undefined && h.page_age !== "" ? h.page_age : undefined,
    });
  }
  return { type: "web_search_tool_result", tool_use_id: id, content: results };
}

/** An advisor's result block. Reconstructed from adviceBlock's call site in anthropic.go. */
export function adviceBlock(id: string, text: string, code: string): Readonly<Record<string, unknown>> {
  return {
    type: code !== "" ? "advisor_tool_result_error" : "advisor_tool_result",
    tool_use_id: id, content: text, error_code: code === "" ? undefined : code,
  };
}

/** A minimal citation cutter, standing in for citer (outside the reference snapshot). */
export class Citer {
  private hits: readonly Hit[] = [];
  private pending = "";

  /** Whether a search was seen. */
  on(): boolean {
    return this.hits.length > 0;
  }

  /** Feed text, giving complete lines to say. */
  feed(text: string, say: (text: string, cites: readonly Record<string, unknown>[], tail: boolean) => void): void {
    this.pending += text;
    for (;;) {
      const i = this.pending.indexOf("\n");
      if (i < 0) break;
      const line = this.pending.slice(0, i);
      this.pending = this.pending.slice(i + 1);
      say(line, [], false);
    }
  }

  /** Say the text left over. */
  flush(say: (text: string, cites: readonly Record<string, unknown>[], tail: boolean) => void): void {
    if (this.pending === "") return;
    const t = this.pending;
    this.pending = "";
    say(t, [], true);
  }

  /** Add the hits of a search. */
  addHits(hits: readonly Hit[]): void {
    this.hits = [...this.hits, ...hits];
  }
}

/** Texts of text parts after a search as cited blocks. Ported from internal/gateway/anthropic.go:citedBlocks. */
export function citedBlocks(c: Citer, text: string): Record<string, unknown>[] {
  const blocks: Record<string, unknown>[] = [];
  let open: Record<string, unknown> | undefined;
  let cited = false;
  const say = (t: string, cites: readonly Record<string, unknown>[], tail: boolean): void => {
    if (cites.length > 0) {
      open = { type: "text", text: t, citations: [...cites] };
      blocks.push(open);
      cited = true;
      return;
    }
    if ((tail && open !== undefined) || (open !== undefined && !cited)) {
      const prev = open;
      open = { ...prev, text: str(prev.text) + t };
      blocks[blocks.length - 1] = open;
      return;
    }
    open = { type: "text", text: t };
    blocks.push(open);
    cited = false;
  };
  c.feed(text, say);
  c.flush(say);
  return blocks;
}

/** Encode events as an Anthropic Messages stream. Ported from internal/gateway/anthropic.go:anthropicEncoder. */
export class AnthropicEncoder {
  private id = "";
  private started = false;
  private index = 0;
  private open: string = "";
  private args = false;
  private fresh = false;
  private pinged = 0;
  private col = new Collector();
  private cite = new Citer();
  private cited = false;

  /** Create an encoder writing to an injected SSE sink. */
  // Field assignments, not parameter properties: Node strip-only mode rejects them.
  private readonly w: SseWriter;
  private readonly ports: GatewayPorts;
  private model: string;

  constructor(w: SseWriter, ports: GatewayPorts, model: string) {
    this.w = w;
    this.ports = ports;
    this.model = model;
  }

  /** Open the stream. Ported from internal/gateway/anthropic.go:anthropicEncoder.start. */
  private start(ev: Event): void {
    if (this.started) return;
    this.started = true;
    this.id = anthropicID(ev.MsgID, this.ports.newID);
    const model = ev.Model !== "" ? ev.Model : this.model;
    this.w.event("message_start", jsonText({
      type: "message_start",
      message: {
        id: this.id, type: "message", role: "assistant", model, content: [],
        stop_reason: null, stop_sequence: null, usage: toAnthropicUsage(ev.Usage),
      },
    }));
  }

  /** Close the open content block. Ported from internal/gateway/anthropic.go:anthropicEncoder.close. */
  private close(): void {
    if (this.open === "") return;
    if (this.open === "tool_call" && !this.args) {
      this.w.event("content_block_delta", jsonText({
        type: "content_block_delta", index: this.index,
        delta: { type: "input_json_delta", partial_json: "{}" },
      }));
    }
    this.w.event("content_block_stop", jsonText({ type: "content_block_stop", index: this.index }));
    this.index++;
    this.open = "";
  }

  /** Open a content block. Ported from internal/gateway/anthropic.go:anthropicEncoder.openBlock. */
  private openBlock(k: string, block: Record<string, unknown>): void {
    if (this.open === k && k !== "tool_call") return;
    this.close();
    this.args = false;
    this.fresh = false;
    const type = k === "text" ? "text" : k === "thinking" ? "thinking" : "tool_use";
    this.w.event("content_block_start", jsonText({
      type: "content_block_start", index: this.index,
      content_block: { ...block, type },
    }));
    this.open = k;
  }

  /** Make the open block a thinking block. Ported from internal/gateway/anthropic.go:anthropicEncoder.thinking. */
  private thinking(): void {
    if (this.fresh) {
      this.close();
      this.fresh = false;
    }
    this.openBlock("thinking", { thinking: "", signature: "" });
  }

  /** Write a delta. Ported from internal/gateway/anthropic.go:anthropicEncoder.delta. */
  private delta(d: Record<string, unknown>): void {
    this.w.event("content_block_delta", jsonText({ type: "content_block_delta", index: this.index, delta: d }));
  }

  /** Say one line of text after a search. Ported from internal/gateway/anthropic.go:anthropicEncoder.sayCited. */
  private sayCited(textValue: string, cites: readonly Record<string, unknown>[], tail: boolean): void {
    if (cites.length > 0) {
      this.close();
      this.openBlock("text", { text: "" });
      this.cited = true;
      for (const c of cites) this.delta({ type: "citations_delta", citation: c });
    } else if (!(tail && this.open === "text")) {
      if (this.cited) this.close();
      this.openBlock("text", { text: "" });
      this.cited = false;
    }
    this.delta({ type: "text_delta", text: textValue });
  }

  /** Encode one event. Ported from internal/gateway/anthropic.go:anthropicEncoder.event. */
  event(ev: Event): void {
    if (ev.Kind !== KStart && !this.started) this.start(newEvent(KStart));
    if (!(ev.Kind === KText || ev.Kind === KUsage || ev.Kind === KStart || ev.Kind === KTextSig || ev.Kind === KStop || ev.Kind === KAlive)) {
      this.cite.flush((t, cites, tail) => this.sayCited(t, cites, tail));
    }
    switch (ev.Kind) {
      case KStart:
        this.start(ev);
        break;
      case KText:
        if (ev.Text === "") return;
        if (this.cite.on()) {
          this.cite.feed(ev.Text, (t, cites, tail) => this.sayCited(t, cites, tail));
          break;
        }
        this.openBlock("text", { text: "" });
        this.delta({ type: "text_delta", text: ev.Text });
        break;
      case KThinkStart:
        this.fresh = true;
        this.col.add(ev);
        return;
      case KThink:
        if (ev.Text === "") {
          if (ev.Estimated === undefined) return;
          this.thinking();
          this.delta({ type: "thinking_delta", thinking: "", estimated_tokens: ev.Estimated });
          return;
        }
        this.thinking();
        {
          const d: Record<string, unknown> = { type: "thinking_delta", thinking: ev.Text };
          if (ev.Estimated !== undefined) d.estimated_tokens = ev.Estimated;
          this.delta(d);
        }
        break;
      case KSig:
        if (this.open === "thinking" || this.fresh) {
          this.thinking();
          this.delta({ type: "signature_delta", signature: ev.Text });
        }
        break;
      case KSealed:
        if (ev.Name === "anthropic") {
          this.close();
          this.fresh = false;
          this.w.event("content_block_start", jsonText({
            type: "content_block_start", index: this.index, content_block: ev.Text,
          }));
          this.w.event("content_block_stop", jsonText({ type: "content_block_stop", index: this.index }));
          this.index++;
        }
        break;
      case KToolStart: {
        let id = ev.ID;
        if (id === "") id = "toolu_" + this.ports.newID();
        this.openBlock("tool_call", { id: anthropicOutID(id), name: ev.Name, input: {} });
        break;
      }
      case KToolArgs:
        if (this.open === "tool_call" && ev.Text !== "") {
          this.args = true;
          this.delta({ type: "input_json_delta", partial_json: ev.Text });
        }
        break;
      case KSearch: {
        this.close();
        const id = "srvtoolu_" + this.ports.newID();
        this.w.event("content_block_start", jsonText({
          type: "content_block_start", index: this.index,
          content_block: { type: "server_tool_use", id, name: "web_search", input: {} },
        }));
        this.delta({ type: "input_json_delta", partial_json: jsonText({ query: ev.Text }) });
        this.w.event("content_block_stop", jsonText({ type: "content_block_stop", index: this.index }));
        this.index++;
        this.w.event("content_block_start", jsonText({
          type: "content_block_start", index: this.index, content_block: searchResultBlock(id, ev.Hits),
        }));
        this.cite.addHits(ev.Hits);
        this.w.event("content_block_stop", jsonText({ type: "content_block_stop", index: this.index }));
        this.index++;
        break;
      }
      case KAdvice: {
        this.close();
        this.w.event("content_block_start", jsonText({
          type: "content_block_start", index: this.index,
          content_block: { type: "server_tool_use", id: ev.ID, name: advisorTool, input: {} },
        }));
        this.delta({ type: "input_json_delta", partial_json: "" });
        this.w.event("content_block_stop", jsonText({ type: "content_block_stop", index: this.index }));
        this.index++;
        this.w.event("content_block_start", jsonText({
          type: "content_block_start", index: this.index, content_block: adviceBlock(ev.ID, ev.Text, ev.Code),
        }));
        this.w.event("content_block_stop", jsonText({ type: "content_block_stop", index: this.index }));
        this.index++;
        break;
      }
      case KError: {
        this.close();
        let typ = "api_error";
        if (ev.Status === 413 && ev.Code !== "context_length_exceeded") typ = "request_too_large";
        const failed: Record<string, unknown> = { type: typ, message: ev.Text };
        if (ev.Code !== "") failed.code = ev.Code;
        this.w.event("error", jsonText({ type: "error", error: failed }));
        break;
      }
    }
    this.col.add(ev);
  }

  /** A ping, or a comment before message_start. Ported from internal/gateway/anthropic.go:anthropicEncoder.keepalive. */
  keepalive(): void {
    const gap = 15000;
    if (!this.started || (this.pinged !== 0 && this.ports.now() - this.pinged < gap)) {
      this.w.comment("keepalive");
      return;
    }
    this.pinged = this.ports.now();
    this.w.event("ping", jsonText({ type: "ping" }));
  }

  /** Close the stream. Ported from internal/gateway/anthropic.go:anthropicEncoder.finish. */
  finish(): void {
    if (!this.started) this.start(newEvent(KStart));
    this.cite.flush((t, cites, tail) => this.sayCited(t, cites, tail));
    this.close();
    const res = this.col.finish();
    const ends = anthropicStop(res);
    const delta: Record<string, unknown> = { stop_reason: ends.stop, stop_sequence: ends.sequence };
    if (!isNil(res.SafeguardResults)) delta.safeguard_results = res.SafeguardResults;
    if (!isNil(res.StopDetails)) delta.stop_details = res.StopDetails;
    this.w.event("message_delta", jsonText({ type: "message_delta", delta, usage: toAnthropicUsage(res.Usage) }));
    this.w.event("message_stop", jsonText({ type: "message_stop" }));
  }
}

/** A Result in a non-streaming Messages reply. Ported from internal/gateway/anthropic.go:renderAnthropic. */
export function renderAnthropic(res: Result, model: string, ports: GatewayPorts): string {
  const content: unknown[] = [];
  const cite = new Citer();
  for (const p of res.Parts) {
    switch (p.Kind) {
      case "text":
        if (p.Text === "" && p.Signature !== "") continue;
        if (cite.on()) {
          content.push(...citedBlocks(cite, p.Text));
          continue;
        }
        content.push({ type: "text", text: p.Text });
        break;
      case "thinking":
        if (p.SealedBy === "anthropic" && !isNil(p.Sealed)) content.push(p.Sealed);
        else if (!(p.Text === "" && p.Signature === "")) content.push({ type: "thinking", thinking: p.Text, signature: p.Signature });
        break;
      case "tool_call": {
        let id = p.ID;
        if (id === "") id = "toolu_" + ports.newID();
        content.push({ type: "tool_use", id: anthropicOutID(id), name: p.Name, input: argsOf(p) });
        break;
      }
      case "web_search": {
        const id = "srvtoolu_" + ports.newID();
        content.push(
          { type: "server_tool_use", id, name: "web_search", input: { query: p.Text } },
          searchResultBlock(id, p.Hits),
        );
        cite.addHits(p.Hits);
        break;
      }
      case "advisor":
        content.push(
          { type: "server_tool_use", id: p.ID, name: advisorTool, input: {} },
          adviceBlock(p.ID, p.Text, p.Name),
        );
        break;
    }
  }
  const ends = anthropicStop(res);
  const reply: Record<string, unknown> = {
    id: anthropicID(res.ID, ports.newID), type: "message", role: "assistant",
    model: res.Model !== "" ? res.Model : model, content,
    stop_reason: ends.stop, stop_sequence: ends.sequence, usage: toAnthropicUsage(res.Usage),
  };
  if (!isNil(res.SafeguardResults)) reply.safeguard_results = res.SafeguardResults;
  if (!isNil(res.StopDetails)) reply.stop_details = res.StopDetails;
  return JSON.stringify(reply);
}
