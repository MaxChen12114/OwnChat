/**
 * Composer input rules, minus the DOM: which shape the send button takes, where an `@` mention query
 * begins and ends, how a picked name is written back, how the candidate list is filtered and
 * stepped, how the keyboard inset is measured and where the popup is placed.
 *
 * Three rules carry the history:
 *  - An `@` opens the popup only at a line start or after whitespace, so an address (`a@b`) never
 *    turns into a mention query.
 *  - The send button becomes stop only while a turn runs **and** the box is empty. Text in the box
 *    means the press is an interjection, not an interrupt — the same button, two meanings.
 *  - The keyboard inset is clamped at 0 and rounded: an unbounded negative value would lift the
 *    composer off-screen on the WebViews that shrink the layout viewport instead of the visual one.
 *
 * Everything here is pure. The caller owns the textarea, the popup node, the CSS variable and the
 * "value unchanged, skip the write" decision — that last one is state, not a rule.
 *
 * The DOM half (the send button, the keyboard inset, the `@` popup and the voice session) lives in
 * the `composer/` directory behind one resolved platform object; this file keeps the rules and
 * assembles them into the `create(host)` product the page calls. `tooling/l0/emit.mjs` stitches the
 * host and its modules into the same IIFE the old 469-line script produced, so the frozen `__composer`
 * keeps its exact key set.
 * @module services/ui/composer
 */
import type { ComposerDeps, El } from "./composer/deps";
import { elOf } from "./composer/deps";
import { mountSendButton } from "./composer/send-button";
import { mountKeyboard } from "./composer/keyboard";
import { mountMention } from "./composer/mention";
import type { MentionKeyEvent } from "./composer/mention";
import { mountPhone } from "./composer/phone";
import { mountVoice } from "./composer/voice";

/** What the send button means right now. */
export type ComposerSendMode = "stop" | "send";

/** The `@` fragment under the caret: `start`/`end` bracket the name, the `@` sits at `start - 1`. */
export interface ComposerMentionQuery {
  query: string;
  start: number;
  end: number;
}

/** The only card fields the mention popup depends on. */
export interface ComposerCard {
  name?: string;
  icon?: string;
}

export interface ComposerInsertion {
  value: string;
  caret: number;
}

export interface ComposerMenuColors {
  background: string;
  border: string;
  color: string;
  highlight: string;
}

/** Line start or whitespace, then `@`, then a run with no whitespace and no second `@`. */
const MENTION_QUERY_RE = /(^|\s)@([^\s@]*)$/;

export function composerSendMode(running: boolean, value: string): ComposerSendMode {
  const hasText = String(value || "").trim().length > 0;
  return running && !hasText ? "stop" : "send";
}

export function composerAtQuery(value: string, caret: number): ComposerMentionQuery | null {
  const text = String(value || "");
  const pos = typeof caret === "number" && caret >= 0 ? caret : 0;
  const left = text.slice(0, pos);
  const m = MENTION_QUERY_RE.exec(left);
  if (!m) return null;
  const query = m[2];
  return { query: query, start: pos - query.length - 1, end: pos };
}

/**
 * Candidates for the popup. An empty query keeps every truthy card; a query keeps cards whose name
 * contains it, case-insensitively, and drops nameless ones (they cannot be matched or inserted).
 */
export function composerFilterCards(cards: ComposerCard[], query: string): ComposerCard[] {
  const q = String(query || "").toLowerCase();
  const out: ComposerCard[] = [];
  for (const card of cards || []) {
    if (!card) continue;
    if (q) {
      const name = typeof card.name === "string" ? card.name : "";
      if (!name || name.toLowerCase().indexOf(q) < 0) continue;
    }
    out.push(card);
  }
  return out;
}

/**
 * Writes `@name ` over the query fragment and leaves the text after the caret untouched. Returns
 * `null` when there is nothing to replace (no query, or a card without a name).
 */
