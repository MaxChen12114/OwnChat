/**
 * The history renderer: the clear whitelist and the session → rows loop.
 *
 * The loop is the part worth locking, and every decision below was a real regression:
 *  - **Tool rounds get no rows.** They fold into ONE process panel attached to the final answer
 *    that follows (aligned with ZCode: process collapses above the answer, one block per turn).
 *  - **The panel only attaches to an AI row.** A history shape of "tool round then user message"
 *    (common after interrupting half a turn) used to mount the panel onto the USER row; a synthetic
 *    AI row is inserted first instead, preserving "process belongs to the previous turn".
 *  - **A synthetic row with nothing visible is removed.** Hiding the bubble alone left avatar+name,
 *    an "empty message" in history.
 *  - **An empty assistant shell gets no row.** It used to render as a bare avatar+name and split
 *    panels from their answers.
 *  - **`data-sidx` is the real session index.** Tool rounds fold, so DOM order is NOT the session
 *    index; retry/delete truncate by sidx or they clip the wrong span and leave dangling tool_calls
 *    on disk (the "every request 400s after restart" root cause).
 *  - **Totals are rebuilt per render.** A refresh/switch used to inherit the previous session's
 *    Total; real usage is unrecoverable, so AI rows show the "Output(estimated)" convention.
 *
 * History applies are incremental when the rows on screen are still the suffix of the incoming
 * array — the cold-history merge prepends older messages to the hot window that is already painted.
 * Only the missing prefix is built and inserted above; existing row nodes are kept, their
 * `data-sidx` shifts by the prefix length and their running totals are adjusted by the prefix's
 * contribution. Every other shape (edit, delete, reorder, append) repaints completely and restores
 * one scroll anchor: bottom if the reader was at the bottom, otherwise the row they were reading.
 * @module services/ui/message-list/render
 */
import type { MessageListDeps, MessageListEl } from "./deps";
import { messageListElOf } from "./deps";
import type { MessageListHost } from "./deps";
import type { MessageListRow, RowOpts, RowsPort } from "./rows";
import type { ScrollPort } from "./scroll";
import { mlCollectToolTurn, mlEmptyShell, mlPlanHistoryMerge, mlSpeakerCard, mlStatsLineAssistant, mlStatsLineUser } from "../message-list";
import type { MlToolTurn } from "../message-list";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The render helpers app.js handed `create(host)`, with the old soft-degrade defaults applied. */
export interface RenderHelpers {
  renderMarkdown(text: unknown): string;
  renderAttachments(bubble: MessageListEl, attachments: { files: unknown; images: unknown }): void;
  applyUserFold(bubble: MessageListEl): void;
  estimateTokens(text: unknown): number;
  attFileTokens(msg: { files: unknown }): number;
  applyThinkDisplay(reasoning: MessageListEl): void;
  resetTotals(): void;
  addInEstimate(n: number): number;
  addOutEstimate(n: number): number;
}

/** The renderer's surface. */
export interface RenderPort {
  clearUIRows(): void;
  /**
   * The single history apply path: incremental prefix insert when the rows on screen are the
   * suffix of `list`, a full anchored repaint otherwise.
   */
  applySessionHistory(list: unknown[] | null | undefined): void;
  /** The name app.js has always called — the very same function object, not a second path. */
  renderSession(list: unknown[] | null | undefined): void;
}

/** One row this renderer built, with the numbers a later prefix insert needs to shift. */
interface RenderedRow {
  el: MessageListEl;
  stats: MessageListEl;
  /** Session index stamped in `data-sidx`. */
  sidx: number;
  role: string;
  inEst: number;
  outEst: number;
  cumIn: number;
  cumOut: number;
  /** `_uiOnly` rows show no stats line, so their text must stay empty. */
  showStats: boolean;
}

/** What one range render produced, for the caller that has to place it. */
interface RenderSink {
  els: MessageListEl[];
  rows: RenderedRow[];
}

/** The loop exit state: where it stopped and which tool rounds still need a host row. */
interface RenderTail {
  hostIdx: number;
  pending: MlToolTurn[];
}

