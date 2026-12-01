/**
 * The sticky group header: the first five avatars, the "+N" overflow, the name and the ⋯ menu.
 *
 * It lives inside `#chat` as the first child and survives `clearUIRows` (the renderer's whitelist
 * names it). It disappears entirely when the group is no longer active, and it is re-created on the
 * two events that can change membership.
 * @module services/ui/wechat-group/header
 */
import type { WechatGroupDeps } from "./deps";
import { wgElOf } from "./deps";
import type { GroupPort } from "./group";
import { WG_STYLE_ID, wechatGroupCss } from "./styles";
import { wgHeaderHtml } from "../wechat-group";

/** The header port: one paint, callable from the product's events. */
export interface HeaderPort {
  renderHeader(): void;
}

/**
 * Build the header renderer.
 * @param deps - the slice's platform surface.
 * @param group - the name/cards/active lifecycle.
 * @param openBuilder - the builder's entry (the menu's "manage" item).
 * @returns The header port.
 */
export function createHeaderPort(deps: WechatGroupDeps, group: GroupPort, openBuilder: () => void): HeaderPort {
  function ensureStyles(): void {
    if (deps.byId(WG_STYLE_ID)) return;
    const style = deps.make("style");
    style.id = WG_STYLE_ID;
    style.textContent = wechatGroupCss();
    deps.doc.head.appendChild(style);
  }

  function renderHeader(): void {
    const chatEl = deps.byId("chat");
    if (!chatEl) return;
    let header = deps.byId("wechatGroupHeader");
    if (!group.groupActive()) {
      if (header && header.parentNode) header.parentNode.removeChild(header);
      return;
    }
    ensureStyles();
    if (!header) {
      header = deps.make("div");
      header.id = "wechatGroupHeader";
      chatEl.insertBefore(header, chatEl.firstChild);
    } else if (header !== chatEl.firstChild) {
      chatEl.insertBefore(header, chatEl.firstChild);
    }
    const cards = group.sceneCards();
    const name = group.getGroupName() || "群聊";
    header.innerHTML = wgHeaderHtml(cards, name, (s) => deps.esc(s));
    const menu = wgElOf(header.querySelector("#wgMenu"));
    const menuBtn = wgElOf(header.querySelector("#wgMenuBtn"));
    if (menuBtn) {
      menuBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        if (menu) menu.classList.toggle("open");
      });
    }
    const mb = wgElOf(header.querySelector("#wgManageBtn"));
    if (mb) mb.addEventListener("click", () => openBuilder());
    const lb = wgElOf(header.querySelector("#wgLeaveBtn"));
    if (lb) {
      lb.addEventListener("click", () => {
        const multi = deps.multi();
        if (multi && multi.setMulti) multi.setMulti(false);
        renderHeader();
      });
    }
  }

  return { renderHeader: renderHeader };
}
