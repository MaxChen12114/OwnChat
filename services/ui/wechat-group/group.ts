/**
 * The group lifecycle: the stored name, the two card lists, the active predicate, the membership
 * diff against the scene and the "enter group" sequence.
 *
 * Entering is an ordered sequence, and the order is the behaviour: the name is persisted, multi mode
 * turns on, membership is applied (removals before additions), the reply style switches to wechat,
 * a running fishbowl is stopped (a running or paused debate must not keep talking over the group),
 * the first member becomes the active character, and only then does the builder close and the header
 * redraw.
 * @module services/ui/wechat-group/group
 */
import type { WechatGroupDeps } from "./deps";
import { WG_LS_NAME, wgDiffMembers, wgGroupName, wgIsGroupActive, wgNameForWrite, wgShouldStopFishbowl } from "../wechat-group";
import type { WgCard } from "../wechat-group";

/** The group lifecycle port shared by the builder and the header. */
export interface GroupPort {
  getGroupName(): string;
  setGroupName(name: string): void;
  allCards(): WgCard[];
  sceneCards(): WgCard[];
  groupActive(): boolean;
  applyMembers(ids: string[]): void;
  enterGroup(ids: string[], name: string): void;
}

/** A card record read as the engine's `WgCard` (the old markup read the same three fields). */
function cardOf(value: unknown): WgCard | null {
  if (!value || typeof value !== "object") return null;
  if (!("id" in value)) return null;
  const card: WgCard = { id: String(value.id) };
  if ("icon" in value && value.icon !== undefined) card.icon = String(value.icon);
  if ("name" in value && value.name !== undefined) card.name = String(value.name);
  return card;
}

/** The two card lists, narrowed to the three members the panel prints. */
function cardsOf(value: unknown): WgCard[] {
  if (!Array.isArray(value)) return [];
  const out: WgCard[] = [];
  for (let i = 0; i < value.length; i++) {
    const card = cardOf(value[i]);
    if (card) out.push(card);
  }
  return out;
}

/**
 * Build the group lifecycle port.
 * @param deps - the slice's platform surface.
 * @param onEntered - runs after the sequence (close the builder, redraw the header).
 * @returns The name/cards/active/diff/enter port.
 */
export function createGroupPort(deps: WechatGroupDeps, onEntered: () => void): GroupPort {
  function getGroupName(): string {
    return wgGroupName(deps.storageGet(WG_LS_NAME));
  }

  function setGroupName(name: string): void {
    deps.storageSet(WG_LS_NAME, wgNameForWrite(name));
  }

  function allCards(): WgCard[] {
    const svc = deps.characters();
    if (!svc || typeof svc.listAllCards !== "function") return [];
    try {
      return cardsOf(svc.listAllCards());
    } catch (e) {
      return [];
    }
  }

  function sceneCards(): WgCard[] {
    const multi = deps.multi();
    if (!multi || typeof multi.getSceneCards !== "function") return [];
    try {
      return cardsOf(multi.getSceneCards());
    } catch (e) {
      return [];
    }
  }

  function groupActive(): boolean {
    const multi = deps.multi();
    const isMulti = !!(multi && typeof multi.isMulti === "function" && multi.isMulti());
    return wgIsGroupActive(isMulti, sceneCards().length);
  }

  function applyMembers(ids: string[]): void {
    const multi = deps.multi();
    if (!multi) return;
    const cur = (multi.getSceneIds ? multi.getSceneIds() : null) || [];
    const plan = wgDiffMembers(ids, cur);
    plan.remove.forEach((id) => {
      if (multi && multi.removeFromScene) multi.removeFromScene(id);
    });
    plan.add.forEach((id) => {
      if (multi && multi.addToScene) multi.addToScene(id);
    });
  }

  function enterGroup(ids: string[], name: string): void {
    const multi = deps.multi();
    if (!multi) {
      deps.alert(deps.t("wechatGroup.moduleNotReady"));
      return;
    }
    setGroupName(name || "");
    if (multi.setMulti) multi.setMulti(true);
    applyMembers(ids);
    try {
      if (!deps.setReplyStyle("wechat")) deps.storageSet("cfw_reply_style_v1", "wechat");
    } catch (e) { swallow("ui.wechat-group.group", e); }
    deps.setReplyStyleSelect("wechat");
    try {
      const fb = deps.fishbowl();
      if (fb) {
        const st = fb.getState ? fb.getState() : null;
        if (st && wgShouldStopFishbowl(st.state) && fb.stop) fb.stop();
        if (fb.getMode && fb.getMode() !== "orchestrate" && fb.setMode) fb.setMode("orchestrate");
      }
    } catch (e) { swallow("ui.wechat-group.group", e); }
    try {
      const characters = deps.characters();
      if (characters && characters.setActiveId && ids[0]) characters.setActiveId(ids[0]);
    } catch (e) { swallow("ui.wechat-group.group", e); }
    onEntered();
    deps.focusInput();
  }

  return {
    getGroupName: getGroupName,
    setGroupName: setGroupName,
    allCards: allCards,
    sceneCards: sceneCards,
    groupActive: groupActive,
    applyMembers: applyMembers,
    enterGroup: enterGroup,
  };
}