export function composerMentionInsertion(
  value: string,
  range: ComposerMentionQuery,
  name: string,
): ComposerInsertion | null {
  if (!range) return null;
  const text = String(value || "");
  const insert = "@" + String(name || "") + " ";
  if (!String(name || "").length) return null;
  const before = text.slice(0, range.start);
  const after = text.slice(range.end);
  return { value: before + insert + after, caret: (before + insert).length };
}

/** Arrow-key stepping over the candidate list; both directions wrap, an out-of-range index restarts. */
export function composerStepIndex(index: number, length: number, delta: number): number {
  if (!length || length < 1) return -1;
  const from = index >= 0 && index < length ? index : 0;
  return (((from + delta) % length) + length) % length;
}

/**
 * Keyboard inset in CSS pixels. `offsetTop` is the visual viewport's own scroll offset — without it
 * a page scrolled under a shrunken viewport reports an inset that scrolls the composer twice.
 */
export function composerKbInset(innerHeight: number, viewportHeight: number, viewportOffsetTop: number): number {
  const raw = (Number(innerHeight) || 0) - (Number(viewportHeight) || 0) - (Number(viewportOffsetTop) || 0);
  return Math.max(0, Math.round(raw));
}

/**
 * Popup placement in page coordinates. Prefers sitting above the box; flips below when the top edge
 * would be clipped by the viewport's 8px margin. `menuHeight` falls back to 200 when the node has
 * not been measured yet.
 */
export function composerMenuPlacement(
  rectTop: number,
  rectBottom: number,
  rectLeft: number,
  menuHeight: number,
  scrollY: number,
  scrollX: number,
): { top: number; left: number } {
  const h = Number(menuHeight) > 0 ? Number(menuHeight) : 200;
  let top = (Number(rectTop) || 0) - h - 6;
  if (top < 8) top = (Number(rectBottom) || 0) + 6;
  return { top: top + (Number(scrollY) || 0), left: (Number(rectLeft) || 0) + (Number(scrollX) || 0) };
}

/** The popup palette as a light/dark pair; both schemes are declared here so neither can drift. */
export function composerMenuColors(light: boolean): ComposerMenuColors {
  return light
    ? { background: "#ffffff", border: "1px solid #ddd", color: "#222", highlight: "#eaeaea" }
    : { background: "#1c1c22", border: "1px solid #3a3a44", color: "#eee", highlight: "#33333d" };
}

/* ── Product assembly ────────────────────────────────────────────────────────────────────── */

/**
 * The host ports a page supplies to `create`. Every member but the accessors is optional: a shell
 * without a group chat or a send button still gets a working textarea.
 */
export interface ComposerHost {
  getInput?(): El | null;
  getComposer?(): El | null;
  getSendBtn?(): El | null;
  sendIconHtml?: string;
  stopIconHtml?: string;
  isAgentRunning?(): boolean;
  onLayoutChange?(): void;
  isGroupChatActive?(): boolean;
  getSceneCards?(): ComposerCard[];
}

/** The instance `create` returns; the key set is frozen (page code destructures it). */
export interface ComposerApi {
  updateSendBtnState(): void;
  /** The app accepted the turn and cleared the box; collapse the empty phone card. */
  noteSendCommitted(): void;
  wireInput(): void;
  setupResizeObserver(): void;
  setupViewportListener(): void;
  setupWindowResize(): void;
  syncKbVar(): void;
  updateAtMenu(): void;
  closeAtMenu(): void;
  mentionKeydown(event: MentionKeyEvent): boolean;
  insertMention(card: ComposerCard | null): void;
  wireMention(): void;
  setupVoiceInput(): El | null;
  _mentionDebug(): { open: boolean; count: number; index: number };
  _debugKb(): number;
}

/** The product the adapter publishes: only `create`, exactly like the old global. */
export interface ComposerProduct {
  create(host?: ComposerHost): ComposerApi;
}

/**
 * Build the composer product from resolved platform dependencies.
 *
 * The four mounts are per-instance state (a page may call `create` once, but the modules own no
 * module-level state besides immutable strings), and the voice button is mounted here because that
 * is what the old closure did at the end of `create` — a second create must mount its own.
 * @param deps - the platform object resolved by tooling/l0/wiring/composer.js.
 * @returns The `create` product.
 */
