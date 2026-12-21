/**
 * The character-card panel: the modal, the "我的 / 新建" tabs, the editor form, the affection bar,
 * the relation/emotion free-text rows, the avatar painting and the base-picture row.
 *
 * Why it lives with the data layer: the panel has exactly one consumer, itself — no second caller
 * ever renders these controls — so it ships in the same product. What changed when the page services
 * moved behind the seam is only where it reads them from: `chatImageSvc` / `multiSvc` /
 * `feedbackSvc` / the avatar map arrive through {@link CharacterDeps}, and the DOM stays here (this
 * module is the only code that touches it).
 *
 * Cards are opaque records. Every read goes through {@link cardOf} / `str` so a card written by an
 * older writer cannot throw mid-render; the fields this panel renders are the ones the engine's
 * save normalization guarantees.
 * @module services/data/character/panel
 */
import { affectionStageFor, relationFromText } from "../character";
import type { CharacterApi } from "../character";
import type { CharacterDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The active-card id key the panel reads directly (same literal the engine owns). */
const LSA = "tavern_active_char_id";

/** Relation label table; the dev-only buttons render two of them. */
const REL_LABELS: Record<string, string> = {
  default: "默认",
  friendly: "友好",
  loving: "爱慕",
  hostile: "敌对",
  fearful: "畏惧",
  dom: "主导",
  sub: "被动",
};

/** One DOM handle with the control members this panel reads. */
interface El extends HTMLElement {
  value?: string;
  checked?: boolean;
  files?: FileList | null;
}

/** A card row as this panel reads it: an opaque record, never a shape the panel enforces. */
type CardView = Record<string, unknown>;

/** `unknown` → a fresh plain-object copy; arrays, null and scalars become {}. */
function cardOf(value: unknown): CardView {
  const out: CardView = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  }
  return out;
}

/** One card field as text: null/undefined read as "", everything else is stringified. */
function str(c: CardView, key: string): string {
  const value = c[key];
  return value == null ? "" : String(value);
}

/** One card field as an array; a missing/non-array value reads as an empty array. */
function arr(c: CardView, key: string): unknown[] {
  const value = c[key];
  return Array.isArray(value) ? value : [];
}

/** Narrow a query hit to {@link El}. */
function elOf(value: unknown): El | null {
  if (typeof HTMLElement === "undefined") return null;
  return value instanceof HTMLElement ? value : null;
}

/** True for an HTML or SVG element node (no DOM constructor required in vm tests). */
function isElementNode(value: unknown): value is Element {
  if (value === null || typeof value !== "object") return false;
  if (typeof Element !== "undefined" && value instanceof Element) return true;
  return "nodeType" in value && value.nodeType === 1;
}

/** The element a delegated event resolves from; text nodes walk to their parent element. */
function eventTargetOf(event: MouseEvent): Element | null {
  const raw: unknown = event.target;
  if (isElementNode(raw)) return raw;
  if (raw !== null && typeof raw === "object" && "parentElement" in raw) {
    const parent: unknown = raw.parentElement;
    if (isElementNode(parent)) return parent;
  }
  return null;
}

/** The panel's outward surface; the host publishes `open`/`close`/`decorateAiRow`/`reload`. */
export interface CharacterPanel {
  open(): void;
  close(): void;
  /** Paint the active card into one chat row's avatar and name (frozen `decorateAiRow`). */
  decorate(row: unknown, card?: unknown): void;
  /** `characterSvc.reload`: refresh the data, then repaint if the panel is open. */
  reload(): Promise<void>;
  /** The `avatar:changed` subscription; registered by the host before the adapter publishes. */
  bindAvatarChanged(): void;
}

