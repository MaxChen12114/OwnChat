/**
 * Cross-conversation delivery — the queue, and the rules that keep it from becoming a loop.
 *
 * Two designs copied from ZCode, both load-bearing:
 *   1. **投递不等于执行.** `deliver` only enqueues. The target conversation runs the message with
 *      its own model, its own tools and its own permissions when it gets to it. The sender never
 *      decides anything on the target's behalf.
 *   2. **Hop counting, not "trust the agents".** A can wake B, B can wake C, but every delivery
 *      carries how many hops it took to get here. Past the cap, the queue refuses. Without this
 *      two polite agents thanking each other would burn money until someone notices.
 *
 * Deliberately absent:
 *   · sending *into* a conversation that is currently running (it would interleave two turns'
 *     tool calls). A running target keeps the mail queued; it is picked up on the next drain.
 *   · delivering from an unknown conversation (no way to attribute the hop count).
 *
 * @module services/agent/conv-queue
 */

/** One queued delivery. Immutable once written: the drain copies it into the conversation. */
export interface QueuedMessage {
  /** Monotonic id, so a drain can report exactly what it moved. */
  id: string;
  /** The conversation this message is waiting for. */
  toConvId: string;
  /** Who sent it. Also the attribution the target sees in its own transcript. */
  fromConvId: string;
  /** Who inside the sender, when known. "" for the conversation's own main agent. */
  fromAgent: string;
  /** The message body. Trimmed and length-capped at enqueue time. */
  text: string;
  /** Hops it took to get here. A first-hand message is 1. */
  hops: number;
  /** When it was enqueued. */
  at: number;
  /**
   * Set by the sender when this delivery is a reply to something. Used only to stop an obvious
   * ping-pong pair from re-delivering forever; the hop cap is the real backstop.
   */
  inReplyTo?: string;
}

export type QueueMap = Record<string, QueuedMessage[]>;

/** How many conversations may be woken in a chain. Three is enough for director → worker → helper. */
export const MAX_HOPS = 3;
/** Per-conversation backlog. A target that never drains must not grow without bound. */
export const MAX_PER_CONV = 20;
/** Total backlog across all conversations. */
export const MAX_TOTAL = 100;
export const MAX_TEXT_LEN = 4000;
/** A delivery older than this is dropped rather than replayed into a stale context. */
export const MAX_AGE_MS = 6 * 60 * 60 * 1000;

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function intOf(value: unknown, fallback: number): number {
  return typeof value === "number" && isFinite(value) ? Math.floor(value) : fallback;
}

function recOf(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? Object.fromEntries(Object.entries(value))
    : {};
}

/** Defensive read of the stored queue: malformed rows are dropped, empty lists disappear. */
export function parseQueue(raw: unknown): QueueMap {
  const src = recOf(raw);
  const out: QueueMap = {};
  for (const convId of Object.keys(src)) {
    const held: unknown = src[convId];
    const rows: unknown[] = Array.isArray(held) ? held : [];
    const kept: QueuedMessage[] = [];
    for (let i = 0; i < rows.length; i++) {
      const row = recOf(rows[i]);
      const id = textOf(row.id);
      const fromConvId = textOf(row.fromConvId);
      const text = typeof row.text === "string" ? row.text : "";
      const at = intOf(row.at, 0);
      if (!id || !fromConvId || !text || at <= 0) continue;
      const msg: QueuedMessage = {
        id: id,
        toConvId: convId,
        fromConvId: fromConvId,
        fromAgent: textOf(row.fromAgent),
        text: text,
        hops: Math.max(1, intOf(row.hops, 1)),
        at: at,
      };
      const reply = textOf(row.inReplyTo);
      if (reply) msg.inReplyTo = reply;
      kept.push(msg);
    }
    if (kept.length) out[convId] = kept;
  }
  return out;
}

/** Drop messages that have waited too long; a stale instruction is worse than a dropped one. */
export function pruneQueue(map: QueueMap, now: number): QueueMap {
  const out: QueueMap = {};
  for (const convId of Object.keys(map)) {
    const rows = map[convId] || [];
    const kept = rows.filter(function (m) { return m.at > 0 && now - m.at <= MAX_AGE_MS; });
    if (kept.length) out[convId] = kept;
  }
  return out;
}

export function totalQueued(map: QueueMap): number {
  let n = 0;
  for (const convId of Object.keys(map)) n += (map[convId] || []).length;
  return n;
}

