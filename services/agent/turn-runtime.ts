/**
 * Per-conversation turn registry and lifecycle. One turn per conversation holds its own session
 * reference, abort controller, partial text and steer queue, so switching conversations only changes
 * the view — a background turn keeps running instead of dying with the switch.
 *
 * This registry exists because of the most expensive bug this codebase has had: the old singleton
 * `session` / `isSending` / `controller` let a stale request write its reply into whichever
 * conversation the user had switched to, and clearing the old AI row looked like "every message is
 * gone". Three invariants carry that lesson; every one of them is a rule about who may write:
 *  - `turn.session` is the canonical array for that conversation. View code only reads it; wiping it
 *    in place while a background turn holds the same reference is silent amnesia.
 *  - `turn.alive` turns false only when the turn ends or is replaced. A user-initiated stop goes
 *    through `discard`/`stopped`, and the partial text already received must still be persisted —
 *    the two states must not be conflated.
 *  - Every late write-back must ask `isCurrent(turn)` first. A closure replaced by a newer send, or
 *    whose conversation was deleted, may not write again.
 *
 * What this is not: the global mirrors (isSending, steer queues, partial-stream rows, the send-button
 * shape) are DOM and UI state and stay with the host, synced through `onChange`.
 * @module services/agent-host/turn-runtime
 */

import type { ChatMessage } from "../chat/context";

export interface TurnStepsUi {
  element?: HTMLElement;
  roundThinking?(text: string): void;
  finish?(reason: string): void;
  preamble?(text: string): void;
}

export interface TurnUiRow {
  rowEl: HTMLElement;
  bubble: HTMLElement;
}

export interface TurnPartialStream {
  full: string;
  fullReasoning: string;
  speakerId: string;
  speakerName: string;
  speakerIcon: string;
}

export interface TurnRuntimePorts {
  getActiveConvId?: () => string;
  getSession?: () => ChatMessage[];
  persistSession?: (convId: string, session: unknown[]) => void;
  onChange?: () => void;
  afterEnd?: (convId?: string) => void;
  newController?: () => AbortController;
  now?: () => number;
  /** Deferred callback (default: one macrotask). Kept injectable so tests can run it inline. */
  setTimeout?: (fn: () => void) => void;
}

export interface Turn {
  convId: string;
  kind: string;
  /** The canonical session array for this conversation. Never wiped in place. */
  session: ChatMessage[];
  controller: AbortController;
  gen: number;
  alive: boolean;
  running: boolean;
  discard: boolean;
  stopped: boolean;
  stopping: boolean;
  deleted: boolean;
  partialText: string;
  partialReasoning: string;
  steerQueue: unknown[];
  imageQueue: unknown[];
  partialStream: TurnPartialStream | null;
  uiRow: TurnUiRow | null;
  uiTimer: ReturnType<typeof setInterval> | null;
  /** Tool-call and reasoning records for replay after the user switches away and back. */
  rounds: Array<Record<string, unknown>>;
  stepsUI: TurnStepsUi | null;
  startedAt: number;
  /** Persist with a tombstone check: a deleted conversation must not be resurrected by a late write. */
  persist: () => void;
}

export interface TurnRuntimeApi {
  activeTurn(): Turn | null;
  isSending(convId: string): boolean;
  hasAnyRunning(): boolean;
  isCurrent(turn: Turn | null): boolean;
  /**
   * Start one turn. Without `opts` this is the historical behaviour: the turn belongs to whichever
   * conversation is on screen and takes the page-level session.
   *
   * `opts` targets another conversation (cross-conversation coordination). `convId` and `session`
   * must be passed TOGETHER: this module has no way to look up a conversation's array, so a caller
   * that names a target conversation but omits its session would silently mix one conversation's
   * identity with another's messages.
   */
  begin(kind: string, opts?: { convId?: string; session?: ChatMessage[] }): Turn | null;
  end(turn: Turn | null): void;
  hasActive(convId: string): boolean;
  get(convId: string): Turn | null;
  remove(convId: string): void;
  values(): IterableIterator<Turn>;
  clear(): void;
  size(): number;
}