/** Build the panel over the data api and resolved dependencies. */
export function createCharacterPanel(deps: CharacterDeps, api: CharacterApi): CharacterPanel {
  let mask: El | null = null;
  let P: El | null = null;
  let tab = "mine";

  /** Advanced fields — custom emotions, affection thresholds — sit behind developer mode. */
  function isDev(): boolean {
    return deps.storage.getItem("cfw_dev_mode_v1") === "1";
  }

  /** The avatar url for a card: the avatar service first, then the legacy localStorage map. */
  function avatarUrlFor(id: unknown): string | null {
    if (!id) return null;
    try {
      const avatarSvc = deps.services.avatar;
      if (avatarSvc && typeof avatarSvc.get === "function") {
        const u = avatarSvc.get(id);
        if (u) return u;
      }
      const raw = deps.storage.getItem("cfw_char_avatar_v1");
      if (raw) {
        const m: Record<string, unknown> = JSON.parse(raw);
        if (m && m[String(id)]) return String(m[String(id)]);
      }
    } catch (e) {
      /* a corrupt avatar map only loses the picture */
    }
    return null;
  }

  function applyAvatarEl(el: El | null, c: CardView | null): void {
    if (!el || !c) return;
    const url = avatarUrlFor(c["id"]);
    // Chat rows carry a .bot-face span (the emoji fallback for the animated blob); card-panel
    // avatars do not. Write the face when present so the blob's SVG sibling is never wiped.
    const face = el.querySelector(".bot-face");
    el.title = str(c, "name");
    if (url) {
      el.style.backgroundImage = 'url("' + url + '")';
      el.style.backgroundSize = "cover";
      el.style.backgroundPosition = "center";
      el.classList.add("has-avatar-img");
      if (face) face.textContent = "";
      else el.textContent = "";
    } else {
      el.style.backgroundImage = "";
      el.classList.remove("has-avatar-img");
      if (face) face.textContent = str(c, "icon") || "🙂";
      else el.textContent = str(c, "icon") || "🙂";
    }
  }

  function ensure(): void {
    if (mask) return;
    mask = document.createElement("div");
    mask.className = "char-panel-mask";
    P = document.createElement("div");
    P.className = "char-panel";
    mask.appendChild(P);
    document.body.appendChild(mask);
    let downOnMask = false;
    mask.addEventListener("mousedown", function (e: MouseEvent) {
      downOnMask = e.target === mask;
    });
    mask.addEventListener("click", function (e: MouseEvent) {
      const ok = downOnMask && e.target === mask;
      downOnMask = false;
      if (ok) close();
    });
  }

  /**
   * The old escapers, as one single-pass loop.
   *
   * A char loop instead of a regex literal on purpose: the bilingual coverage gate scans string
   * literals character by character and a regex holding quote characters unbalances that scan for
   * the rest of the file (the four strings after it read as "lost coverage"). The replacements are
   * the same five entities, `&` first, exactly like the old `.replace` chain.
   */
  function escHtml(value: unknown, apostrophe: boolean): string {
    const text = String(value == null ? "" : value);
    let out = "";
    for (let i = 0; i < text.length; i++) {
      const ch = text.charAt(i);
      if (ch === "&") out += "&amp;";
      else if (ch === "<") out += "&lt;";
      else if (ch === ">") out += "&gt;";
      else if (ch === '"') out += "&quot;";
      else if (apostrophe && ch === "'") out += "&#39;";
      else out += ch;
    }
    return out;
  }

  function esc(s: unknown): string {
    return escHtml(s, true);
  }

  /** The threshold textarea has always escaped attribute quotes only (not apostrophes). */
  function escAttr(s: unknown): string {
    return escHtml(s, false);
  }

  function decorate(row: unknown, card?: unknown): void {
    const raw = card ? card : api.getActiveCard();
    if (!raw) return;
    const c = cardOf(raw);
    const root = elOf(row);
    if (!root) return;
    const a = elOf(root.querySelector(".avatar.bot"));
    if (a) {
      a.title = str(c, "name");
      a.dataset.charId = str(c, "id");
      applyAvatarEl(a, c);
    }
    const m = root.querySelector(".meta");
    if (m && str(c, "name")) m.textContent = str(c, "name");
  }

  function thresholdRowHtml(th: CardView | null, i: number): string {
    const at = th && typeof th["at"] === "number" ? th["at"] : 60;
    const ins = th && th["instruction"] ? th["instruction"] : "";
    const dir = th && th["dir"] ? th["dir"] : "up";
    const escIns = escAttr(ins);
    return '<div class="char-threshold-row" data-tr="' + i + '" style="display:flex;flex-direction:column;gap:4px;padding:6px 8px;margin-bottom:6px;border:1px solid;border-radius:6px;"><div style="display:flex;gap:6px;align-items:center;"><span style="font-size:11px;color:#888;">好感跨过</span><input class="char-input" data-tf="at" data-i="' + i + '" type="number" min="0" max="100" value="' + at + '" style="width:70px;"><select class="char-input" data-tf="dir" data-i="' + i + '" style="width:100px;"><option value="up" ' + (dir === "up" ? "selected" : "") + '>上升</option><option value="down" ' + (dir === "down" ? "selected" : "") + '>下降</option><option value="both" ' + (dir === "both" ? "selected" : "") + '>双向</option></select><button class="char-rel-btn" type="button" data-rm-threshold="' + i + '" style="font-size:11px;padding:2px 8px;margin-left:auto;">删除</button></div><textarea class="char-input" data-tf="instruction" data-i="' + i + '" rows="2" placeholder="跨阈值时一次性注入的指令。例：你第一次意识到对他的感情已超出朋友范围，但暂时不会主动说破。">' + escIns + "</textarea></div>";
  }

  function curSec(): string {
    const raw = api.getActiveCard();
    const c = raw ? cardOf(raw) : null;
    const r = api.getActiveRelation();
    const e = api.getActiveEmotion();
    const M = deps.services.multi;
    const isMultiOn = !!(M && M.isMulti && M.isMulti());
    const sceneCards = isMultiOn && M && M.getSceneCards ? M.getSceneCards() : [];
    const h: string[] = [];
    if (isMultiOn) {
      h.push('<div class="char-section-title">场景成员（共 ' + sceneCards.length + '）' + (sceneCards.length <= 1 ? ' <span style="font-weight:normal;color:#888;font-size:11px;">· 去「我的」点卡的「+场景」加成员</span>' : "") + "</div>");
      h.push('<div class="char-scene-roster" style="display:flex;flex-wrap:wrap;gap:6px;margin-bottom:8px;">');
      for (let i = 0; i < sceneCards.length; i++) {
        const s = cardOf(sceneCards[i]);
        const act = str(s, "id") === (c ? str(c, "id") : "");
        h.push('<button class="char-rel-btn ' + (act ? "active" : "") + '" data-pick-scene="' + esc(s["id"]) + '" style="display:flex;align-items:center;gap:4px;padding:3px 8px;' + (act ? "font-weight:600;" : "") + '"><span>' + esc(str(s, "icon") || "🙂") + "</span><span>" + esc(str(s, "name")) + '</span><span data-rmscene="' + esc(s["id"]) + '" style="margin-left:2px;opacity:.6;padding:0 2px;">×</span></button>');
      }
      h.push("</div>");
    }
    h.push('<div class="char-section-title">当前角色</div>');
    h.push(
      c
        ? '<div class="char-current-info"><span class="char-avatar-large">' + esc(str(c, "icon") || "🙂") + '</span><span class="char-current-name">' + esc(str(c, "name")) + '</span><button class="char-rel-btn" data-clear>清除</button></div>'
        : '<div class="char-current-info" style="color:#888;">未选择角色卡（将以非角色模式发送）</div>'
    );
    // The affection bar is a developer-mode affordance; the ordinary card stays minimal.
    if (isDev() && c && c["enableAffection"] !== false) {
      let v = api.getActiveAffection();
      if (typeof v !== "number") v = api.affectionInit;
      const st = affectionStageFor(v);
      h.push('<div class="char-aff-row" style="display:flex;align-items:center;flex-wrap:wrap;gap:6px;margin:6px 0 8px;padding:6px 10px;border-radius:8px;border:1px solid;font-size:13px;"><span class="char-aff-stage" style="padding:2px 8px;border-radius:10px;font-size:12px;font-weight:600;white-space:nowrap;">' + esc(st ? st.label : "") + '</span><span class="char-aff-value" style="font-variant-numeric:tabular-nums;font-size:12px;white-space:nowrap;">' + v + '/100</span><div class="char-aff-bar" style="flex:1;height:6px;border-radius:3px;overflow:hidden;min-width:60px;"><div class="char-aff-fill" style="height:100%;width:' + v + '%;background:linear-gradient(90deg,#7fa4c9,#cc4f7d);transition:width .3s;"></div></div><button class="char-rel-btn" type="button" data-aff-step="-10" style="font-size:12px;padding:2px 8px;">-10</button><button class="char-rel-btn" type="button" data-aff-step="-1" style="font-size:12px;padding:2px 8px;">-1</button><button class="char-rel-btn" type="button" data-aff-step="1" style="font-size:12px;padding:2px 8px;">+1</button><button class="char-rel-btn" type="button" data-aff-step="10" style="font-size:12px;padding:2px 8px;">+10</button><input class="char-input" data-aff-set type="number" min="0" max="100" value="' + v + '" style="width:62px;font-size:12px;" title="直接输入好感度(0-100),回车生效"><button class="char-rel-btn" data-reset-aff style="font-size:12px;padding:2px 8px;">重置</button></div>');
    }
    // Relation and emotion are free text; the relation also goes through `relationFromText` to the
    // enum the worker understands.
    const relText = deps.storage.getItem("cfw_relation_text_v1") || "";
    const emoText = deps.storage.getItem("cfw_emotion_text_v1") || "";
    h.push('<div class="char-section-title">关系（可选）</div><input type="text" class="char-input" data-rel-text placeholder="如: 朋友 / 亦师亦友 / 暧昧不清 (留空 = 不约定关系)" value="' + esc(relText) + '">');
    h.push('<div class="char-section-title" style="margin-top:6px;">情绪（可选）</div><input type="text" class="char-input" data-emo-text placeholder="如: 平静 / 紧张到颤抖 / 强忍泪水 (留空 = 平静)" value="' + esc(emoText) + '">');
    // Only the two special leanings (dom / sub) get a button; everything else is inferred from the
    // free-text keywords.
    if (isDev()) {
      h.push('<div class="char-section-title" style="margin-top:10px;">特殊关系倾向（开发者 · 当前: ' + esc(r) + '）</div><div class="char-relation-row">');
      h.push('<button class="char-rel-btn ' + (r === "dom" ? "active" : "") + '" data-rel="dom">' + REL_LABELS.dom + "</button>");
      h.push('<button class="char-rel-btn ' + (r === "sub" ? "active" : "") + '" data-rel="sub">' + REL_LABELS.sub + "</button>");
      h.push('<button class="char-rel-btn ' + (["dom", "sub"].indexOf(r) < 0 ? "active" : "") + '" data-rel="default">清除</button>');
      h.push("</div>");
    }
    return h.join("");
  }

  function mine(b: El): Promise<void> | void {
    domSvc.setHtml(b, domSvc.htmlRaw('<div class="char-section-title">我的角色卡</div><div class="char-grid" data-g></div>'));
    const g = elOf(b.querySelector("[data-g]"));
    if (!g) return;
    return api.getAllCards().then(function (a) {
      if (!a.length) {
        g.outerHTML = '<div style="font-size:12px;color:#888;padding:6px 0;">还没有角色卡。切到「新建」自己写一张；或到设置里的「提示词编辑器 → 角色」导入现成的卡。</div>';
        return;
      }
      const ai = deps.storage.getItem(LSA) || "";
      const M = deps.services.multi;
      const isMultiOn = !!(M && M.isMulti && M.isMulti());
      const sceneIds = new Set(isMultiOn && M ? M.getSceneIds() : []);
      g.innerHTML = a
        .map(function (raw) {
          const c = cardOf(raw);
          return (
            '<div class="char-item ' + (str(c, "id") === ai ? "active" : "") + '" data-u="' + esc(c["id"]) + '"><div class="char-item-avatar">' + esc(str(c, "icon") || "🙂") + '</div><div class="char-item-name">' + esc(str(c, "name")) + '</div><div class="char-item-actions">' +
            (isMultiOn ? '<button class="char-item-btn" data-s="' + esc(c["id"]) + '">' + (sceneIds.has(c["id"]) ? "−场景" : "+场景") + "</button>" : "") +
            '<button class="char-item-btn" data-e="' + esc(c["id"]) + '">改</button><button class="char-item-btn" data-d="' + esc(c["id"]) + '">删</button></div></div>'
          );
        })
        .join("");
      // Characters with an avatar file show the image in the grid; the rest fall back to an emoji.
      const items = g.querySelectorAll<HTMLElement>("[data-u]");
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        let c: CardView | null = null;
        for (let j = 0; j < a.length; j++) if (str(cardOf(a[j]), "id") === el.dataset.u) c = cardOf(a[j]);
        const av = elOf(el.querySelector(".char-item-avatar"));
        if (c && av) applyAvatarEl(av, c);
      }
      for (let i = 0; i < items.length; i++) {
        const el = items[i];
        el.addEventListener("click", function (ev: MouseEvent) {
          const t = eventTargetOf(ev);
          if (t && (t.closest("[data-e]") || t.closest("[data-d]") || t.closest("[data-s]"))) return;
          api.setActiveId(el.dataset.u);
          setTimeout(render, 30);
        });
      }
      const sceneBtns = g.querySelectorAll<HTMLElement>("[data-s]");
      for (let i = 0; i < sceneBtns.length; i++) {
        const x = sceneBtns[i];
        x.addEventListener("click", function (ev: MouseEvent) {
          ev.stopPropagation();
          if (!M) return;
          const id = x.dataset.s;
          if (sceneIds.has(id)) {
            if (M.removeFromScene) M.removeFromScene(id);
          } else if (M.addToScene) {
            M.addToScene(id);
          }
          setTimeout(render, 30);
        });
      }
      const editBtns = g.querySelectorAll<HTMLElement>("[data-e]");
      for (let i = 0; i < editBtns.length; i++) {
        const x = editBtns[i];
        x.addEventListener("click", function (ev: MouseEvent) {
          ev.stopPropagation();
          api.getAllCards().then(function (ar) {
            let c: CardView | null = null;
            for (let j = 0; j < ar.length; j++) if (str(cardOf(ar[j]), "id") === x.dataset.e) c = cardOf(ar[j]);
            if (!c) return;
            tab = "new";
            render();
            if (P) editor(P.querySelector("[data-body]"), c);
          });
        });
      }
      const delBtns = g.querySelectorAll<HTMLElement>("[data-d]");
      for (let i = 0; i < delBtns.length; i++) {
        const x = delBtns[i];
        x.addEventListener("click", function (ev: MouseEvent) {
          ev.stopPropagation();
          const options = { title: "删除角色卡", message: "删除这张角色卡？(将清除其好感度记录；绑定的设定集条目会转为全局保留)", okText: "删除", danger: true };
          Promise.resolve(deps.ui.confirm(options)).then(function (ok) {
            if (!ok) return;
            return api.deleteCard(x.dataset.d).then(function () {
              setTimeout(render, 30);
            }).catch(function (e: Error) {
              deps.ui.alert("删除角色卡失败：" + ((e && e.message) || e));
            });
          });
        });
      }
    });
  }

  function editor(b: El | null, card: unknown): void {
    if (!b) return;
    const raw = card ? cardOf(card) : null;
    const isN = !raw || !raw["id"];
    const defaults: CardView = {
      id: "", name: "", gender: "female", age: "", identity: "", enableAffection: true, icon: "🙂",
      personality: "", speakingStyle: "", rules: ["", "", ""], openingLine: "",
      exampleQA: [{ user: "", character: "" }, { user: "", character: "" }], affectionThresholds: [],
    };
    const c = raw || defaults;
    const rules = arr(c, "rules");
    while (rules.length < 3) rules.push("");
    const qa = arr(c, "exampleQA");
    while (qa.length < 2) qa.push({ user: "", character: "" });
    const q0 = cardOf(qa[0]);
    const q1 = cardOf(qa[1]);
    b.innerHTML =
      '<div class="char-edit-form">' +
      '<label class="char-label">角色名</label><input class="char-input" data-f="name" value="' + esc(str(c, "name")) + '" placeholder="角色名称">' +
      '<label class="char-label">性别</label><input class="char-input" data-f="gender" value="' + esc(str(c, "gender")) + '" placeholder="女 / 男 / 双性 / 无性别 / 自定义">' +
      '<label class="char-label">年龄</label><input class="char-input" data-f="age" value="' + esc(str(c, "age")) + '" placeholder="如：18 / 二十出头 / 外貌16实际数百岁（影响立绘，建议填）">' +
      '<label class="char-label">身份/背景</label><input class="char-input" data-f="identity" value="' + esc(str(c, "identity")) + '" placeholder="如：高中生 / 都市白领 / 古风修仙者（可空）">' +
      '<label class="char-label">场景</label><input class="char-input" data-f="scenario" value="' + esc(str(c, "scenario")) + '" placeholder="如：雨夜的旧书店（对应 SillyTavern 的 scenario；可空）">' +
      '<label class="char-label">头像（emoji）</label><input class="char-input" data-f="icon" value="' + esc(str(c, "icon")) + '" placeholder="🙂" maxlength="4" style="width:80px;">' +
      '<label class="char-label">发图基准图</label>' +
      (isN
        ? '<div style="font-size:12px;color:#888;padding:4px 0;">保存角色后可在此设置发图基准图（用作微信发图/自拍的样貌锚点）。</div>'
        : '<div class="char-baseimg-row" style="display:flex;align-items:center;gap:10px;padding:4px 0;"><div data-baseimg-thumb style="width:64px;height:64px;border-radius:8px;border:1px solid;background-size:cover;background-position:center;flex:none;display:flex;align-items:center;justify-content:center;font-size:11px;color:#888;">无</div><input type="file" accept="image/' + '*' + '" data-baseimg-file style="display:none;"><button class="char-rel-btn" type="button" data-baseimg-pick style="font-size:12px;padding:3px 10px;">上传/更换</button><button class="char-rel-btn" type="button" data-baseimg-clear style="font-size:12px;padding:3px 10px;">清除</button></div>') +
      (isDev()
        ? '<label class="char-label" style="display:flex;align-items:center;gap:8px;cursor:pointer;font-weight:normal;"><input type="checkbox" data-f="enableAff" ' + (c["enableAffection"] === false ? "" : "checked") + '><span>启用好感度系统(开发者 · AI 用 [好感±N] 调整,初始 ' + api.affectionInit + ')</span></label>'
        : "") +
      (isDev()
        ? '<label class="char-label">好感度阈值事件（开发者模式 · 跨过分值时一次性触发剧情指令，重置好感度会清空触发记录）</label><br>    <div data-thresholds-wrap>' + arr(c, "affectionThresholds").map(function (th, i) { return thresholdRowHtml(cardOf(th), i); }).join("") + '</div><br>    <button class="char-rel-btn" type="button" data-add-threshold style="font-size:11px;padding:3px 10px;align-self:flex-start;">+ 添加阈值事件</button>'
        : "") +
      '<label class="char-label">性格关键词</label><input class="char-input" data-f="personality" value="' + esc(str(c, "personality")) + '" placeholder="如：包容、耐心">' +
      '<label class="char-label">说话方式</label><input class="char-input" data-f="speakingStyle" value="' + esc(str(c, "speakingStyle")) + '" placeholder="如：轻声细语">' +
      // Role-play model binding: a side map keyed by character id, NOT a card field. The card
      // format is the Tavern standard, and a private field would break import/export elsewhere.
      // Empty = follow the top-bar pickup, which is also what every existing card does today.
      (function () {
        const at = deps.services.agentTools;
        if (!at) return "";
        const bound = !isN ? at.readCharModel(str(c, "id")) : "";
        const pool: string[] = [];
        try {
          // The pool the top bar published; one authority means this picker can never offer a
          // model the send path would refuse.
          const held = deps.services.modelPool;
          const rows = held && Array.isArray(held.ids) ? held.ids : [];
          for (let i = 0; i < rows.length; i++) {
            const id = typeof rows[i] === "string" ? rows[i].trim() : "";
            if (id && pool.indexOf(id) < 0) pool.push(id);
          }
        } catch (e) { /* the pool is a convenience; without it the inherit row still works */ }
        let opts = '<option value="">跟随顶栏（默认）</option>';
        pool.forEach(function (id) {
          opts += '<option value="' + escAttr(id) + '"' + (id === bound ? " selected" : "") + ">" + escHtml(id, true) + "</option>";
        });
        // A stale binding (its model left the pool) must stay visible, or opening the card would
        // silently rewrite the choice to "inherit" on the next save.
        if (bound && pool.indexOf(bound) < 0) {
          opts += '<option value="' + escAttr(bound) + '" selected>' + escHtml(bound, true) + "（已不在列表）</option>";
        }
        return '<label class="char-label">这个角色用的模型</label><select class="char-input" data-char-model>' + opts + "</select>";
      })() +
      '<label class="char-label">行为铁则（3 条）</label>' +
      '<input class="char-input" data-f="r0" value="' + esc(rules[0]) + '" placeholder="铁则 1">' +
      '<input class="char-input" data-f="r1" value="' + esc(rules[1]) + '" placeholder="铁则 2">' +
      '<input class="char-input" data-f="r2" value="' + esc(rules[2]) + '" placeholder="铁则 3">' +
      '<label class="char-label">开场白</label><input class="char-input" data-f="opening" value="' + esc(str(c, "openingLine")) + '" placeholder="第一句话">' +
      '<label class="char-label">示例对话 1</label>' +
      '<input class="char-input" data-f="q0u" value="' + esc(q0["user"]) + '" placeholder="用户说">' +
      '<input class="char-input" data-f="q0c" value="' + esc(q0["character"]) + '" placeholder="角色回">' +
      '<label class="char-label">示例对话 2</label>' +
      '<input class="char-input" data-f="q1u" value="' + esc(q1["user"]) + '" placeholder="用户说">' +
      '<input class="char-input" data-f="q1c" value="' + esc(q1["character"]) + '" placeholder="角色回">' +
      '<div class="char-btn-row"><button class="char-rel-btn active" data-save>' + (isN ? "新建" : "保存修改") + '</button><button class="char-rel-btn" data-back>返回</button></div>' +
      "</div>";

    let thrs: CardView[] = arr(c, "affectionThresholds").map(cardOf);
    const thresholdsWrap = function () {
      return elOf(b.querySelector("[data-thresholds-wrap]"));
    };
    function readThrInputs(): void {
      const w = thresholdsWrap();
      if (!w) return;
      const rows = w.querySelectorAll<HTMLElement>("[data-tr]");
      for (let i = 0; i < rows.length; i++) {
        const rowEl = rows[i];
        const idx = parseInt(rowEl.dataset.tr, 10);
        if (isNaN(idx) || !thrs[idx]) continue;
        const at = elOf(rowEl.querySelector('[data-tf="at"]'));
        const dir = elOf(rowEl.querySelector('[data-tf="dir"]'));
        const ins = elOf(rowEl.querySelector('[data-tf="instruction"]'));
        if (at) thrs[idx]["at"] = Math.max(0, Math.min(100, parseInt(at.value, 10) || 0));
        if (dir) thrs[idx]["dir"] = dir.value || "up";
        if (ins) thrs[idx]["instruction"] = ins.value || "";
      }
    }
    function rerenderThr(): void {
      readThrInputs();
      const w = thresholdsWrap();
      if (!w) return;
      w.innerHTML = thrs.map(function (t, i) { return thresholdRowHtml(t, i); }).join("");
      wireThr();
    }
    function wireThr(): void {
      const btns = b.querySelectorAll<HTMLElement>("[data-rm-threshold]");
      for (let i = 0; i < btns.length; i++) {
        const x = btns[i];
        x.addEventListener("click", function () {
          const idx = parseInt(x.dataset.rmThreshold, 10);
          if (!isNaN(idx)) {
            thrs.splice(idx, 1);
            rerenderThr();
          }
        });
      }
    }
    const addThr = elOf(b.querySelector("[data-add-threshold]"));
    if (addThr) addThr.addEventListener("click", function () { thrs.push({ at: 60, instruction: "", dir: "up" }); rerenderThr(); });
    wireThr();

    // Inline chat-image base picture: thumbnail plus upload / replace / clear, reusing the base-image
    // contract exposed by the chat-image services.
    const cid = str(c, "id");
    if (!isN && cid) {
      const thumb = elOf(b.querySelector("[data-baseimg-thumb]"));
      const file = elOf(b.querySelector("[data-baseimg-file]"));
      const refreshThumb = function () {
        const ci = deps.services.chatImage || deps.services.chatImageText;
        const p = ci && ci.getBaseImage ? Promise.resolve(ci.getBaseImage({ characterId: cid })) : Promise.resolve(null);
        return p.then(function (url) {
          if (!thumb) return;
          if (url) {
            thumb.style.backgroundImage = 'url("' + url + '")';
            thumb.textContent = "";
          } else {
            thumb.style.backgroundImage = "";
            thumb.textContent = "无";
          }
        }).catch(function () {});
      };
      const pick = elOf(b.querySelector("[data-baseimg-pick]"));
      if (pick) pick.addEventListener("click", function () { if (file) file.click(); });
      if (file) {
        file.addEventListener("change", function () {
          const f = file.files && file.files[0];
          if (!f) return;
          const rd = new FileReader();
          rd.onload = function () {
            const ci = deps.services.chatImage;
            const p = ci && ci.setBaseImage ? Promise.resolve(ci.setBaseImage({ characterId: cid, imageUrl: rd.result })) : Promise.reject(new Error("nobase"));
            p.then(refreshThumb).catch(function (e: Error) {
              deps.ui.alert(e && e.message === "nobase" ? "发图模块未就绪，无法保存基准图" : "基准图保存失败：" + ((e && e.message) || e));
            });
          };
          rd.readAsDataURL(f);
        });
      }
      const clear = elOf(b.querySelector("[data-baseimg-clear]"));
      if (clear) {
        clear.addEventListener("click", function () {
          const ci = deps.services.chatImage;
          if (!ci || !ci.clearBaseImage) return;
          Promise.resolve(ci.clearBaseImage({ characterId: cid })).then(refreshThumb).catch(function () {});
        });
      }
      refreshThumb();
    }

    const saveBtn = elOf(b.querySelector("[data-save]"));
    if (saveBtn) saveBtn.addEventListener("click", function () {
      const g = function (f: string) {
        const node = elOf(b.querySelector('[data-f="' + f + '"]'));
        return node && node.value ? String(node.value).trim() : "";
      };
      const name = g("name");
      if (!name) {
        deps.ui.alert("角色名不能为空");
        return;
      }
      readThrInputs();
      const cleanThr = thrs
        .filter(function (t) { return t && typeof t["at"] === "number" && typeof t["instruction"] === "string" && String(t["instruction"]).trim(); })
        .map(function (t) {
          return { at: Math.max(0, Math.min(100, Math.round(Number(t["at"])))), instruction: String(t["instruction"]).trim(), dir: ["up", "down", "both"].indexOf(String(t["dir"])) >= 0 ? String(t["dir"]) : "up" };
        });
      const enableEl = elOf(b.querySelector('[data-f="enableAff"]'));
      const s = {
        id: str(c, "id") || "u_" + Date.now().toString(36),
        name: name,
        gender: g("gender"),
        age: g("age"),
        identity: g("identity"),
        scenario: g("scenario"),
        icon: g("icon") || "🙂",
        enableAffection: isDev() ? !!(enableEl && enableEl.checked) : c["enableAffection"] !== false,
        personality: g("personality"),
        speakingStyle: g("speakingStyle"),
        rules: [g("r0"), g("r1"), g("r2")].filter(function (r) { return r; }),
        openingLine: g("opening"),
        exampleQA: [{ user: g("q0u"), character: g("q0c") }, { user: g("q1u"), character: g("q1c") }].filter(function (q) { return q.user || q.character; }),
        affectionThresholds: cleanThr,
        avatar: str(c, "avatar"),
        spec: c["spec"] || null,
      };
      while (s.rules.length < 3) s.rules.push("");
      while (s.exampleQA.length < 2) s.exampleQA.push({ user: "", character: "" });
      // The store is remote now (D1 / sidecar), so a save can fail where IndexedDB almost never
      // did — a swallowed rejection would look like "the button does nothing".
      api.saveCard(s).then(function (saved) {
        // The model rides the side map, not the card, so it is written after the id exists — a new
        // card's id is minted during save. A failed write must not fail a card that already saved.
        try {
          const at = deps.services.agentTools;
          const sel = elOf(b.querySelector("[data-char-model]"));
          if (at && sel && saved && saved.id) at.writeCharModel(String(saved.id), sel.value);
        } catch (e) { swallow("data.character.panel", e); }
        api.setActiveId(saved.id);
        tab = "mine";
        setTimeout(render, 30);
      }).catch(function (e: Error) {
        deps.ui.alert("角色卡保存失败：" + ((e && e.message) || e));
      });
    });
    const backBtn = elOf(b.querySelector("[data-back]"));
    if (backBtn) backBtn.addEventListener("click", function () { tab = "mine"; render(); });
  }

  function render(): void {
    if (!P) return;
    const h: string[] = [];
    h.push('<div class="char-panel-header"><h3>角色卡</h3><button class="iconbtn char-close-btn" data-close>✕</button></div>');
    h.push('<div class="char-relation-row" style="margin-bottom:6px;">');
    const tabs = [["mine", "我的"], ["new", "新建"]];
    for (let i = 0; i < tabs.length; i++) {
      h.push('<button class="char-rel-btn ' + (tab === tabs[i][0] ? "active" : "") + '" data-tab="' + tabs[i][0] + '">' + tabs[i][1] + "</button>");
    }
    h.push("</div>");
    h.push(curSec());
    h.push('<div data-body></div>');
    P.innerHTML = h.join("");
    const body = elOf(P.querySelector("[data-body]"));
    if (tab === "mine") mine(body);
    else editor(body, null);
    const closer = elOf(P.querySelector("[data-close]"));
    if (closer) closer.addEventListener("click", close);
    const tabBtns = P.querySelectorAll<HTMLElement>("[data-tab]");
    for (let i = 0; i < tabBtns.length; i++) {
      const x = tabBtns[i];
      x.addEventListener("click", function () { tab = x.dataset.tab; render(); });
    }
    const relBtns = P.querySelectorAll<HTMLElement>("[data-rel]");
    for (let i = 0; i < relBtns.length; i++) {
      const x = relBtns[i];
      x.addEventListener("click", function () { api.setActiveRelation(x.dataset.rel); render(); });
    }
    const emoBtns = P.querySelectorAll<HTMLElement>("[data-emo]");
    for (let i = 0; i < emoBtns.length; i++) {
      const x = emoBtns[i];
      x.addEventListener("click", function () { api.setActiveEmotion(x.dataset.emo); render(); });
    }
    // The free-text box is persisted so it comes back next time, and the relation is mapped to the
    // worker's enum on the way out.
    const relT = elOf(P.querySelector("[data-rel-text]"));
    if (relT) {
      relT.addEventListener("change", function () {
        const v = relT.value ? String(relT.value).trim() : "";
        deps.storage.setItem("cfw_relation_text_v1", v);
        api.setActiveRelation(relationFromText(v));
      });
    }
    const emoT = elOf(P.querySelector("[data-emo-text]"));
    if (emoT) {
      emoT.addEventListener("change", function () {
        const v = emoT.value ? String(emoT.value).trim() : "";
        deps.storage.setItem("cfw_emotion_text_v1", v);
        api.setActiveEmotion(v || "neutral");
      });
    }
    const clearBtn = elOf(P.querySelector("[data-clear]"));
    if (clearBtn) clearBtn.addEventListener("click", function () { api.setActiveId(""); setTimeout(render, 30); });
    const resetAffBtn = elOf(P.querySelector("[data-reset-aff]"));
    if (resetAffBtn) resetAffBtn.addEventListener("click", function () { api.resetActiveAffection().then(function () { render(); }); });
    const affSteps = P.querySelectorAll<HTMLElement>("[data-aff-step]");
    for (let i = 0; i < affSteps.length; i++) {
      const x = affSteps[i];
      x.addEventListener("click", function () {
        api.adjustActiveAffection(parseInt(x.dataset.affStep, 10) || 0).then(function () { render(); });
      });
    }
    const affSet = elOf(P.querySelector("[data-aff-set]"));
    if (affSet) {
      affSet.addEventListener("change", function () {
        api.setActiveAffection(parseInt(affSet.value, 10) || 0).then(function () { render(); });
      });
    }
    const scenePicks = P.querySelectorAll<HTMLElement>("[data-pick-scene]");
    for (let i = 0; i < scenePicks.length; i++) {
      const x = scenePicks[i];
      x.addEventListener("click", function (ev: MouseEvent) {
        const t = eventTargetOf(ev);
        if (t && t.closest("[data-rmscene]")) return;
        api.setActiveId(x.dataset.pickScene);
        setTimeout(render, 30);
      });
    }
    const sceneRms = P.querySelectorAll<HTMLElement>("[data-rmscene]");
    for (let i = 0; i < sceneRms.length; i++) {
      const x = sceneRms[i];
      x.addEventListener("click", function (ev: MouseEvent) {
        ev.stopPropagation();
        const M = deps.services.multi;
        if (M && M.removeFromScene) M.removeFromScene(x.dataset.rmscene);
        setTimeout(render, 30);
      });
    }
    const large = elOf(P.querySelector(".char-avatar-large"));
    const cur = api.getActiveCard();
    if (large && cur) applyAvatarEl(large, cardOf(cur));
  }

  function open(): void {
    ensure();
    if (mask) mask.style.display = "flex";
    render();
  }

  function close(): void {
    if (mask) mask.style.display = "none";
  }

  function reload(): Promise<void> {
    return api.reload().then(function () {
      try {
        if (mask && mask.style.display !== "none") render();
      } catch (e) {
        /* a detached panel only loses the repaint */
      }
    });
  }

  function onAvatarChanged(ev: CustomEvent): void {
    const detail = ev && ev.detail ? ev.detail : null;
    const id = detail ? detail.id : null;
    const escaped = window.CSS && CSS.escape ? CSS.escape(id) : id;
    const sel = id ? '.avatar.bot[data-char-id="' + escaped + '"]' : ".avatar.bot[data-char-id]";
    const nodes = document.querySelectorAll<HTMLElement>(sel);
    for (let i = 0; i < nodes.length; i++) {
      const a = nodes[i];
      const cid = a.dataset.charId;
      if (!cid) continue;
      const activeCard = api.getActiveCard();
      let card: CardView | null = activeCard && str(cardOf(activeCard), "id") === cid ? cardOf(activeCard) : null;
      if (!card) {
        const list = api.listAllCards();
        for (let j = 0; j < list.length; j++) if (str(cardOf(list[j]), "id") === cid) card = cardOf(list[j]);
      }
      const face = a.querySelector(".bot-face");
      const fallbackIcon = face ? face.textContent : a.textContent;
      applyAvatarEl(a, card || { id: cid, icon: fallbackIcon, name: a.title });
    }
    if (mask && mask.style.display !== "none") render();
  }

  function bindAvatarChanged(): void {
    deps.win.on("avatar:changed", onAvatarChanged);
  }

  return {
    open: open,
    close: close,
    decorate: decorate,
    reload: reload,
    bindAvatarChanged: bindAvatarChanged,
  };
}