function createComposer(deps: ComposerDeps): ComposerProduct {
  function create(host?: ComposerHost): ComposerApi {
    const h = host || {};
    const inputEl = typeof h.getInput === "function" ? h.getInput() : null;
    const composerEl = typeof h.getComposer === "function" ? h.getComposer() : null;
    const sendBtn = typeof h.getSendBtn === "function" ? h.getSendBtn() : null;
    const sendIconHtml = h.sendIconHtml || "";
    const stopIconHtml = h.stopIconHtml || "";
    const isAgentRunning = typeof h.isAgentRunning === "function" ? h.isAgentRunning : function () { return false; };
    const onLayoutChange = typeof h.onLayoutChange === "function" ? h.onLayoutChange : function () {};
    const isGroupChatActive = typeof h.isGroupChatActive === "function" ? h.isGroupChatActive : function () { return false; };
    const getSceneCards = typeof h.getSceneCards === "function" ? h.getSceneCards : function () { return []; };

    const send = mountSendButton(deps, {
      input: inputEl,
      send: sendBtn,
      sendIconHtml: sendIconHtml,
      stopIconHtml: stopIconHtml,
      isAgentRunning: isAgentRunning,
      onLayoutChange: onLayoutChange,
    });
    const keyboard = mountKeyboard(deps, { composer: composerEl, onLayoutChange: onLayoutChange });
    const mention = mountMention(deps, { input: inputEl, isGroupChatActive: isGroupChatActive, getSceneCards: getSceneCards });
    // The phone presentation (collapsed bar / expanded card / voice panel) owns the mobile order
    // and the state attribute; voice.ts reports its panel transitions into it.
    const doc = deps.doc;
    const byId = (id: string): El | null => {
      try {
        return doc && typeof doc.getElementById === "function" ? doc.getElementById(id) : null;
      } catch (e) {
        return null;
      }
    };
    const phone = mountPhone(deps, {
      input: inputEl,
      composer: composerEl,
      attach: byId("composerAttachBtn"),
      file: byId("composerAttachInput"),
      think: byId("thinkToggle"),
      send: sendBtn,
      panelNode: () => {
        if (!composerEl) return null;
        if (typeof composerEl.querySelector === "function") {
          return elOf(composerEl.querySelector(".voice-panel"));
        }
        const kids = composerEl.children;
        const len = kids ? kids.length : 0;
        for (let i = 0; i < len; i++) {
          const kid = elOf(kids[i]);
          if (kid && kid.className === "voice-panel") return kid;
        }
        return null;
      },
    });
    const voice = mountVoice(deps, { input: inputEl, composer: composerEl, send: sendBtn, phone: phone });

    // Mounted at boot: every app shell calls create() early, and index.html stays free of a
    // control most platforms cannot honour. Failure is contained — a missing media query or a
    // hostile WebView must not take the composer down with it.
    try {
      voice.setupVoiceInput();
    } catch (e) { swallow("ui.composer", e); }
    // Even a host without Web Speech gets the collapsed phone bar (attach + placeholder).
    try {
      phone.applyLayout();
    } catch (e) { swallow("ui.composer", e); }

    return {
      updateSendBtnState: send.updateSendBtnState,
      noteSendCommitted: phone.noteSendCommitted,
      wireInput: send.wireInput,
      setupResizeObserver: keyboard.setupResizeObserver,
      setupViewportListener: keyboard.setupViewportListener,
      setupWindowResize: keyboard.setupWindowResize,
      syncKbVar: keyboard.syncKbVar,
      updateAtMenu: mention.updateAtMenu,
      closeAtMenu: mention.closeAtMenu,
      mentionKeydown: mention.mentionKeydown,
      insertMention: mention.insertMention,
      wireMention: mention.wireMention,
      setupVoiceInput: voice.setupVoiceInput,
      _mentionDebug: mention.debug,
      _debugKb: keyboard.lastKb,
    };
  }

  return { create: create };
}