export interface DeliverRequest {
  toConvId: unknown;
  fromConvId: unknown;
  fromAgent?: unknown;
  text: unknown;
  /** The sender's own hop count; the new message is one more. */
  fromHops?: unknown;
  inReplyTo?: unknown;
  /** Whether the target is currently running. A running target keeps the mail queued. */
  isTargetRunning?: boolean;
  now: number;
  /** Monotonic-ish id source; injected so a test can be deterministic. */
  nextId: () => string;
}

export interface DeliverOutcome {
  ok: boolean;
  /** True when the message went into the queue. False means refused (see `error`). */
  queued?: boolean;
  /** True when the caller may start the target now: it is idle and this is the head of its queue. */
  runNow?: boolean;
  id?: string;
  hops?: number;
  /** How many messages are waiting for the target after this call. */
  pending?: number;
  error?: string;
  /** Machine-readable refusal class, so a caller can decide whether to retry. */
  reason?: "hops" | "full" | "self" | "empty" | "unknown-source" | "echo";
}

/**
 * Enqueue one message.
 *
 * Refusals are explicit and each has a reason a caller can act on:
 *   self      → sending to yourself is a typo, not a loop
 *   empty     → nothing to say
 *   full      → that conversation's backlog (or the global one) is at its cap
 *   hops      → the chain is too long; this is the loop breaker
 *   echo      → identical text already queued from the same sender; a duplicate tap, not intent
 */
export function deliver(map: QueueMap, req: DeliverRequest): { map: QueueMap; result: DeliverOutcome } {
  const now = req.now;
  const toConvId = textOf(req.toConvId);
  const fromConvId = textOf(req.fromConvId);
  const text = typeof req.text === "string" ? req.text : "";
  const trimmed = text.trim();

  if (!toConvId) return { map: map, result: { ok: false, reason: "empty", error: "需要 toConvId（投递给哪个会话）" } };
  if (!fromConvId) return { map: map, result: { ok: false, reason: "unknown-source", error: "缺少来源会话，无法计算跳数" } };
  if (toConvId === fromConvId) return { map: map, result: { ok: false, reason: "self", error: "不能投递给自己：直接说话就行" } };
  if (!trimmed) return { map: map, result: { ok: false, reason: "empty", error: "消息是空的" } };
  if (trimmed.length > MAX_TEXT_LEN) {
    return { map: map, result: { ok: false, reason: "empty", error: "消息超过 " + MAX_TEXT_LEN + " 字，请分段说清楚重点" } };
  }

  const hops = Math.max(1, intOf(req.fromHops, 0) + 1);
  if (hops > MAX_HOPS) {
    return {
      map: map,
      result: {
        ok: false,
        reason: "hops",
        error: "这条消息已经转手 " + (hops - 1) + " 次，超过上限 " + MAX_HOPS + "：停在这里，直接向用户汇报，别再往下派",
      },
    };
  }

  const pruned = pruneQueue(map, now);
  const targetRows = pruned[toConvId] || [];
  if (targetRows.length >= MAX_PER_CONV) {
    return {
      map: pruned,
      result: { ok: false, reason: "full", error: "对方还有 " + targetRows.length + " 条没处理完，先等一等再投" },
    };
  }
  if (totalQueued(pruned) >= MAX_TOTAL) {
    return { map: pruned, result: { ok: false, reason: "full", error: "全局待投队列已满（" + MAX_TOTAL + " 条），先清一清" } };
  }

  // Echo: the same sender already queued this exact text and it has not been drained. Catches a
  // double tap and the "two agents acknowledge each other" case one step earlier than the hop cap.
  for (let i = 0; i < targetRows.length; i++) {
    const row = targetRows[i];
    if (row.fromConvId === fromConvId && row.fromAgent === textOf(req.fromAgent) && row.text === trimmed) {
      return { map: pruned, result: { ok: false, reason: "echo", error: "同样的内容已经在队列里了，不重复投递", pending: targetRows.length } };
    }
  }

  const id = req.nextId();
  const msg: QueuedMessage = {
    id: id,
    toConvId: toConvId,
    fromConvId: fromConvId,
    fromAgent: textOf(req.fromAgent),
    text: trimmed,
    hops: hops,
    at: now,
  };
  const reply = textOf(req.inReplyTo);
  if (reply) msg.inReplyTo = reply;

  const next: QueueMap = Object.fromEntries(Object.entries(pruned));
  next[toConvId] = targetRows.concat([msg]);
  const wasEmpty = targetRows.length === 0;
  const running = req.isTargetRunning === true;
  return {
    map: next,
    result: {
      ok: true,
      queued: true,
      // Delivery is not execution: only an idle target that had nothing waiting may be started,
      // and even then the caller starts it — this module never runs anything.
      runNow: !running && wasEmpty,
      id: id,
      hops: hops,
      pending: next[toConvId].length,
    },
  };
}

