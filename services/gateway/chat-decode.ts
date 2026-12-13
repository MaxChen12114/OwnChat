/**
 * The Chat Completions SSE decoder. Fragments of parallel tool calls are interleaved by index,
 * so an unfinished call is held until the reply ends and then given whole in index order.
 * Leading <think>/<thought> blocks in the text are read as reasoning. Port of the chatDecoder
 * section of internal/gateway/chat.go.
 * @module services/gateway/chat-decode
 */

import { KError, KStart, KStop, KText, KThink, KToolArgs, KToolStart, KUsage, newUsage, type Event, type GatewayPorts, type Usage } from "./ir.ts";
import { arr, event as makeEvent, isNil, isRecord, num, parseJson, str, type PromptCount } from "./ir-core.ts";
import { chatChoiceIndex, signedID } from "./wire.ts";
import { cUsageStreamed, readCUsage } from "./chat-usage.ts";
import { stopFromChat } from "./chat-body.ts";

/** White space a leading thinking block may come after. Ported from internal/gateway/chat.go:leadSpace. */
const leadSpace = " \t\r\n";

/** The tags a leading thinking block comes between. Ported from internal/gateway/chat.go:thoughtTags. */
const thoughtTags: Readonly<Record<string, string>> = { "<thought>": "</thought>", "<thinking>": "</thinking>", "<think>": "</think>" };

/** Whether a run of text is in Markdown code, across chunk boundaries. Ported from internal/gateway/chat.go:mdCode. */
export class MdCode {
  private span = 0;
  private fence = 0;
  private mid = false;

  /** Where close first occurs outside code, and how much of s is held back. Ported from internal/gateway/chat.go:mdCode.find. */
  find(s: string, close: string, last: boolean): { at: number; hold: number } {
    for (let j = 0; j < s.length;) {
      const c = s[j];
      if (c === "`") {
        let k = j;
        while (k < s.length && s[k] === "`") k++;
        if (k === s.length && !last) return { at: -1, hold: s.length - j };
        const n = k - j;
        if (this.fence > 0) {
          if (!this.mid && n >= this.fence) this.fence = 0;
        } else if (this.span > 0) {
          if (n === this.span) this.span = 0;
        } else if (!this.mid && n >= 3) {
          this.fence = n;
        } else {
          this.span = n;
        }
        this.mid = true;
        j = k;
      } else if (c === "\n") {
        this.span = 0;
        this.mid = false;
        j++;
      } else if (c === " " || c === "\t") {
        j++;
      } else if (c === "<" && this.span === 0 && this.fence === 0) {
        if (s.startsWith(close, j)) return { at: j, hold: 0 };
        if (!last && close.startsWith(s.slice(j))) return { at: -1, hold: s.length - j };
        this.mid = true;
        j++;
      } else {
        this.mid = true;
        j++;
      }
    }
    return { at: -1, hold: 0 };
  }
}

/** Whether a tool call's arguments so far are whole JSON. Ported from internal/gateway/chat.go:jsonWhole (outside the snapshot). */
export class JsonWhole {
  private depth = 0;
  private strings = false;
  private escaped = false;
  private saw = false;

  /** Feed one argument fragment; true when the arguments are whole JSON. */
  feed(s: string): boolean {
    this.saw = true;
    for (const c of s) {
      if (this.strings) {
        if (this.escaped) this.escaped = false;
        else if (c === "\\") this.escaped = true;
        else if (c === "\"") this.strings = false;
        continue;
      }
      if (c === "\"") this.strings = true;
      else if (c === "{" || c === "[") this.depth++;
      else if (c === "}" || c === "]") this.depth--;
    }
    if (this.depth < 0) return true;
    return this.depth === 0 && parseJson(s) !== undefined;
  }
}

/** t without a leading thinking block. Ported from internal/gateway/chat.go:afterThought. */
export function afterThought(t: string): string {
  const lead = t.replace(/^[ \t\r\n]+/, "");
  for (const open of Object.keys(thoughtTags)) {
    const end = thoughtTags[open];
    if (end === undefined || !lead.startsWith(open)) continue;
    const rest = lead.slice(open.length);
    const m = new MdCode();
    const found = m.find(rest, end, true);
    if (found.at >= 0) return rest.slice(found.at + end.length).trim();
    return t;
  }
  return t;
}

