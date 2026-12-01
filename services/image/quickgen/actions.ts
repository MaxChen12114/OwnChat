/**
 * The panel's button actions: generate, edit, favourite, set-as-base, clear, open-in-studio, and the
 * status/placement helpers they share.
 *
 * Every alert, status string and request option is the old wiring's, byte for byte — the buttons are
 * what a user presses, and a reworded failure reads as a different product. The only change in
 * shape is that the engine, the scene gatherer and the state object arrive as arguments instead of
 * being closed over at load.
 * @module services/image/quickgen/actions
 */
import type { QuickgenDeps } from "./deps";
import type { Quickgen } from "../quickgen";
import type { QuickKind } from "../quickgen";
import type { QuickgenState } from "./state";
import { gatherScene } from "./scene";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The action surface the mount binds buttons to. */
export interface QuickgenActions {
  setStatus(kind: QuickKind, text: string): void;
  placeIntoPanel(kind: QuickKind, url: string): void;
  clearPanel(kind: QuickKind): void;
  openInStudio(url: string): void;
  quickGenerate(kind: QuickKind): Promise<void>;
  quickEdit(kind: QuickKind): Promise<void>;
  setAsBaseImg(kind: QuickKind): Promise<void>;
  favCurrent(kind: QuickKind): void;
}

/**
 * @param deps - the resolved dependency object.
 * @param state - the shared last-prompt map.
 * @param engine - the pure prompt engine.
 * @returns The eight actions the two panels call.
 */
