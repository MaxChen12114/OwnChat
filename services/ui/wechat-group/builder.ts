/**
 * The group builder modal: the card grid, the name field, the selection count and the create gate.
 *
 * The selection is a `Set` of card ids and every toggle goes through the engine's `wgToggle` (the
 * input is never mutated, and the caller owns the Set — that is what keeps a duplicate id from
 * doubling a member). The card is created only when at least two members are selected.
 * @module services/ui/wechat-group/builder
 */
import type { WechatGroupDeps, WgEl } from "./deps";
import { wgElOf } from "./deps";
import type { GroupPort } from "./group";
import { WG_STYLE_ID, wechatGroupCss } from "./styles";
import { wgBuilderHtml, wgCanCreate, wgCountText, wgToggle } from "../wechat-group";
import type { WgCard } from "../wechat-group";

/** The builder port the header's "manage" item and the console button call. */
export interface BuilderPort {
  ensureBuilder(): WgEl | null;
  closeBuilder(): void;
  updateCount(): void;
  openBuilder(): void;
  renderBuilder(): void;
  /** The current selection (the product's `openBuilder` seeds it from the scene). */
  selection(): string[];
}

/**
 * Build the builder modal.
 * @param deps - the slice's platform surface.
 * @param group - the name/cards/enter lifecycle.
 * @returns The builder port.
 */
export function createBuilderPort(deps: WechatGroupDeps, group: GroupPort): BuilderPort {
  let mask: WgEl | null = null;
  let selection = new Set<string>();

  function ensureStyles(): void {
    if (deps.byId(WG_STYLE_ID)) return;
    const style = deps.make("style");
    style.id = WG_STYLE_ID;
    style.textContent = wechatGroupCss();
    deps.doc.head.appendChild(style);
  }

  function ensureBuilder(): WgEl | null {
    if (mask) return mask;
    ensureStyles();
    const created = deps.make("div");
    created.id = "wgMask";
    created.addEventListener("click", (e) => {
      if (e.target === created) closeBuilder();
    });
    const panel = deps.make("div");
    panel.id = "wgPanel";
    created.appendChild(panel);
    const body = deps.body();
    if (body) body.appendChild(created);
    mask = created;
    return mask;
  }

  function closeBuilder(): void {
    if (mask) mask.classList.remove("open");
  }

  function updateCount(): void {
    const el = deps.byId("wgCount");
    if (el) el.textContent = wgCountText(selection.size);
    const go = deps.byId("wgCreate");
    if (go) go.disabled = !wgCanCreate(selection.size);
  }

  function openBuilder(): void {
    if (!group.allCards().length) {
      deps.alert(deps.t("wechatGroup.noCards"));
      return;
    }
    ensureBuilder();
    const multi = deps.multi();
    selection = new Set((multi && multi.getSceneIds ? multi.getSceneIds() : null) || []);
    renderBuilder();
    if (mask) mask.classList.add("open");
  }

  function renderBuilder(): void {
    const panel = deps.byId("wgPanel");
    if (!panel) return;
    const cards: WgCard[] = group.allCards();
    panel.innerHTML = wgBuilderHtml(cards, Array.from(selection), group.getGroupName(), (s) => deps.esc(s));
    updateCount();
    const cardEls = panel.querySelectorAll(".wg-card");
    for (let i = 0; i < cardEls.length; i++) {
      const el = wgElOf(cardEls[i]);
      if (!el) continue;
      el.addEventListener("click", () => {
        const id = el.dataset.id === undefined ? "" : String(el.dataset.id);
        const on = !selection.has(id);
        selection = new Set(wgToggle(Array.from(selection), id));
        el.classList.toggle("on", on);
        const mark = wgElOf(el.querySelector(".wg-card-mark"));
        if (mark) mark.textContent = on ? "✓" : "+";
        updateCount();
      });
    }
    const cancel = wgElOf(panel.querySelector("#wgCancel"));
    if (cancel) cancel.addEventListener("click", () => closeBuilder());
    const create = wgElOf(panel.querySelector("#wgCreate"));
    if (create) {
      create.addEventListener("click", () => {
        const ids = Array.from(selection);
        if (!wgCanCreate(ids.length)) {
          deps.alert(deps.t("wechatGroup.needTwoMembers"));
          return;
        }
        const nameInput = wgElOf(panel.querySelector("#wgName"));
        const name = nameInput && nameInput.value ? String(nameInput.value) : "";
        group.enterGroup(ids, name.trim());
      });
    }
  }

  function selectionOf(): string[] {
    return Array.from(selection);
  }

  return {
    ensureBuilder: ensureBuilder,
    closeBuilder: closeBuilder,
    updateCount: updateCount,
    openBuilder: openBuilder,
    renderBuilder: renderBuilder,
    selection: selectionOf,
  };
}