export function createTurnRuntime(host: TurnRuntimePorts | undefined): TurnRuntimeApi {
  const h = host || {};
  const getActiveConvId = typeof h.getActiveConvId === "function" ? h.getActiveConvId : () => "";
  const getSession = typeof h.getSession === "function" ? h.getSession : () => [];
  const persistSession = typeof h.persistSession === "function" ? h.persistSession : () => {};
  const onChange = typeof h.onChange === "function" ? h.onChange : () => {};
  const afterEnd = typeof h.afterEnd === "function" ? h.afterEnd : () => {};
  const newController = typeof h.newController === "function" ? h.newController : () => new AbortController();
  const now = typeof h.now === "function" ? h.now : () => Date.now();
  const defer = typeof h.setTimeout === "function" ? h.setTimeout : (fn: () => void) => { setTimeout(fn, 0); };

  const turns = new Map<string, Turn>();
  let seq = 0;

  function get(convId: string): Turn | null {
    return turns.get(convId) || null;
  }

  function activeTurn(): Turn | null {
    try {
      return get(getActiveConvId()) || null;
    } catch (e) {
      return null;
    }
  }

  function isSending(convId: string): boolean {
    const t = turns.get(convId);
    return !!(t && t.running);
  }

  function hasAnyRunning(): boolean {
    for (const t of turns.values()) if (t && t.running) return true;
    return false;
  }

  /**
   * Whether this turn is still the current one for its conversation — a replaced or removed turn's
   * closures may not write back. Absent from the map counts as current: that is the original
   * semantic, and it lets a historical closure put in its final write.
   */
  function isCurrent(turn: Turn | null): boolean {
    if (!turn) return false;
    const cur = turns.get(turn.convId);
    return !cur || cur === turn;
  }

  function begin(kind: string, opts?: { convId?: string; session?: ChatMessage[] }): Turn | null {
    // A caller that names a conversation owns its array too; see the interface note above.
    const convId = (opts && typeof opts.convId === "string" && opts.convId) ? opts.convId : getActiveConvId();
    const session = (opts && Array.isArray(opts.session)) ? opts.session : getSession();
    if (isSending(convId)) return null;
    const turn: Turn = {
      convId: convId,
      kind: kind,
      session: session,
      controller: newController(),
      gen: ++seq,
      alive: true,
      running: true,
      discard: false,
      stopped: false,
      stopping: false,
      deleted: false,
      partialText: "",
      partialReasoning: "",
      steerQueue: [],
      imageQueue: [],
      partialStream: null,
      uiRow: null,
      uiTimer: null,
      rounds: [],
      stepsUI: null,
      startedAt: now(),
      persist: function () {
        if (turn.deleted) return;
        try {
          persistSession(turn.convId, turn.session);
        } catch (e) { swallow("agent.turn-runtime", e); }
      },
    };
    turns.set(convId, turn);
    onChange();
    return turn;
  }

  function end(turn: Turn | null): void {
    if (!turn) return;
    turn.running = false;
    // `alive` deliberately stays true: the caller still reads it after its finally block to decide
    // whether to render the final text. The turn object is a one-shot closure and is garbage after.
    if (turn.uiTimer) {
      // A background conversation keeps its partial-row poller alive — it still has a row to draw
      // into when the user switches back.
      const keepTimer = !!(turn.uiRow && getActiveConvId() === turn.convId);
      if (!keepTimer) {
        try {
          clearInterval(turn.uiTimer);
        } catch (e) { swallow("agent.turn-runtime", e); }
        turn.uiTimer = null;
      }
    }
    if (turns.get(turn.convId) === turn) turns.delete(turn.convId);
    try {
      turn.persist();
    } catch (e) { swallow("agent.turn-runtime", e); }
    onChange();
    // Realtime events are held while a turn is active; applying them after it ends keeps the stream
    // from being interrupted mid-flight. `convId` is passed so a cross-conversation drain can tell
    // WHICH conversation just went idle; a no-arg listener keeps working unchanged.
    try {
      defer(() => {
        afterEnd(turn.convId);
      });
    } catch (e) { swallow("agent.turn-runtime", e); }
  }

  function hasActive(convId: string): boolean {
    const t = turns.get(convId);
    return !!(t && t.running);
  }

  function remove(convId: string): void {
    turns.delete(convId);
  }

  function values(): IterableIterator<Turn> {
    return turns.values();
  }

  function clear(): void {
    turns.clear();
  }

  function size(): number {
    return turns.size;
  }

  return {
    activeTurn: activeTurn,
    isSending: isSending,
    hasAnyRunning: hasAnyRunning,
    isCurrent: isCurrent,
    begin: begin,
    end: end,
    hasActive: hasActive,
    get: get,
    remove: remove,
    values: values,
    clear: clear,
    size: size,
  };
}