/**
 * Take everything waiting for one conversation. Returns the messages in arrival order and the
 * queue without them. A caller that fails mid-way can put them back with `requeue`.
 */
export function drain(map: QueueMap, convId: string): { map: QueueMap; messages: QueuedMessage[] } {
  const key = textOf(convId);
  const rows = map[key] || [];
  const next: QueueMap = Object.fromEntries(Object.entries(map));
  delete next[key];
  return { map: next, messages: rows.slice() };
}

/** Put drained messages back at the head, for a turn that never started. */
export function requeue(map: QueueMap, convId: string, messages: QueuedMessage[]): QueueMap {
  const key = textOf(convId);
  if (!key || !messages.length) return map;
  const existing = map[key] || [];
  const next: QueueMap = Object.fromEntries(Object.entries(map));
  next[key] = messages.concat(existing);
  return next;
}

/** The queue for one conversation, as a model-facing view (ids and senders, bodies included). */
export function pendingFor(map: QueueMap, convId: string): QueuedMessage[] {
  return (map[textOf(convId)] || []).slice();
}

/**
 * Turn a batch of queued messages into the opening line of the target's own turn.
 *
 * Why one line and not N turns: each message is an *instruction*, and running five turns back to
 * back would let the target answer an already-stale one. Collapsing them into a single prompt means
 * it reasons once over everything it was told.
 *
 * The attribution prefix is not decoration — the target must know these came from another
 * conversation and which one, or it would read them as the user speaking.
 */
export function composeInbox(messages: QueuedMessage[]): string {
  const rows = Array.isArray(messages) ? messages : [];
  if (!rows.length) return "";
  if (rows.length === 1) {
    const m = rows[0];
    return "【来自另一个会话的消息】" + m.text + "\n（发送方：" + m.fromConvId + (m.fromAgent ? "#" + m.fromAgent : "") + "。这条是转交来的，不是用户直接说的。）";
  }
  const parts: string[] = [];
  parts.push("【来自其他会话的消息，共 " + rows.length + " 条】");
  for (let i = 0; i < rows.length; i++) {
    const m = rows[i];
    parts.push((i + 1) + ". " + m.text + "（来自 " + m.fromConvId + (m.fromAgent ? "#" + m.fromAgent : "") + "）");
  }
  parts.push("以上都是转交来的，不是用户直接说的；请一并考虑后处理。");
  return parts.join("\n");
}

export interface DrainPlan {
  /** The conversation that may be started, or "" when nothing should run. */
  convId: string;
  /** The opener to inject into its turn. */
  text: string;
  /** The messages this plan consumes. */
  messages: QueuedMessage[];
  /** The hop count the target carries for anything it sends onward. */
  hops: number;
}

/**
 * Decide whether one conversation should be woken by its queued mail, and with what.
 *
 * Deliberately conservative:
 *   · a running target is never planned (it drains on its own end)
 *   · a conversation with no mail is never planned
 *   · the batch is capped and the leftover stays queued for the next round
 *
 * This function writes nothing: the caller takes the plan, starts the turn, and on failure puts
 * the messages back with `requeue`.
 */
export function planDrain(
  map: QueueMap,
  convId: string,
  opts: { isRunning: boolean; maxBatch?: number }
): DrainPlan {
  const key = textOf(convId);
  const empty: DrainPlan = { convId: "", text: "", messages: [], hops: 1 };
  if (!key || opts.isRunning) return empty;
  const rows = map[key] || [];
  if (!rows.length) return empty;
  const cap = Math.max(1, intOf(opts.maxBatch, MAX_PER_CONV));
  const batch = rows.slice(0, cap);
  // The new turn carries the deepest hop in the batch: a reply leaving here is one further.
  let hops = 1;
  for (let i = 0; i < batch.length; i++) hops = Math.max(hops, batch[i].hops);
  return { convId: key, text: composeInbox(batch), messages: batch, hops: hops };
}

