/**
 * The avatar settings card: the stylesheet, the preview swatch, the four buttons (generate / set as
 * base image / download / clear) and the character label.
 *
 * The card ships with the slice because it has no other consumer. It reads its controls by document
 * id and is declared through `slotRegistry.declareCard`, which owns the mount-once probe and the
 * `#settings` root fallback — the old wiring hand-checked both, which is what the 2026-11-28
 * card-shell batch removed.
 *
 * @module services/image/avatar/card
 */
import type { Avatar, Copy } from "../avatar";
import type { AvatarDeps, AvatarEl } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

export interface AvatarCard {
  /** Bind the avatar product the buttons drive; called once by the host assembly. */
  bind(avatar: Avatar): void;
  /** Progress text under the buttons. */
  setStatus(msg: Copy): void;
  /** Repaint the preview swatch from the current avatar. */
  preview(): void;
  /** Declare the card into its settings slot (deferred to DOMContentLoaded when still parsing). */
  mount(): void;
}

/**
 * Build the avatar card over one page.
 * @param deps - page ports (document handles, slot registry, card shell).
 */
export function createAvatarCard(deps: AvatarDeps): AvatarCard {
  const dom = deps.dom;
  let avatar: Avatar | null = null;

  function setStatus(msg: Copy): void {
    const el = dom.byId("imgAvStatus");
    if (el) el.textContent = deps.tCopy(msg);
  }

  function renderPreview(): void {
    const box = dom.byId("imgAvPreview");
    if (!box) return;
    const url = avatar!.get(avatar!.activeId());
    domSvc.clear(box);
    if (!url) {
      box.textContent = deps.tCopy({ key: "image.avatar.emptyPreview" });
      return;
    }
    const img = dom.make("img");
    img.src = url;
    img.className = "av-img";
    dom.onEl(img, "click", function () {
      dom.open(url);
    });
    box.appendChild(img);
  }

  function ensureStyles(): void {
    if (dom.byId("avStyles")) return;
    const s = dom.make("style");
    s.id = "avStyles";
    s.textContent = [
      "#imgAvPreview{margin-top:8px;min-height:20px;font-size:12px;opacity:.7;}",
      "#imgAvPreview .av-img{width:104px;height:104px;object-fit:cover;border-radius:12px;cursor:zoom-in;display:block;}",
      ".av-row{display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin:8px 0;}",
      ".av-row select,.av-row button{font-size:12px;padding:4px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit;cursor:pointer;}",
    ].join("");
    dom.head()!.appendChild(s);
  }

  function injectCard(): void {
    // 2026-11-28 card-shell batch 2: shell + declareCard (the old guard checked #settings and its
    // own id by hand; declareCard owns the mount-once probe and the root fallback). The wiring
    // below is unchanged — it reads its controls by document id.
    deps.slotRegistry()!.declareCard({
      id: "imgAvatarCard",
      slotId: "settingsImageSlot",
      build: function (slot: unknown) {
        ensureStyles();
        const opts = avatar!.list
          .map(function (e) {
            return '<option value="' + e.key + '">' + e.key + "</option>";
          })
          .join("");
        const shell = deps.cardShell()!.createCardShell({
          id: "imgAvatarCard",
          title:
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><circle cx="12" cy="10" r="2.8"/><path d="M6.5 19.5a5.5 5.5 0 0 1 11 0"/></svg>角色头像',
          desc: '以发图基准图为底，裁一张近景头像（可选表情），保存为当前角色头像。当前角色：<b id="imgAvWho"></b>。',
          extra:
            '<div class="av-row"><label style="font-size:12px;opacity:.8;">表情</label><select id="imgAvExpr">' +
            opts +
            '</select><button id="imgAvGen" style="font-weight:600;">生成头像</button><button id="imgAvBase">设为基准图</button><button id="imgAvDl">下载</button><button id="imgAvClear">清除</button></div>' +
            '<div id="imgAvStatus" style="font-size:12px;opacity:.75;min-height:16px;"></div>' +
            '<div id="imgAvPreview"></div>',
        });
        const card = dom.of(shell.card);
        dom.of(slot)!.appendChild(card!);
        const who = dom.byId("imgAvWho");
        if (who) who.textContent = avatar!.activeName();
        renderPreview();
        dom.byId("imgAvGen")!.addEventListener("click", function () {
          const sel = dom.byId("imgAvExpr");
          avatar!.generate({ expression: sel ? sel.value : undefined });
        });
        dom.byId("imgAvBase")!.addEventListener("click", function () {
          const url = avatar!.get(avatar!.activeId());
          if (!url) {
            setStatus({ key: "image.avatar.noAvatar" });
            return;
          }
          if (deps.hasBaseImage()) {
            deps.setBaseImage(avatar!.activeId(), url);
            setStatus({ key: "image.avatar.baseSet" });
          }
        });
        dom.byId("imgAvDl")!.addEventListener("click", function () {
          const url = avatar!.get(avatar!.activeId());
          if (!url) {
            setStatus({ key: "image.avatar.noAvatar" });
            return;
          }
          const a = dom.make("a");
          a.href = url;
          a.download = "avatar.png";
          a.target = "_blank";
          dom.body()!.appendChild(a);
          a.click!();
          a.remove!();
        });
        dom.byId("imgAvClear")!.addEventListener("click", function () {
          avatar!.clear(avatar!.activeId());
          renderPreview();
          setStatus({ key: "image.avatar.cleared" });
        });
        dom.onWin("character:changed", function () {
          const w = dom.byId("imgAvWho");
          if (w) w.textContent = avatar!.activeName();
          renderPreview();
        });
        return card;
      },
    });
  }

  return {
    bind: function (a: Avatar): void {
      avatar = a;
    },
    setStatus: setStatus,
    preview: renderPreview,
    mount: function (): void {
      dom.whenReady(injectCard);
    },
  };
}
