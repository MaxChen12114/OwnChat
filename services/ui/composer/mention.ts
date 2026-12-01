/**
 * The `@` mention popup: query detection, candidate filtering, the palette, keyboard stepping and
 * writing the picked name back into the textarea.
 *
 * The rules live in services/ui/composer.ts (`composerAtQuery` / `composerFilterCards` /
 * `composerMentionInsertion` / `composerStepIndex` / `composerMenuPlacement` / `composerMenuColors`);
 * this module owns the node, the index and the listeners. Two invariants the old wiring kept:
 * `mentionKeydown` returns true only when the popup consumed the key (the host must still send on
 * Enter otherwise), and Enter/Tab insert the highlighted card, not the first one.
 * @module services/ui/composer/mention
 */
import { composerAtQuery, composerFilterCards, composerMenuColors, composerMentionInsertion } from "../composer";
import type { ComposerCard } from "../composer";
import { composerMenuPlacement, composerStepIndex } from "../composer";
import type { ComposerDeps, El } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The popup's inline palette; a plain box on purpose, themed at open time by the host rule. */
const AT_MENU_CSS = "position:absolute;z-index:9999;min-width:160px;max-width:280px;max-height:240px;"
  + "overflow:auto;border-radius:10px;padding:4px;display:none;box-shadow:0 8px 24px rgba(0,0,0,.35);";

/** One popup row: the card the host supplied and the node that renders it. */
interface AtItem {
  card: ComposerCard;
  el: El;
}

/** The key the mention cursor reacts to; `mentionKeydown` receives the host's real event. */
export interface MentionKeyEvent {
  key: string;
  preventDefault(): void;
}

/** The host ports the popup needs. */
export interface MentionPorts {
  input: El | null;
  isGroupChatActive(): boolean;
  getSceneCards(): ComposerCard[];
}

/** The mention surface the shell returns to its caller. */
export interface MentionApi {
  updateAtMenu(): void;
  closeAtMenu(): void;
  /** True only when the popup consumed the key. */
  mentionKeydown(event: MentionKeyEvent): boolean;
  insertMention(card: ComposerCard | null): void;
  wireMention(): void;
  /** Diagnostic snapshot (frozen `_mentionDebug`). */
  debug(): { open: boolean; count: number; index: number };
}

/**
 * @param deps - the resolved dependency object.
 * @param ports - the textarea, the group-chat gate and the scene-card source.
 * @returns The popup surface.
 */
