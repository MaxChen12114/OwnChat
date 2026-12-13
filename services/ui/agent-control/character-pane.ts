/**
 * The 角色卡 pane: one model per role-play card.
 *
 * Why this chain is separate from the work pane: role-play identity is the CHARACTER, so her model
 * rides with the card across scenes; work identity is the CONVERSATION. `resolveAgentModel` keeps
 * the two maps from ever reading each other, and this pane mirrors that rule — it only calls
 * `readCharModel` / `writeCharModel`, never the conversation map.
 *
 * Orphan bindings (a card that was deleted) keep a row so the user can clear them; silently
 * dropping one would leave an invisible key in localStorage forever. The page carries one short
 * subtitle only (owner's 2026-12-12 ruling against explanatory copy).
 * @module services/ui/agent-control/character-pane
 */
import type { AgentControlDeps } from "./deps";
import type { CharacterRow } from "./rules";
import { charBindingKeys, characterRows } from "./rules";
import { groupBox, modelSelect, note, paneHead } from "./fields";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

export interface CharacterPane {
  renderCharacterTab(): void;
}

/**
 * Build the pane.
 * @param deps - platform ports.
 * @returns The one renderer the shell calls.
 */
export function createCharacterPane(deps: AgentControlDeps): CharacterPane {
  function modelRow(cid: string, label: string): HTMLElement {
    const row = domSvc.el("div", { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap;" });
    row.appendChild(domSvc.el("span", { style: "font-size:12px;color:var(--muted);min-width:110px;" }, label));
    const at = deps.services.settingsAgentTools;
    const current = at ? at.readCharModel(cid) : "";
    row.appendChild(modelSelect(deps, {
      current: current,
      inheritLabel: "跟随顶栏（默认）",
      onChange: function (value) {
        if (at) at.writeCharModel(cid, value);
      },
    }));
    return row;
  }

  function cardBox(row: CharacterRow): HTMLElement {
    const box = groupBox();
    box.appendChild(domSvc.el("div", { style: "font-size:13px;font-weight:600;" }, row.name));
    box.appendChild(modelRow(row.cid, "这个角色用的模型"));
    return box;
  }

  function renderCharacterTab(): void {
    const root = deps.dom.byId("acBody");
    if (!root) return;
    domSvc.clear(root);
    root.appendChild(paneHead("characters", "角色卡", "每个角色卡绑定自己的模型。"));
    const at = deps.services.settingsAgentTools;
    if (!at) {
      root.appendChild(note("设置服务还没加载：等页面启动完成后再打开这个窗口。"));
      return;
    }
    const store = deps.services.characters;
    if (!store) {
      root.appendChild(note("角色卡服务还没加载：等页面启动完成后再打开这个窗口。"));
      return;
    }
    let raw: unknown = [];
    try {
      raw = store.listAllCards();
    } catch (e) {
      raw = [];
    }
    const cards = characterRows(raw);
    if (!cards.length) {
      root.appendChild(note("还没有角色卡：先在左栏「角色卡」里新建或导入一张。"));
      return;
    }
    const wrap = domSvc.el("div", { style: "display:flex;flex-direction:column;gap:10px;margin-top:4px;" });
    for (let i = 0; i < cards.length; i++) wrap.appendChild(cardBox(cards[i]));

    // Bindings whose card no longer exists: keep them visible so they can be cleared.
    const known = new Set<string>();
    for (let i = 0; i < cards.length; i++) known.add(cards[i].cid);
    const orphanIds = charBindingKeys(at.readCharModels()).filter(function (cid) { return !known.has(cid); });
    if (orphanIds.length) {
      const box = groupBox();
      box.appendChild(domSvc.el("div", { style: "font-size:13px;font-weight:600;" }, "已删除的角色卡"));
      for (let i = 0; i < orphanIds.length; i++) {
        box.appendChild(modelRow(orphanIds[i], orphanIds[i]));
      }
      wrap.appendChild(box);
    }
    root.appendChild(wrap);
  }

  return { renderCharacterTab: renderCharacterTab };
}