/** Rows built by the history renderer never auto-scroll; one anchor restore follows the pass. */
const QUIET: RowOpts = { quiet: true };

/** A record read: session messages are `unknown` at this seam, exactly like the old loop. */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) out[k] = v;
  }
  return out;
}

/** `#chat`'s children as the old `Array.from(chatEl.children)` saw them. */
function childrenOf(chatEl: MessageListEl): MessageListEl[] {
  const out: MessageListEl[] = [];
  const kids = chatEl.children;
  for (let i = 0; i < kids.length; i++) {
    const el = messageListElOf(kids[i]);
    if (el) out.push(el);
  }
  return out;
}

/**
 * Apply the old soft-degrade defaults to the host's helpers: a missing helper answers the empty
 * value, never an exception. Kept as a factory so `create(host)` can pass a partial host.
 * @param host - the object app.js hands to `__messageList.create`.
 */
export function helpersOf(host: MessageListHost): RenderHelpers {
  return {
    renderMarkdown: typeof host.renderMarkdown === "function" ? host.renderMarkdown : (t) => (t == null ? "" : String(t)),
    renderAttachments: typeof host.renderAttachments === "function" ? host.renderAttachments : () => {},
    applyUserFold: typeof host.applyUserFold === "function" ? host.applyUserFold : () => {},
    estimateTokens: typeof host.estimateTokens === "function" ? host.estimateTokens : () => 0,
    attFileTokens: typeof host.attFileTokens === "function" ? host.attFileTokens : () => 0,
    applyThinkDisplay: typeof host.applyThinkDisplay === "function" ? host.applyThinkDisplay : () => {},
    resetTotals: typeof host.resetTotals === "function" ? host.resetTotals : () => {},
    addInEstimate: typeof host.addInEstimate === "function" ? host.addInEstimate : (n) => n,
    addOutEstimate: typeof host.addOutEstimate === "function" ? host.addOutEstimate : (n) => n,
  };
}

/**
 * Build the renderer over the resolved dependencies.
 * @param deps - the slice's platform surface (the `agentSteps` contract is read per flush).
 * @param chatEl - the message container.
 * @param spacerEl - the bottom spacer that survives every clear.
 * @param rows - the row factory + synthetic settle.
 * @param scroll - the scroll port; owns the anchor pair used around every apply.
 * @param helpers - the host's render helpers with the soft-degrade defaults.
 * @returns The renderer port.
 */