/** Take exactly the messages a plan consumed, leaving anything newer in place. */
export function takePlanned(map: QueueMap, plan: DrainPlan): QueueMap {
  if (!plan.convId || !plan.messages.length) return map;
  const ids: Record<string, boolean> = {};
  for (let i = 0; i < plan.messages.length; i++) ids[plan.messages[i].id] = true;
  const rows = map[plan.convId] || [];
  const rest = rows.filter(function (m) { return !ids[m.id]; });
  const next: QueueMap = Object.fromEntries(Object.entries(map));
  if (rest.length) next[plan.convId] = rest;
  else delete next[plan.convId];
  return next;
}

/** Every conversation with mail waiting, so a caller can walk them all on one pass. */
export function conversationsWithMail(map: QueueMap): string[] {
  const out: string[] = [];
  for (const convId of Object.keys(map)) {
    if ((map[convId] || []).length) out.push(convId);
  }
  return out;
}

/** Storage port: the wiring wraps one localStorage key. */
export interface QueuePorts {
  read(): unknown;
  write(map: QueueMap): void;
  now?(): number;
  /** Monotonic id source; injected so ids never collide across tabs. */
  nextId?(): string;
}

/** The bound instance the tools call. Every operation is read → pure → write. */
export interface QueueApi {
  /** Enqueue one message. Nothing runs here. */
  deliver(req: Omit<DeliverRequest, "now" | "nextId">): DeliverOutcome;
  /** Everything waiting for one conversation, without removing it. */
  pending(convId: unknown): QueuedMessage[];
  /** Take everything waiting; the caller puts it back with `requeue` if the turn never starts. */
  take(convId: unknown): QueuedMessage[];
  requeue(convId: unknown, messages: QueuedMessage[]): void;
  /** How many messages wait across all conversations. */
  total(): number;
  /**
   * The next conversation that should be woken and what to say to it — or an empty plan.
   * `isRunning` is asked per conversation, so a busy target is skipped rather than planned and
   * spoiled.
   */
  nextPlan(opts: { isRunning(convId: string): boolean; maxBatch?: number }): DrainPlan;
  /** Consume exactly the messages a plan covered. */
  commit(plan: DrainPlan): void;
  /** Put a plan's messages back at the head of the queue (the turn never started). */
  rollback(plan: DrainPlan): void;
  readonly MAX_HOPS: number;
  readonly MAX_PER_CONV: number;
}

export function createConvQueue(ports: QueuePorts): QueueApi {
  let local = 0;
  function nowMs(): number {
    return typeof ports.now === "function" ? ports.now() : Date.now();
  }
  function newId(): string {
    if (typeof ports.nextId === "function") return ports.nextId();
    local += 1;
    return nowMs().toString(36) + "-" + local.toString(36);
  }
  function read(): QueueMap {
    try {
      return pruneQueue(parseQueue(ports.read()), nowMs());
    } catch (e) {
      return {};
    }
  }
  function write(map: QueueMap): void {
    try {
      ports.write(map);
    } catch (e) {
      /* quota: the in-memory result of this call still stands */
    }
  }

  return {
    deliver(req) {
      const full: DeliverRequest = {
        toConvId: req.toConvId,
        fromConvId: req.fromConvId,
        fromAgent: req.fromAgent,
        text: req.text,
        fromHops: req.fromHops,
        inReplyTo: req.inReplyTo,
        isTargetRunning: req.isTargetRunning,
        now: nowMs(),
        nextId: newId,
      };
      const r = deliver(read(), full);
      write(r.map);
      return r.result;
    },
    pending(convId) {
      return pendingFor(read(), textOf(convId));
    },
    take(convId) {
      const r = drain(read(), textOf(convId));
      write(r.map);
      return r.messages;
    },
    requeue(convId, messages) {
      write(requeue(read(), textOf(convId), messages));
    },
    total() {
      return totalQueued(read());
    },
    nextPlan(opts) {
      const map = read();
      const waiting = conversationsWithMail(map);
      for (let i = 0; i < waiting.length; i++) {
        const convId = waiting[i];
        let running = false;
        try {
          running = opts.isRunning(convId) === true;
        } catch (e) {
          // A throwing probe counts as running: skipping is safe, waking twice is not.
          running = true;
        }
        const plan = planDrain(map, convId, { isRunning: running, maxBatch: opts.maxBatch });
        if (plan.convId) return plan;
      }
      return { convId: "", text: "", messages: [], hops: 1 };
    },
    commit(plan) {
      write(takePlanned(read(), plan));
    },
    rollback(plan) {
      if (!plan.convId || !plan.messages.length) return;
      write(requeue(read(), plan.convId, plan.messages));
    },
    MAX_HOPS: MAX_HOPS,
    MAX_PER_CONV: MAX_PER_CONV,
  };
}
