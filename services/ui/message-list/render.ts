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
 * @module services/ui/message-list/render
 */
import type { MessageListDeps, MessageListEl } from "./deps";
import { messageListElOf } from "./deps";
import type { MessageListHost } from "./deps";
import type { RowsPort } from "./rows";
import { mlCollectToolTurn, mlEmptyShell, mlSpeakerCard, mlStatsLineAssistant, mlStatsLineUser } from "../message-list";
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

/** The renderer's surface (the two names the page calls). */
export interface RenderPort {
  clearUIRows(): void;
  renderSession(list: unknown[] | null | undefined): void;
}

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
 * @param helpers - the host's render helpers with the soft-degrade defaults.
 * @returns The renderer port.
 */
export function createRenderPort(
  deps: MessageListDeps,
  chatEl: MessageListEl | null,
  spacerEl: MessageListEl | null,
  rows: RowsPort,
  helpers: RenderHelpers,
): RenderPort {
  function clearUIRows(): void {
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

  // ── A22b(2): session messages → DOM rows (moved wholesale from engine/app.js 2026-11-12) ──
  // Only "projected array → rows"; the field whitelist lives in chat/context.js
  // (toRenderableMessages) and the canonical session reference stays with app.js (turn
  // lifecycle). Input must already be whitelisted; this loop is read-only.
  function renderSession(list: unknown[] | null | undefined): void {
    const source = Array.isArray(list) ? list : [];
    clearUIRows();
    // 4.83: totals are rebuilt from the session being loaded (accumulated per row below) —
    // a refresh/switch used to inherit the previous session's Total.
    helpers.resetTotals();
    let roundNo = 0;
    // 2026-09-14: agent tool rounds do not get rows — they accumulate into ONE process panel
    // attached to the final answer that follows (aligned with ZCode: process collapses above
    // the answer, one block per turn).
    let pendingTurns: MlToolTurn[] = [];
    function flushTurnsInto(rowEl: MessageListEl): void {
      if (!rowEl || !pendingTurns.length) return;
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
          steps.renderTurn.call(steps, bubble, { rounds: pendingTurns.slice() });
        }
      } catch (e) { swallow("ui.message-list.render", e); }
      pendingTurns = [];
    }
    for (let i = 0; i < source.length; i++) {
      const m = source[i];
      const rec = recOf(m);
      if (rec.role === "tool") continue;
      // Tool round: fold into a pending panel, no row. The collector pairs each call with the
      // tool results that immediately follow and merges the _tool metadata over wire JSON.
      {
        const collected = mlCollectToolTurn(source, i, roundNo + 1);
        if (collected) {
          roundNo++;
          pendingTurns.push(collected.turn);
          i = collected.end - 1; // loop's ++i lands on the first message after the round
          continue;
        }
      }
      // 2026-10-08 fix: the process panel may only attach to an AI row. The old version
      // flushed into every row, so a history shape of tool round followed directly by a user
      // message (common after interrupting half a turn) mounted the panel onto the USER row.
      // Now a synthetic AI row is inserted first to host the panel, preserving "process
      // belongs to the previous turn" positioning.
      let r;
      if (rec.role === "user") {
        if (pendingTurns.length) {
          try {
            const r0 = rows.makeRow("assistant");
            flushTurnsInto(r0.rowEl);
            // 2026-11-12: if the synthetic row ended up with nothing attached (no panel, no
            // prose), remove the whole row — hiding the bubble alone left avatar+name, an
            // "empty message" in history.
            rows.settleSynthetic(r0);
          } catch (e) { swallow("ui.message-list.render", e); }
        }
        r = rows.makeRow("user");
      } else {
        // 2026-11-12: an empty assistant shell persisted after navigation/system reclamation
        // (no prose, no thinking, no attachments) gets no row — it used to render as a bare
        // avatar+name "empty message" and split panels from their answers.
        const emptyShell = mlEmptyShell(m);
        if (emptyShell && !pendingTurns.length) continue;
        r = rows.makeRow("assistant");
        if (!rec._uiOnly) flushTurnsInto(r.rowEl);
      }
      // 2026-10-08: stamp the real session index on the row — tool rounds fold into the
      // following answer, so DOM row order is NOT the session index. Retry/delete truncate by
      // this index or they clip the wrong span and leave dangling tool_calls on disk (the
      // "every request 400s after restart" root cause).
      try {
        r.rowEl.dataset.sidx = String(i);
      } catch (e) { swallow("ui.message-list.render", e); }
      const visText = rec.content;
      // Bug3 fix: agent replies render through Markdown (textContent would show the restored
      // <table class="md-table"> markup as literal text).
      if (rec.role === "assistant") domSvc.setHtml(r.bubble, domSvc.htmlTrusted(helpers.renderMarkdown(visText), "sanitizer:renderMarkdownSafe"));
      else r.bubble.textContent = visText === null ? null : String(visText);
      // 2026-09-14: restore attachments (chips immediately; image cards fetch their Blob from
      // IndexedDB asynchronously).
      const files = Array.isArray(rec.files) ? rec.files : [];
      const images = Array.isArray(rec.images) ? rec.images : [];
      if ((rec.role === "user" || rec.role === "assistant") && (files.length || images.length)) {
        helpers.renderAttachments(r.bubble, { files: rec.files, images: rec.images });
        if (rec.role === "assistant" && !String(rec.content || "").trim()) r.bubble.style.display = "none";
      }
      if (rec.role === "user") helpers.applyUserFold(r.bubble); // long-message fold, attachments or not
      // 4.83: rebuild the per-row context stats — a restore used to wipe them entirely, so a
      // refresh/switch lost the whole "context stats" display. Content is in the session:
      // re-estimate precisely and continue the totals; real usage is unrecoverable, so AI
      // rows show the "Output(estimated)" convention (same format as the live free path).
      if (rec.role === "user") {
        const inEst = helpers.estimateTokens(rec.content) + helpers.attFileTokens({ files: rec.files });
        r.stats.textContent = mlStatsLineUser(inEst, helpers.addInEstimate(inEst));
      } else if (rec.role === "assistant") {
        const outEst = helpers.estimateTokens(rec.content);
        r.stats.textContent = mlStatsLineAssistant(outEst, helpers.addOutEstimate(outEst));
      } else {
        r.stats.textContent = "";
      }
      if (rec._uiOnly) r.stats.textContent = "";
      if (rec.reasoning_content && r.reasoning) {
        const target = messageListElOf(r.reasoning.querySelector(".reasoning-text"));
        if (target) target.textContent = String(rec.reasoning_content);
        helpers.applyThinkDisplay(r.reasoning); // 4.70: restored thinking obeys the display setting too
      }
      if (rec.role === "assistant" && rec.speakerName) {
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
    }
    // Leftover panels at the end of the stream (the turn was interrupted / never produced a
    // final answer): one trailing row hosts them, so "tools ran but nothing shows" can't happen.
    if (pendingTurns.length) {
      try {
        const r2 = rows.makeRow("assistant");
        flushTurnsInto(r2.rowEl);
        rows.settleSynthetic(r2);
      } catch (e) { swallow("ui.message-list.render", e); }
    }
  }

  return { clearUIRows: clearUIRows, renderSession: renderSession };
}
