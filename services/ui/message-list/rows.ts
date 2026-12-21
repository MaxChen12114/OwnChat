/**
 * The row factory: one chat row as the renderer and the live turn path expect it.
 *
 * The structure is load-bearing (the whole chat CSS and every row-button/handler depends on it):
 * every row is vertical — `.row-head` owns the avatar + speaker line, `.content` owns the bubble,
 * the collapsed `.reasoning-block` and the stats. The avatar therefore sits ABOVE the bubble
 * (2026-12-11 WorkBuddy layout) instead of indenting it from the side. AI rows put the avatar
 * before the meta; user rows put the meta before the avatar (right-aligned) and carry no reasoning
 * block. The bot avatar's emoji lives in `.bot-face` so the animated blob can be a sibling and
 * textContent writes cannot erase it.
 * The row is inserted before the spacer, and inserting one while the user is near the bottom pulls
 * the view down.
 * @module services/ui/message-list/rows
 */
import type { MessageListDeps, MessageListEl } from "./deps";
import { mlBubbleAction } from "../message-list";
import type { ScrollPort } from "./scroll";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** One rendered chat row; the message-list service owns the markup, the engine reads the handles. */
export interface MessageListRow {
  rowEl: MessageListEl;
  bubble: MessageListEl;
  stats: MessageListEl;
  reasoning: HTMLDetailsElement | null;
}

/** Row options: fishbowl V3 side placement, the moderator centering, and the renderer's quiet
 * mode. */
export interface RowOpts {
  side?: string;
  moderator?: boolean;
  /**
   * Skip the near-bottom auto-scroll. The history renderer builds every row of a repaint in one
   * pass and restores one scroll anchor at the end; letting each row pull the view down would make
   * that anchor meaningless. Live rows (streaming, sends) keep scrolling as before.
   */
  quiet?: boolean;
}

/** The row factory plus the synthetic-row settle used by the tool-panel host rows. */
export interface RowsPort {
  makeRow(role: string, opts?: RowOpts): MessageListRow;
  /** Drop the row entirely, hide just its bubble, or leave it — decided by the engine. */
  settleSynthetic(row: MessageListRow): void;
}

/**
 * Build the row factory over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @param chatEl - the message container (rows go before the spacer).
 * @param spacerEl - the bottom spacer; the insertion anchor.
 * @param scroll - the near-bottom/scroll pair a fresh row uses.
 * @returns The row factory.
 */
export function createRowsPort(
  deps: MessageListDeps,
  chatEl: MessageListEl | null,
  spacerEl: MessageListEl | null,
  scroll: ScrollPort,
): RowsPort {
  // Fishbowl V3: opts.side === "right" adds .side-right to an AI row (moderator commentary hugs
  // the right edge via flex-direction:row-reverse); opts.moderator centers the row.
  function makeRow(role: string, opts?: RowOpts): MessageListRow {
    const row = deps.make("div");
    row.className = "row " + (role === "user" ? "user" : "ai");
    if (opts && opts.side === "right" && role !== "user") row.classList.add("side-right");
    if (opts && opts.moderator) row.classList.add("moderator");
    const avatar = deps.make("div");
    avatar.className = "avatar " + (role === "user" ? "human" : "bot");
    if (role === "user") {
      avatar.textContent = "U";
    } else {
      // The emoji is the no-JS fallback; bot-avatar.js paints the blob as a sibling `.ba`.
      const face = deps.make("span");
      face.className = "bot-face";
      face.textContent = "B";
      avatar.appendChild(face);
    }
    const content = deps.make("div");
    content.className = "content";
    const meta = deps.make("div");
    meta.className = "meta";
    meta.textContent = role === "user" ? "User" : "Bot";
    const head = deps.make("div");
    head.className = "row-head";
    const bubble = deps.make("div");
    bubble.className = "bubble " + (role === "user" ? "user" : "ai");
    const stats = deps.make("div");
    stats.className = "stats";
    let reasoning: HTMLDetailsElement | null = null;
    if (role !== "user") {
      const details = deps.doc.createElement("details");
      details.className = "reasoning-block";
      details.style.display = "none";
      const rsum = deps.doc.createElement("summary");
      // 2026-06-15: linear SVG for the thinking title (matches the topbar ICONS language),
      // replacing the bare 💭 emoji.
      domSvc.setHtml(rsum, domSvc.htmlRaw('<svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;margin-right:6px;"><path d="M9 18h6"/><path d="M10 21h4"/><path d="M12 3a6 6 0 0 0-3.6 10.8c.5.4.9 1 .9 1.7v.5h5.4v-.5c0-.7.4-1.3.9-1.7A6 6 0 0 0 12 3Z"/></svg><span>思考过程</span>'));
      const rtxt = deps.doc.createElement("div");
      rtxt.className = "reasoning-text";
      details.appendChild(rsum);
      details.appendChild(rtxt);
      reasoning = details;
    }
    if (role === "user") {
      head.appendChild(meta);
      head.appendChild(avatar);
    } else {
      head.appendChild(avatar);
      head.appendChild(meta);
    }
    if (reasoning) content.appendChild(reasoning);
    content.appendChild(bubble);
    content.appendChild(stats);
    row.appendChild(head);
    row.appendChild(content);
    if (chatEl) {
      if (spacerEl) chatEl.insertBefore(row, spacerEl);
      else chatEl.appendChild(row);
    }
    if (!opts || !opts.quiet) {
      if (scroll.isNearBottom()) scroll.scrollToBottom();
    }
    return { rowEl: row, bubble: bubble, stats: stats, reasoning: reasoning };
  }

  /** Drop a synthetic host row or hide its bubble when the process panel contributed nothing
   * visible — the engine picked remove vs hide vs keep from the bubble snapshot. */
  function settleSynthetic(row: MessageListRow): void {
    const action = mlBubbleAction(row.bubble ? row.bubble.textContent || "" : "", row.bubble ? row.bubble.children.length : 0);
    if (action === "remove") row.rowEl.remove();
    else if (action === "hide") row.bubble.style.display = "none";
  }

  return { makeRow: makeRow, settleSynthetic: settleSynthetic };
}