export function createRenderPort(
  deps: MessageListDeps,
  chatEl: MessageListEl | null,
  spacerEl: MessageListEl | null,
  rows: RowsPort,
  scroll: ScrollPort,
  helpers: RenderHelpers,
): RenderPort {
  /** The array the last apply received; `null` before the first one and after a clear. */
  let lastSource: unknown[] | null = null;
  /** Real (message-bearing) rows in render order — the prefix insert shifts these. */
  let rendered: RenderedRow[] = [];
  /** `data-sidx` → row, for finishing a tool round on a row that is already on screen. */
  let rowBySidx = new Map<number, MessageListEl>();
  /** Running totals as of the last completed apply (the host accumulator lives in the helpers). */
  let totalIn = 0;
  let totalOut = 0;

  function clearUIRows(): void {
    lastSource = null;
    rendered = [];
    rowBySidx = new Map();
    if (!chatEl) return;
    const nodes = childrenOf(chatEl);
    for (const n of nodes) {
      if (n === spacerEl) continue;
      // 2026-11-08 fix (review P2): the group header / summary chip are owned by renderHeader;
      // clearing rows must not delete them until the next role switch.
      if (n.id === "wechatGroupHeader" || n.id === "summaryChip") continue;
      chatEl.removeChild(n);
    }
  }

  /** Whether the row is still inside the chat container (a settled synthetic row is not). */
  function isChild(el: MessageListEl): boolean {
    if (!chatEl) return false;
    return Reflect.get(el, "parentNode") === chatEl || Reflect.get(el, "parent") === chatEl;
  }

  /** First row of the container, synthetic host rows included. */
  function firstRowEl(): MessageListEl | null {
    if (!chatEl) return null;
    for (let i = 0; i < chatEl.children.length; i++) {
      const el = messageListElOf(chatEl.children[i]);
      if (el && el.classList && el.classList.contains("row")) return el;
    }
    return null;
  }

  /** First row whose `data-sidx` is ≥ the given session index (DOM order is sidx order). */
  function firstRowAtOrAfter(sidx: number): MessageListEl | null {
    if (!chatEl) return null;
    for (let i = 0; i < chatEl.children.length; i++) {
      const el = messageListElOf(chatEl.children[i]);
      if (!el || !el.dataset) continue;
      const raw = el.dataset.sidx;
      if (typeof raw !== "string" || raw === "") continue;
      const n = Number(raw);
      if (isFinite(n) && n >= sidx) return el;
    }
    return null;
  }

  /**
   * Put `el` immediately before `ref` (or at the end before the spacer). The node is detached
   * first: a browser's `insertBefore` moves an existing child, while the slice's DOM harnesses only
   * model the append form — detaching keeps both semantics identical.
   */
  function moveBefore(el: MessageListEl, ref: MessageListEl | null): void {
    if (!chatEl || !isChild(el) || ref === el) return;
    chatEl.removeChild(el);
    if (ref) chatEl.insertBefore(el, ref);
    else if (spacerEl) chatEl.insertBefore(el, spacerEl);
    else chatEl.appendChild(el);
  }

  /**
   * Attach the pending rounds to `rowEl` as ONE process panel and clear the queue. The panel's
   * host may be a row already on screen (a round cut by the prefix boundary) or a fresh synthetic.
   */
  function flushTurns(rowEl: MessageListEl, turns: MlToolTurn[]): void {
    if (!rowEl || !turns.length) return;
    const bubble = messageListElOf(rowEl.querySelector(".bubble"));
    if (!bubble) return;
    // Mark the row: the thinking fold is now inside the panel, and CSS must hide the
    // standalone thinking block or the same thinking would appear twice.
    try {
      rowEl.dataset.agentProcess = "1";
    } catch (e) { swallow("ui.message-list.render", e); }
    // 2026-09-14: ONE panel per turn — multiple rounds merge into it (each round used to
    // get its own panel, producing a stack of parallel panels).
    try {
      const steps = deps.contract("agentSteps");
      if (steps && typeof steps === "object" && "renderTurn" in steps && typeof steps.renderTurn === "function") {
        steps.renderTurn.call(steps, bubble, { rounds: turns.slice() });
      }
    } catch (e) { swallow("ui.message-list.render", e); }
    turns.length = 0;
  }

  /**
   * Build the rows for `source[from..to)`. Tool rounds may consume messages past `to`: the caller
   * gets the exit index and the leftover rounds, which is how a round cut by the prefix boundary
   * finds its host row on the other side.
   */
  function renderRange(source: unknown[], from: number, to: number, sink: RenderSink): RenderTail {
    let roundNo = 0;
    let pending: MlToolTurn[] = [];
    let i = from;
    for (; i < to; i++) {
      const m = source[i];
      const rec = recOf(m);
      if (rec.role === "tool") continue;
      // Tool round: fold into a pending panel, no row. The collector pairs each call with the
      // tool results that immediately follow and merges the _tool metadata over wire JSON.
      {
        const collected = mlCollectToolTurn(source, i, roundNo + 1);
        if (collected) {
          roundNo++;
          pending.push(collected.turn);
          i = collected.end - 1; // loop's ++i lands on the first message after the round
          continue;
        }
      }
      // 2026-10-08 fix: the process panel may only attach to an AI row. The old version
      // flushed into every row, so a history shape of tool round followed directly by a user
      // message (common after interrupting half a turn) mounted the panel onto the USER row.
      // Now a synthetic AI row is inserted first to host the panel, preserving "process
      // belongs to the previous turn" positioning.
      let r: MessageListRow;
      if (rec.role === "user") {
        if (pending.length) {
          try {
            const r0 = rows.makeRow("assistant", QUIET);
            flushTurns(r0.rowEl, pending);
            // 2026-11-12: if the synthetic row ended up with nothing attached (no panel, no
            // prose), remove the whole row — hiding the bubble alone left avatar+name, an
            // "empty message" in history.
            rows.settleSynthetic(r0);
            sink.els.push(r0.rowEl);
          } catch (e) { swallow("ui.message-list.render", e); }
        }
        r = rows.makeRow("user", QUIET);
      } else {
        // 2026-11-12: an empty assistant shell persisted after navigation/system reclamation
        // (no prose, no thinking, no attachments) gets no row — it used to render as a bare
        // avatar+name "empty message" and split panels from their answers.
        const emptyShell = mlEmptyShell(m);
        if (emptyShell && !pending.length) continue;
        r = rows.makeRow("assistant", QUIET);
        if (!rec._uiOnly) flushTurns(r.rowEl, pending);
      }
      // 2026-10-08: stamp the real session index on the row — tool rounds fold into the
      // following answer, so DOM row order is NOT the session index. Retry/delete truncate by
      // this index or they clip the wrong span and leave dangling tool_calls on disk (the
      // "every request 400s after restart" root cause).
      try {
        r.rowEl.dataset.sidx = String(i);
      } catch (e) { swallow("ui.message-list.render", e); }
      const role = rec.role === "user" ? "user" : "assistant";
      const visText = rec.content;
      // Bug3 fix: agent replies render through Markdown (textContent would show the restored
      // <table class="md-table"> markup as literal text).
      if (role === "assistant") domSvc.setHtml(r.bubble, domSvc.htmlTrusted(helpers.renderMarkdown(visText), "sanitizer:renderMarkdownSafe"));
      else r.bubble.textContent = visText === null ? null : String(visText);
      // 2026-09-14: restore attachments (chips immediately; image cards fetch their Blob from
      // IndexedDB asynchronously).
      const files = Array.isArray(rec.files) ? rec.files : [];
      const images = Array.isArray(rec.images) ? rec.images : [];
      if ((role === "user" || role === "assistant") && (files.length || images.length)) {
        helpers.renderAttachments(r.bubble, { files: rec.files, images: rec.images });
        if (role === "assistant" && !String(rec.content || "").trim()) r.bubble.style.display = "none";
      }
      if (role === "user") helpers.applyUserFold(r.bubble); // long-message fold, attachments or not
      // 4.83: rebuild the per-row context stats — a restore used to wipe them entirely, so a
      // refresh/switch lost the whole "context stats" display. Content is in the session:
      // re-estimate precisely and continue the totals; real usage is unrecoverable, so AI
      // rows show the "Output(estimated)" convention (same format as the live free path).
      let inEst = 0;
      let outEst = 0;
      let cumIn = totalIn;
      let cumOut = totalOut;
      if (role === "user") {
        inEst = helpers.estimateTokens(rec.content) + helpers.attFileTokens({ files: rec.files });
        cumIn = helpers.addInEstimate(inEst);
        totalIn = cumIn;
        r.stats.textContent = mlStatsLineUser(inEst, cumIn);
      } else {
        outEst = helpers.estimateTokens(rec.content);
        cumOut = helpers.addOutEstimate(outEst);
        totalOut = cumOut;
        r.stats.textContent = mlStatsLineAssistant(outEst, cumOut);
      }
      if (rec._uiOnly) r.stats.textContent = "";
      if (rec.reasoning_content && r.reasoning) {
        const target = messageListElOf(r.reasoning.querySelector(".reasoning-text"));
        if (target) target.textContent = String(rec.reasoning_content);
        helpers.applyThinkDisplay(r.reasoning); // 4.70: restored thinking obeys the display setting too
      }
      if (role === "assistant" && rec.speakerName) {
        // 4.60 avatar persistence: restored history goes through decorateAiRow too, so
        // characters with an image (cfw_char_avatar_v1) survive a refresh and data-char-id
        // answers avatar:changed. Without a decorator / before character.js is ready, fall
        // back to the emoji text.
        const card = mlSpeakerCard(m);
        if (!deps.decorateAiRow(r.rowEl, card)) {
          const av = messageListElOf(r.rowEl.querySelector(".avatar.bot"));
          // Write the fallback emoji into .bot-face, never the avatar itself: the animated blob
          // is a sibling `.ba` node and a textContent write on the avatar would erase it.
          const face = messageListElOf(r.rowEl.querySelector(".bot-face"));
          if (face) face.textContent = String(rec.speakerIcon || "🙂");
          if (av) av.title = String(rec.speakerName);
          const meta = messageListElOf(r.rowEl.querySelector(".meta"));
          if (meta) meta.textContent = String(rec.speakerName);
        }
      }
      sink.els.push(r.rowEl);
      sink.rows.push({
        el: r.rowEl, stats: r.stats, sidx: i, role: role,
        inEst: inEst, outEst: outEst, cumIn: cumIn, cumOut: cumOut,
        showStats: !rec._uiOnly,
      });
    }
    return { hostIdx: i, pending: pending };
  }

  /** Install a finished pass as the new "rows on screen" baseline. */
  function applyRecords(list: RenderedRow[]): void {
    rendered = list;
    rowBySidx = new Map();
    for (let i = 0; i < list.length; i++) rowBySidx.set(list[i].sidx, list[i].el);
  }

  /**
   * The prefix pass stopped on a tool round that continues into messages the previous pass already
   * rendered (or skipped as tool rows). Finish it where the full renderer would: a synthetic AI row
   * before a user turn, the existing answer row for an assistant turn, a trailing row when the
   * round has no answer at all.
   */
  function finishCutRound(source: unknown[], hostIdx: number, pending: MlToolTurn[]): void {
    const host = hostIdx < source.length ? recOf(source[hostIdx]) : null;
    if (!host) {
      try {
        const r2 = rows.makeRow("assistant", QUIET);
        flushTurns(r2.rowEl, pending);
        rows.settleSynthetic(r2);
      } catch (e) { swallow("ui.message-list.render", e); }
      return;
    }
    if (host.role === "user") {
      try {
        const r0 = rows.makeRow("assistant", QUIET);
        flushTurns(r0.rowEl, pending);
        rows.settleSynthetic(r0);
        const before = rowBySidx.get(hostIdx) || firstRowAtOrAfter(hostIdx);
        moveBefore(r0.rowEl, before);
      } catch (e) { swallow("ui.message-list.render", e); }
      return;
    }
    const hostRow = rowBySidx.get(hostIdx) || null;
    if (hostRow) {
      try { flushTurns(hostRow, pending); } catch (e) { swallow("ui.message-list.render", e); }
      return;
    }
    // An empty assistant shell got no row when nothing hung on it; with a pending round the full
    // renderer builds one, so this insert does the same.
    try {
      const r = rows.makeRow("assistant", QUIET);
      flushTurns(r.rowEl, pending);
      try { r.rowEl.dataset.sidx = String(hostIdx); } catch (e) { swallow("ui.message-list.render", e); }
      rendered.push({
        el: r.rowEl, stats: r.stats, sidx: hostIdx, role: "assistant",
        inEst: 0, outEst: 0, cumIn: totalIn, cumOut: totalOut, showStats: false,
      });
      rowBySidx.set(hostIdx, r.rowEl);
      const after = firstRowAtOrAfter(hostIdx + 1);
      moveBefore(r.rowEl, after);
    } catch (e) { swallow("ui.message-list.render", e); }
  }

  /** Full repaint: clear, rebuild, then put the reader back where they were. */
  function fullRender(source: unknown[]): void {
    const anchor = scroll.captureAnchor();
    clearUIRows();
    // 4.83: totals are rebuilt from the session being loaded (accumulated per row below) —
    // a refresh/switch used to inherit the previous session's Total.
    helpers.resetTotals();
    totalIn = 0;
    totalOut = 0;
    const sink: RenderSink = { els: [], rows: [] };
    let tail: RenderTail = { hostIdx: source.length, pending: [] };
    try { tail = renderRange(source, 0, source.length, sink); } catch (e) { swallow("ui.message-list.render", e); }
    // Leftover panels at the end of the stream (the turn was interrupted / never produced a
    // final answer): one trailing row hosts them, so "tools ran but nothing shows" can't happen.
    if (tail.pending.length) {
      try {
        const r2 = rows.makeRow("assistant", QUIET);
        flushTurns(r2.rowEl, tail.pending);
        rows.settleSynthetic(r2);
      } catch (e) { swallow("ui.message-list.render", e); }
    }
    applyRecords(sink.rows);
    lastSource = source;
    scroll.restoreAnchor(anchor, "sidx");
  }

  /**
   * Incremental apply: `source.slice(count)` is exactly what is already on screen, so only the
   * missing prefix is built and moved above the first existing row. The old rows keep their nodes
   * (no flash, no scroll jump), but their session index and running totals move by the prefix.
   */
  function applyPrefix(source: unknown[], count: number): void {
    const anchor = scroll.captureAnchor();
    const oldRows = rendered;
    const oldIn = totalIn;
    const oldOut = totalOut;
    // The prefix pass accumulates from zero so its own rows show the right running totals; the
    // suffix total is added back when the pass ends.
    helpers.resetTotals();
    totalIn = 0;
    totalOut = 0;
    const sink: RenderSink = { els: [], rows: [] };
    let tail: RenderTail = { hostIdx: count, pending: [] };
    try { tail = renderRange(source, 0, count, sink); } catch (e) { swallow("ui.message-list.render", e); }
    const prefixIn = totalIn;
    const prefixOut = totalOut;
    // Existing rows now start `count` messages later: re-stamp sidx (retry/delete truncate by it)
    // and shift their running totals by the prefix's contribution.
    for (let i = 0; i < oldRows.length; i++) {
      const rec = oldRows[i];
      rec.sidx += count;
      try { rec.el.dataset.sidx = String(rec.sidx); } catch (e) { swallow("ui.message-list.render", e); }
      if (!rec.showStats) continue;
      rec.cumIn += prefixIn;
      rec.cumOut += prefixOut;
      rec.stats.textContent = rec.role === "user"
        ? mlStatsLineUser(rec.inEst, rec.cumIn)
        : mlStatsLineAssistant(rec.outEst, rec.cumOut);
    }
    applyRecords(sink.rows.concat(oldRows));
    if (tail.pending.length) finishCutRound(source, tail.hostIdx, tail.pending);
    // The row factory appends before the spacer; move the prefix rows above the first row that was
    // already there. `firstRowEl` (not `oldRows[0]`) because the boundary message may have been a
    // skipped tool row or a synthetic host row from an earlier apply.
    const insertBefore = firstRowEl();
    if (insertBefore) {
      for (let i = 0; i < sink.els.length; i++) {
        const el = sink.els[i];
        if (!isChild(el)) continue; // settled synthetic rows are gone on purpose
        moveBefore(el, insertBefore);
      }
    }
    // Hand the whole-session total back to the host accumulator, so live turns continue correctly.
    helpers.addInEstimate(oldIn);
    helpers.addOutEstimate(oldOut);
    totalIn = prefixIn + oldIn;
    totalOut = prefixOut + oldOut;
    lastSource = source;
    scroll.restoreAnchor(anchor, "element");
  }

  /** The one history apply: incremental when the rows are the suffix, full (anchored) otherwise. */
  function applySessionHistory(list: unknown[] | null | undefined): void {
    // Snapshot the array: a live turn may push into the caller's array (state.session is the same
    // reference), and `lastSource` must keep the shape this pass actually rendered.
    const source = Array.isArray(list) ? list.slice() : [];
    const plan = mlPlanHistoryMerge(lastSource, source);
    if (plan.kind === "prefix" && rendered.length) {
      applyPrefix(source, plan.count);
      return;
    }
    fullRender(source);
  }

  return {
    clearUIRows: clearUIRows,
    applySessionHistory: applySessionHistory,
    renderSession: applySessionHistory,
  };
}