/** A tool call held until the reply ends. Ported from internal/gateway/chat.go:heldCall. */
interface HeldCall {
  index: number;
  id: string;
  sent: string;
  name: string;
  args: string;
}

/** A Chat Completions stream decoder. Ported from internal/gateway/chat.go:chatDecoder. */
export class ChatDecoder {
  private started = false;
  private tool = -1;
  private toolID = "";
  private toolName = "";
  private toolWhole = new JsonWhole();
  private toolDone = false;
  private held: HeldCall[] = [];
  private choice = "";
  private prompt: PromptCount = { prompt: 0, read: 0, write: 0 };
  private lead = "";
  private thought = false;
  private thoughtClose = "";
  private code = new MdCode();
  private past = false;
  private trim = false;

  /** Send a piece of text, reading a leading thinking tag. Ported from internal/gateway/chat.go:chatDecoder.text. */
  private text(s: string, emit: (ev: Event) => void): void {
    if (!this.past && !this.thought) {
      this.lead += s;
      const lead = this.lead.replace(/^[ \t\r\n]+/, "");
      let partial = false;
      for (const open of Object.keys(thoughtTags)) if (lead.length < open.length && open.startsWith(lead)) partial = true;
      if (partial) return;
      let open = "";
      for (const o of Object.keys(thoughtTags)) if (lead.startsWith(o)) open = o;
      if (open === "") {
        this.past = true;
        const whole = this.lead;
        this.lead = "";
        emit(makeEvent(KText, { Text: whole }));
        return;
      }
      const close = thoughtTags[open];
      this.lead = "";
      this.thought = true;
      this.thoughtClose = close === undefined ? "" : close;
      s = lead.slice(open.length);
    }
    const close = this.thoughtClose;
    if (this.thought) {
      s = this.lead + s;
      this.lead = "";
      const found = this.code.find(s, close, false);
      if (found.at >= 0) {
        if (found.at > 0) emit(makeEvent(KThink, { Text: s.slice(0, found.at) }));
        this.thought = false;
        this.past = true;
        this.trim = true;
        s = s.slice(found.at + close.length);
      } else {
        const t = s.slice(0, s.length - found.hold);
        if (t !== "") emit(makeEvent(KThink, { Text: t }));
        this.lead = s.slice(s.length - found.hold);
        return;
      }
    }
    if (this.trim) {
      const left = s.replace(/^[\r\n]+/, "");
      if (left !== "") this.trim = false;
      s = left;
    }
    if (s !== "") emit(makeEvent(KText, { Text: s }));
  }

  /** Send a piece of text Gemini marked as a thought. Ported from internal/gateway/chat.go:chatDecoder.markedThought. */
  private markedThought(s: string, emit: (ev: Event) => void): void {
    if (s === "") return;
    let tagged = this.thought || this.lead !== "";
    if (!tagged && !this.past) {
      const lead = s.replace(/^[ \t\r\n]+/, "");
      tagged = lead === "";
      for (const open of Object.keys(thoughtTags)) {
        tagged = tagged || lead.startsWith(open) || open.startsWith(lead);
      }
    }
    if (!tagged) {
      emit(makeEvent(KThink, { Text: s }));
      return;
    }
    this.text(s, (ev) => {
      emit(ev.Kind === KText ? makeEvent(KThink, { Text: ev.Text }) : ev);
    });
  }

  /** Give back text held to see whether a tag began. Ported from internal/gateway/chat.go:chatDecoder.end. */
  private end(emit: (ev: Event) => void): void {
    if (this.lead === "") return;
    emit(makeEvent(this.thought ? KThink : KText, { Text: this.lead }));
    this.lead = "";
  }