export function createQuickgenActions(deps: QuickgenDeps, state: QuickgenState, engine: Quickgen): QuickgenActions {
  /** The active card, or null when the character module is absent or throws. */
  function activeCard(): Record<string, unknown> | null {
    try {
      const character = deps.services.character;
      return character && character.getActiveCard ? character.getActiveCard() : null;
    } catch (e) {
      return null;
    }
  }

  function setStatus(kind: QuickKind, txt: string): void {
    deps.dom.all(deps.dom.doc(), '[data-qg="status-' + kind + '"]').forEach(function (e) {
      e.textContent = txt || "";
    });
  }

  function placeIntoPanel(kind: QuickKind, url: string | undefined): void {
    engine.setLastImage(kind, url);
    const holderId = kind === "character" ? "qgCharImg" : "qgSceneImg";
    deps.dom.all(deps.dom.doc(), "#" + holderId).forEach(function (h) {
      domSvc.clear(h);
      const im = deps.dom.make("img");
      im.src = url;
      im.title = "点击在大图工坊查看";
      im.onclick = function () {
        openInStudio(url);
      };
      h.appendChild(im);
    });
    const out = deps.dom.byId("imgOutput");
    if (out) {
      const im2 = deps.dom.make("img");
      im2.src = url;
      im2.style.maxWidth = "100%";
      domSvc.clear(out);
      out.appendChild(im2);
    }
  }

  function clearPanel(kind: QuickKind): void {
    engine.clearLastImage(kind);
    const holderId = kind === "character" ? "qgCharImg" : "qgSceneImg";
    deps.dom.all(deps.dom.doc(), "#" + holderId).forEach(function (h) {
      domSvc.setHtml(h, domSvc.html`<span class="qg-hint">尚未生成${kind === "character" ? "角色图" : "场景图"}</span>`);
    });
    setStatus(kind, "");
  }

  function openInStudio(url: string): void {
    try {
      const studio = deps.services.studio;
      if (studio && studio.open) studio.open();
      const out = deps.dom.byId("imgOutput");
      if (out) {
        const im = deps.dom.make("img");
        im.src = url;
        im.style.maxWidth = "100%";
        domSvc.clear(out);
        out.appendChild(im);
      }
    } catch (e) { swallow("image.quickgen.actions", e); }
  }

  function genZImage(prompt: string, n: number): Promise<string[]> {
    return deps.services.imageCommon.genImage({ prompt: engine.styled(prompt), n: n || 1, size: "1024x1024" });
  }

  async function genEdit(prompt: string, srcUrl: string, onTick: (status: string) => void): Promise<string | undefined> {
    // This chain edits fast and loose: steps=4 / guidance=1.0, polled every 6s.
    const res = await deps.services.imageCommon.genEdit({
      prompt: engine.styled(prompt),
      srcUrl: srcUrl,
      steps: 4,
      guidance: 1.0,
      intervalMs: 6000,
      filename: "src.png",
      onTick: function (st: string) {
        if (onTick) onTick(st);
      },
    });
    // The ComfyUI branch answers with its raw URL list, so `.fileUrl` is absent there — the exact
    // state the old `return res.fileUrl` produced, kept so the panel behaves the same.
    return Array.isArray(res) ? undefined : res.fileUrl;
  }

  async function quickGenerate(kind: QuickKind): Promise<void> {
    const card = activeCard();
    if (kind === "character" && !card) {
      deps.alert("请先在「角色卡」里选择一个角色");
      return;
    }
    setStatus(kind, "正在构建提示词…");
    const prompt = await engine.buildPrompt(kind, card, kind === "scene" ? gatherScene(deps) : "");
    state.lastPrompt[kind] = prompt;
    setStatus(kind, "正在出图… (" + prompt.slice(0, 40) + "…)");
    try {
      const urls = await genZImage(prompt, 1);
      placeIntoPanel(kind, urls[0]);
      setStatus(kind, "完成");
    } catch (e) {
      setStatus(kind, e.message);
    }
  }

  async function quickEdit(kind: QuickKind): Promise<void> {
    const src = engine.lastImage(kind);
    if (!src) {
      deps.alert("请先生成" + (kind === "character" ? "角色图" : "场景图") + "再改");
      return;
    }
    const instr = deps.prompt("想怎么改?(用大白话说,例如:换成和服 / 改成夜晚 / 加点雪)");
    if (!instr || !instr.trim()) return;
    setStatus(kind, "正在理解指令…");
    const editPrompt = await engine.editInstruction(instr.trim());
    state.lastPrompt[kind] = editPrompt;
    setStatus(kind, "正在改图…");
    try {
      const url = await genEdit(editPrompt, src, function (st: string) {
        setStatus(kind, "改图中… " + st);
      });
      placeIntoPanel(kind, url);
      setStatus(kind, "改图完成");
    } catch (e) {
      setStatus(kind, e.message);
    }
  }

  async function setAsBaseImg(kind: QuickKind): Promise<void> {
    const src = engine.lastImage(kind);
    if (!src) {
      deps.alert("请先生成角色图再设为基准图");
      return;
    }
    const card = activeCard();
    const id = card && card.id ? String(card.id) : "default";
    const chatImage = deps.services.chatImage;
    if (!(chatImage && chatImage.setBaseImage)) {
      deps.alert("发图模块未就绪(image-chat.js)");
      return;
    }
    setStatus(kind, "正在设为基准图…");
    try {
      await chatImage.setBaseImage({ characterId: id, imageUrl: src });
      setStatus(kind, "已设为「" + ((card && card.name) || "当前角色") + "」的发图基准图,以后发图都以这张保持同一人");
    } catch (e) {
      setStatus(kind, (e && e.message) || e);
    }
  }

  function favCurrent(kind: QuickKind): void {
    const src = engine.lastImage(kind);
    if (!src) {
      deps.alert("请先生成" + (kind === "character" ? "角色图" : "场景图"));
      return;
    }
    const gallery = deps.services.gallery;
    if (gallery && gallery.favorite) gallery.favorite(src, { kind: kind, prompt: state.lastPrompt[kind] || "" });
    else deps.alert("画廊模块未加载");
  }

  return {
    setStatus: setStatus,
    placeIntoPanel: placeIntoPanel,
    clearPanel: clearPanel,
    openInStudio: openInStudio,
    quickGenerate: quickGenerate,
    quickEdit: quickEdit,
    setAsBaseImg: setAsBaseImg,
    favCurrent: favCurrent,
  };
}
