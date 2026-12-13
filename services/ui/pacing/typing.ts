/**
 * The typing row: the "正在输入···" bubble inserted just above the welcome spacer, removed the
 * moment the real reply fires.
 *
 * The row is created fresh for every show and never reused: a burst of sends hides and re-shows it,
 * and a detached node would leave the previous label behind. The scroll only follows when the user
 * is already near the bottom — a mid-transcript reader must not be yanked down.
 *
 * @module services/ui/pacing/typing
 */
import { pacingTypingText } from "../pacing";
import type { PacingDeps } from "./deps";

/** The transcript handles the typing row needs, all host-supplied. */
export interface PacingTranscript {
  /** `#history` — the row is inserted here. */
  getChat(): HTMLElement | null;
  /** The welcome spacer the row sits before. */
  getSpacer(): HTMLElement | null;
  isNearBottom(): boolean;
  scrollToBottom(): void;
}

export interface PacingTypingRow {
  showTyping(label?: string | null): void;
  hideTyping(): void;
}

/**
 * Build the typing-row controller over one transcript and one page.
 * @param deps - page ports (element construction).
 * @param transcript - the host's transcript handles.
 */
export function createPacingTyping(deps: PacingDeps, transcript: PacingTranscript): PacingTypingRow {
  let typingEl: HTMLElement | null = null;

  function showTyping(label?: string | null): void {
    hideTyping();
    const el = deps.make("div");
    el.className = "row ai pacing-typing";
    const av = deps.make("div");
    av.className = "avatar bot";
    const face = deps.make("span");
    face.className = "bot-face";
    face.textContent = "🙂";
    av.appendChild(face);
    const content = deps.make("div");
    content.className = "content";
    const bubble = deps.make("div");
    bubble.className = "bubble ai wechat-typing";
    bubble.textContent = pacingTypingText(label);
    content.appendChild(bubble);
    const head = deps.make("div");
    head.className = "row-head";
    head.appendChild(av);
    el.appendChild(head);
    el.appendChild(content);
    transcript.getChat()!.insertBefore(el, transcript.getSpacer());
    typingEl = el;
    if (transcript.isNearBottom()) transcript.scrollToBottom();
  }

  function hideTyping(): void {
    if (typingEl && typingEl.parentNode) typingEl.parentNode.removeChild(typingEl);
    typingEl = null;
  }

  return { showTyping, hideTyping };
}