  /** Give the held calls whole, in index order. Ported from internal/gateway/chat.go:chatDecoder.giveHeld. */
  private giveHeld(emit: (ev: Event) => void): void {
    if (this.held.length === 0) return;
    this.held = [...this.held].sort((a, b) => a.index - b.index);
    for (const h of this.held) {
      emit(makeEvent(KToolStart, { ID: h.sent, Name: h.name }));
      if (h.args.length > 0) emit(makeEvent(KToolArgs, { Text: h.args }));
    }
    this.held = [];
    this.tool = -1;
    this.toolID = "";
    this.toolName = "";
    this.toolWhole = new JsonWhole();
    this.toolDone = false;
  }

  /** Give one piece of the open call's arguments. Ported from internal/gateway/chat.go:chatDecoder.toolArgs. */
  private toolArgs(args: string, emit: (ev: Event) => void): void {
    if (args === "") return;
    this.toolDone = this.toolWhole.feed(args);
    emit(makeEvent(KToolArgs, { Text: args }));
  }

  /** Read one tool-call fragment at index idx. Ported from internal/gateway/chat.go:chatDecoder.toolCall. */
  private toolCall(idx: number, tc: Readonly<Record<string, unknown>>, emit: (ev: Event) => void, ports: GatewayPorts): void {
    const args = str(isRecord(tc.function) ? tc.function.arguments : "");
    const id = str(tc.id);
    const name = str(isRecord(tc.function) ? tc.function.name : "");
    const newID = (heldID: string): boolean => id !== "" && id !== heldID;
    for (let i = this.held.length - 1; i >= 0; i--) {
      const h = this.held[i];
      if (h === undefined || h.index !== idx) continue;
      if (newID(h.id)) break;
      h.args += args;
      return;
    }
    if (this.tool >= 0 && idx === this.tool && !newID(this.toolID)) {
      this.toolArgs(args, emit);
      return;
    }
    if (this.tool >= 0 && !this.toolDone && this.held.length === 0 && id !== "" && id === this.toolID && name === this.toolName) {
      ports.log("chat: a tool call's id and name came again at another index before its arguments were whole; read as the same call");
      this.tool = idx;
      this.toolArgs(args, emit);
      return;
    }
    const sent = signedID(id, signatureOf(tc));
    if (this.tool >= 0 && (!this.toolDone || this.held.length > 0)) {
      this.held.push({ index: idx, id, sent, name, args });
      return;
    }
    this.tool = idx;
    this.toolID = id;
    this.toolName = name;
    this.toolWhole = new JsonWhole();
    this.toolDone = false;
    emit(makeEvent(KToolStart, { ID: sent, Name: name }));
    this.toolArgs(args, emit);
  }