export function mountMention(deps: ComposerDeps, ports: MentionPorts): MentionApi {
  const doc = deps.doc;
  const inputEl = ports.input;
  const isGroupChatActive = ports.isGroupChatActive;
  const getSceneCards = ports.getSceneCards;

  let atMenu: El | null = null;
  let atItems: AtItem[] = [];
  let atIndex = -1;
  let atOpen = false;

  function ensureAtMenu(): El {
    if (atMenu) return atMenu;
    const menu = doc.createElement("div");
    menu.id = "atMentionMenu";
    menu.style.cssText = AT_MENU_CSS;
    doc.body.appendChild(menu);
    atMenu = menu;
    return menu;
  }

  function isLightTheme(): boolean {
    const viaTheme = deps.themeLight();
    if (viaTheme !== null) return !!viaTheme;
    return deps.storedThemeIsLight();
  }

  function highlightAt(): void {
    const colors = composerMenuColors(isLightTheme());
    atItems.forEach(function (it, i) {
      it.el.style.background = i === atIndex ? colors.highlight : "transparent";
    });
  }

  function setAtIndex(i: number): void {
    atIndex = i;
    highlightAt();
  }

  function closeAtMenu(): void {
    if (atMenu) atMenu.style.display = "none";
    atOpen = false;
    atItems = [];
    atIndex = -1;
  }

  function positionAtMenu(): void {
    if (!atMenu) return;
    const r = inputEl.getBoundingClientRect();
    const at = composerMenuPlacement(r.top, r.bottom, r.left, atMenu.offsetHeight, deps.scrollY(), deps.scrollX());
    atMenu.style.top = at.top + "px";
    atMenu.style.left = at.left + "px";
  }

  function openAtMenu(cards: ComposerCard[]): void {
    const menu = ensureAtMenu();
    const colors = composerMenuColors(isLightTheme());
    menu.style.background = colors.background;
    menu.style.border = colors.border;
    menu.style.color = colors.color;
    domSvc.clear(menu);
    atItems = [];
    cards.forEach(function (card, i) {
      const it = doc.createElement("div");
      it.style.cssText = "display:flex;align-items:center;gap:8px;padding:6px 8px;border-radius:7px;cursor:pointer;font-size:14px;white-space:nowrap;";
      const ico = doc.createElement("span");
      ico.textContent = card.icon || "🙂";
      ico.style.flexShrink = "0";
      const nm = doc.createElement("span");
      nm.textContent = card.name;
      nm.style.cssText = "overflow:hidden;text-overflow:ellipsis;";
      it.appendChild(ico);
      it.appendChild(nm);
      it.addEventListener("mousedown", function (e) {
        e.preventDefault();
        insertMention(card);
      });
      it.addEventListener("mouseenter", function () {
        setAtIndex(i);
      });
      menu.appendChild(it);
      atItems.push({ card: card, el: it });
    });
    atIndex = 0;
    highlightAt();
    menu.style.display = "block";
    atOpen = true;
    positionAtMenu();
  }

  function insertMention(card: ComposerCard | null): void {
    const q = composerAtQuery((inputEl && inputEl.value) || "", inputEl.selectionStart || 0);
    if (!q || !card) {
      closeAtMenu();
      return;
    }
    const out = composerMentionInsertion(inputEl.value || "", q, card.name);
    if (!out) {
      closeAtMenu();
      return;
    }
    inputEl.value = out.value;
    try {
      inputEl.setSelectionRange(out.caret, out.caret);
    } catch (e) { swallow("ui.composer.mention", e); }
    closeAtMenu();
    inputEl.focus();
    const ev = deps.makeEvent("input");
    if (ev) {
      try {
        inputEl.dispatchEvent(ev);
      } catch (e) { swallow("ui.composer.mention", e); }
    }
  }

  function updateAtMenu(): void {
    if (!isGroupChatActive()) {
      closeAtMenu();
      return;
    }
    const q = composerAtQuery((inputEl && inputEl.value) || "", inputEl.selectionStart || 0);
    if (!q) {
      closeAtMenu();
      return;
    }
    let cards: ComposerCard[] = [];
    try {
      cards = getSceneCards() || [];
    } catch (e) { swallow("ui.composer.mention", e); }
    const filtered = composerFilterCards(cards, q.query);
    if (!filtered.length) {
      closeAtMenu();
      return;
    }
    openAtMenu(filtered);
  }

  function keydown(e: MentionKeyEvent): boolean {
    if (!atOpen || !atItems.length) return false;
    if (e.key === "ArrowDown") {
      e.preventDefault();
      atIndex = composerStepIndex(atIndex, atItems.length, 1);
      highlightAt();
      return true;
    }
    if (e.key === "ArrowUp") {
      e.preventDefault();
      atIndex = composerStepIndex(atIndex, atItems.length, -1);
      highlightAt();
      return true;
    }
    if (e.key === "Enter" || e.key === "Tab") {
      e.preventDefault();
      const it = atItems[atIndex] || atItems[0];
      if (it) insertMention(it.card);
      return true;
    }
    if (e.key === "Escape") {
      e.preventDefault();
      closeAtMenu();
      return true;
    }
    return false;
  }

  function wireMention(): void {
    if (!inputEl) return;
    inputEl.addEventListener("input", updateAtMenu);
    // mousedown on a row runs before blur; the delay only covers pointer routes that blur first.
    inputEl.addEventListener("blur", function () {
      setTimeout(closeAtMenu, 150);
    });
  }

  return {
    updateAtMenu: updateAtMenu,
    closeAtMenu: closeAtMenu,
    mentionKeydown: keydown,
    insertMention: insertMention,
    wireMention: wireMention,
    debug() {
      return { open: atOpen, count: atItems.length, index: atIndex };
    },
  };
}