  /** Decode one SSE data line into events. Ported from internal/gateway/chat.go:chatDecoder.decode. */
  decode(data: string, emit: (ev: Event) => void, ports: GatewayPorts): void {
    if (data.trim() === "[DONE]") {
      this.giveHeld(emit);
      return;
    }
    const ch: unknown = parseJson(data);
    if (!isRecord(ch)) {
      const e = carriedError(data, ports);
      if (e !== undefined) emit(e);
      return;
    }
    if (!isNil(ch.error)) {
      const err = isRecord(ch.error) ? ch.error : {};
      emit(makeEvent(KError, {
        Text: str(err.message) !== "" ? str(err.message) : streamErrorText(data),
        Code: filterCode(data), Status: namedStatus(data), Said: isNil(ch.error) ? undefined : ch.error,
        Resets: ports.now(),
      }));
      return;
    }
    if (!this.started) {
      this.started = true;
      this.tool = -1;
      let promptUsage: Usage = newUsage();
      const u = ch.usage;
      if (isRecord(u) && num(u.prompt_tokens) > 0) {
        const us = cUsageStreamed(readCUsage(u), this.prompt);
        promptUsage = { ...newUsage(), Input: us.Input, CacheRead: us.CacheRead, CacheWrite: us.CacheWrite, Estimated: us.Estimated };
      }
      emit(makeEvent(KStart, { MsgID: str(ch.id), Model: str(ch.model), Usage: promptUsage }));
    }
    for (const c of arr(ch.choices)) {
      if (!isRecord(c)) continue;
      const index = chatChoiceIndex(c.index);
      if (index !== undefined) {
        if (this.choice === "") this.choice = index;
        else if (index !== this.choice) continue;
      }
      const delta = isRecord(c.delta) ? c.delta : {};
      let t = str(delta.reasoning_content);
      if (t === "") t = str(delta.reasoning);
      if (t === "") t = str(delta.reasoning_text);
      const parts = partsText(delta.content);
      let content = "";
      if (parts !== undefined) {
        t += parts.think;
        content = parts.text;
      } else if (typeof delta.content === "string") {
        content = delta.content;
      }
      if (t !== "") {
        emit(makeEvent(KThink, { Text: t }));
        if (!this.thought && this.lead === "") this.past = true;
      }
      const extra = isRecord(delta.extra_content) ? isRecord(delta.extra_content.google) ? delta.extra_content.google : {} : {};
      if (extra.thought === true) this.markedThought(content, emit);
      else if (content !== "") this.text(content, emit);
      const calls = arr(delta.tool_calls);
      if (calls.length > 0) this.end(emit);
      for (let i = 0; i < calls.length; i++) {
        const tc = calls[i];
        if (!isRecord(tc)) continue;
        const at = tc.index === undefined ? i : num(tc.index);
        this.toolCall(at, tc, emit, ports);
      }
      if (str(c.finish_reason) !== "") {
        this.end(emit);
        this.giveHeld(emit);
        emit(makeEvent(KStop, { Stop: stopFromChat(str(c.finish_reason)) }));
      }
    }
    const usage = ch.usage;
    if (isRecord(usage) && (num(usage.prompt_tokens) > 0 || num(usage.completion_tokens) > 0 || !isNil(usage.magpie_deferred) || !isNil(usage.credit))) {
      emit(makeEvent(KUsage, { Usage: cUsageStreamed(readCUsage(usage), this.prompt) }));
    }
  }
}

/** Gemini's thought signature from a tool call's extra_content. */
function signatureOf(tc: Readonly<Record<string, unknown>>): string {
  if (!isRecord(tc.extra_content)) return "";
  const g = tc.extra_content.google;
  if (!isRecord(g)) return "";
  return str(g.thought_signature);
}

/** Mistral's typed content parts: their text and their thinking. Ported from internal/gateway/chat.go:partsText. */
export function partsText(raw: unknown): { text: string; think: string } | undefined {
  const items = arr(raw);
  if (items.length === 0) return undefined;
  let text = "";
  let think = "";
  let typed = false;
  for (const p of items) {
    if (!isRecord(p)) continue;
    const type = str(p.type);
    if (type === "text" || type === "output_text") {
      typed = true;
      text += str(p.text);
    } else if (type === "thinking" || type === "reasoning") {
      typed = true;
      think += str(p.text);
    }
  }
  return typed ? { text, think } : undefined;
}

/** An error in a shape of its own, still the reply's end. Ported from internal/gateway/chat.go:carriedError. */
function carriedError(data: string, ports: GatewayPorts): Event | undefined {
  const v: unknown = parseJson(data);
  if (!isRecord(v) || typeof v.error !== "string") return undefined;
  return makeEvent(KError, { Text: str(v.error), Resets: ports.now() });
}

/** A refusal's code. Ported from internal/gateway/chat.go:filterRefused. */
function filterCode(data: string): string {
  const v: unknown = parseJson(data);
  if (!isRecord(v) || !isRecord(v.error)) return "";
  return str(v.error.code);
}

/** An error's status code from the body. Ported from internal/gateway/chat.go:namedEventStatus. */
function namedStatus(data: string): number {
  const v: unknown = parseJson(data);
  if (!isRecord(v) || !isRecord(v.error)) return 0;
  return num(v.error.status);
}

/** The error text when the body has no message. Ported from internal/gateway/chat.go:streamErrorText. */
function streamErrorText(data: string): string {
  const v: unknown = parseJson(data);
  if (!isRecord(v) || !isRecord(v.error)) return data;
  return str(v.error.message);
}

