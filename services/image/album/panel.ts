/**
 * The local album's modal: stylesheet, open/close, the tile grid and its five per-tile actions
 * (set as base, insert into chat, edit again, download, delete).
 *
 * Object URLs are created per render and revoked on close or re-render, so a long session does not
 * accumulate blobs. Every message, label and dialog wording is the old closure's.
 * @module services/image/album/panel
 */
import type { AlbumDeps, AlbumEl } from "./deps";
import type { AlbumItem } from "../album";
import type { AlbumStore } from "./store";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The panel surface the product publishes (`open`) and the adapter mounts. */
export interface AlbumPanel {
  open(): void;
  renderGrid(): void;
}

/**
 * @param deps - the resolved dependency object.
 * @param store - the IndexedDB store.
 * @returns The modal entry points.
 */
export function createAlbumPanel(deps: AlbumDeps, store: AlbumStore): AlbumPanel {
  let objUrls: string[] = [];

  function ensureStyles(): void {
    if (deps.dom.byId("albumStyles")) return;
    const s = deps.dom.make("style");
    s.id = "albumStyles";
    s.textContent = [
      ".alb-mask{position:fixed;inset:0;z-index:45;display:none;align-items:flex-start;justify-content:center;background:rgba(0,0,0,.55);overflow:auto;padding:32px 16px;}",
      ".alb-mask.open{display:flex;}",
      ".alb-box{width:100%;max-width:720px;background:var(--bg,#1a1a1a);color:inherit;border:1px solid currentColor;border-radius:14px;padding:18px;box-shadow:0 12px 40px rgba(0,0,0,.5);}",
      ".alb-head{display:flex;align-items:center;justify-content:space-between;margin-bottom:12px;}",
      ".alb-title{font-weight:600;font-size:16px;}",
      ".alb-close{background:transparent;border:1px solid rgba(127,127,127,.4);color:inherit;border-radius:8px;cursor:pointer;width:30px;height:30px;}",
      ".alb-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;}",
      ".alb-tile{border:1px solid rgba(127,127,127,.25);border-radius:10px;overflow:hidden;display:flex;flex-direction:column;}",
      ".alb-tile img{width:100%;height:150px;object-fit:cover;display:block;}",
      ".alb-cap{font-size:11px;opacity:.6;padding:4px 6px;max-height:30px;overflow:hidden;}",
      ".alb-acts{display:flex;flex-wrap:wrap;gap:4px;padding:6px;}",
      ".alb-acts button{font-size:11px;padding:3px 7px;border-radius:6px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit;cursor:pointer;}",
      ".alb-acts button:hover{background:rgba(127,127,127,.15);}",
      ".alb-empty{opacity:.6;font-size:13px;padding:24px;text-align:center;}",
    ].join("");
    const head = deps.dom.head();
    if (head) head.appendChild(s);
  }

  function activeCharId(): string {
    try {
      const character = deps.services.character;
      const c = character && character.getActiveCard ? character.getActiveCard() : null;
      return (c && c.id) ? String(c.id) : "default";
    } catch (e) {
      return "default";
    }
  }

  function blobOf(it: AlbumItem): Blob {
    const b = it.blob;
    if (!(b instanceof Blob)) throw new Error("图片数据缺失");
    return b;
  }

  function revokeAll(): void {
    objUrls.forEach(function (u) {
      try {
        URL.revokeObjectURL(u);
      } catch (e) { swallow("image.album.panel", e); }
    });
    objUrls = [];
  }

  function closePanel(): void {
    const m = deps.dom.byId("albumMask");
    if (m) m.classList.remove("open");
    revokeAll();
  }

  function insertIntoChat(objUrl: string): void {
    const chat = deps.dom.byId("chat");
    if (!chat) {
      deps.alert("当前不在聊天页面，无法插入");
      return;
    }
    const spacer = deps.dom.byId("bottom-spacer");
    const row = deps.dom.make("div");
    row.className = "row ai chat-image-row";
    const avatar = deps.dom.make("div");
    avatar.className = "avatar bot";
    const face = deps.dom.make("span");
    face.className = "bot-face";
    face.textContent = "🖼️";
    avatar.appendChild(face);
    const content = deps.dom.make("div");
    content.className = "content";
    const bubble = deps.dom.make("div");
    bubble.className = "bubble ai chat-image-bubble";
    const img = deps.dom.make("img");
    img.src = objUrl;
    img.style.cssText = "max-width:220px;border-radius:10px;display:block;cursor:zoom-in;";
    deps.dom.on(img, "click", function () {
      deps.dom.openUrl(objUrl, "_blank");
    });
    bubble.appendChild(img);
    content.appendChild(bubble);
    const head = deps.dom.make("div");
    head.className = "row-head";
    head.appendChild(avatar);
    row.appendChild(head);
    row.appendChild(content);
    if (spacer) chat.insertBefore(row, spacer);
    else chat.appendChild(row);
    try {
      const hw = deps.dom.byId("history");
      if (hw) hw.scrollTop = hw.scrollHeight;
    } catch (e) { swallow("image.album.panel", e); }
    closePanel();
  }

  function mkBtn(label: string, fn: () => void): AlbumEl {
    const b = deps.dom.make("button");
    b.textContent = label;
    deps.dom.on(b, "click", fn);
    return b;
  }

  function dl(objUrl: string): void {
    const a = deps.dom.make("a");
    a.href = objUrl;
    a.download = "album-" + Date.now() + ".png";
    const body = deps.dom.body();
    if (!body) return;
    body.appendChild(a);
    a.click();
    body.removeChild(a);
  }

  async function setAsBase(it: AlbumItem): Promise<void> {
    try {
      const chatImage = deps.services.chatImage;
      if (!(chatImage && chatImage.setBaseImage)) {
        deps.alert("发图模块未就绪");
        return;
      }
      const dataUrl = await deps.readDataUrl(blobOf(it));
      await chatImage.setBaseImage({ characterId: activeCharId(), imageUrl: dataUrl });
      deps.alert("已设为当前角色的发图基准图");
    } catch (e) {
      deps.alert("失败:" + ((e && e.message) || e));
    }
  }

  async function reEdit(it: AlbumItem): Promise<void> {
    const scene = deps.prompt("把这张改成什么场景/动作？（保持同一人）", "换个场景");
    if (!scene) return;
    try {
      const chatImage = deps.services.chatImage;
      if (!(chatImage && chatImage.sendPhoto)) {
        deps.alert("发图模块未就绪");
        return;
      }
      const dataUrl = await deps.readDataUrl(blobOf(it));
      const res = await chatImage.sendPhoto({ characterId: activeCharId(), scenePrompt: scene, baseImageUrl: dataUrl });
      if (res && typeof res === "object" && "imageUrl" in res && res.imageUrl) {
        await store.add({ url: String(res.imageUrl), prompt: scene });
        renderGrid();
      } else {
        deps.alert("改图未返回结果");
      }
    } catch (e) {
      deps.alert("失败:" + ((e && e.message) || e));
    }
  }

  async function renderGrid(): Promise<void> {
    const grid = deps.dom.byId("albGrid");
    if (!grid) return;
    revokeAll();
    const items = await store.list();
    if (!items.length) {
      domSvc.setHtml(grid, domSvc.htmlRaw('<div class="alb-empty">还没有图片。去工坊/立绘/发图生成后会自动收进这里。</div>'));
      return;
    }
    domSvc.clear(grid);
    items.forEach(function (it) {
      const objUrl = URL.createObjectURL(blobOf(it));
      objUrls.push(objUrl);
      const tile = deps.dom.make("div");
      tile.className = "alb-tile";
      const img = deps.dom.make("img");
      img.src = objUrl;
      img.loading = "lazy";
      const cap = deps.dom.make("div");
      cap.className = "alb-cap";
      cap.textContent = it.prompt || "";
      const acts = deps.dom.make("div");
      acts.className = "alb-acts";
      acts.appendChild(mkBtn("设为基准图", function () {
        setAsBase(it);
      }));
      acts.appendChild(mkBtn("插入对话", function () {
        insertIntoChat(objUrl);
      }));
      acts.appendChild(mkBtn("再改一张", function () {
        reEdit(it);
      }));
      acts.appendChild(mkBtn("下载", function () {
        dl(objUrl);
      }));
      acts.appendChild(mkBtn("删除", function () {
        store.remove(it.id).then(renderGrid);
      }));
      tile.appendChild(img);
      tile.appendChild(cap);
      tile.appendChild(acts);
      grid.appendChild(tile);
    });
  }

  function open(): void {
    ensureStyles();
    let mask = deps.dom.byId("albumMask");
    if (!mask) {
      mask = deps.dom.make("div");
      mask.id = "albumMask";
      mask.className = "alb-mask";
      domSvc.setHtml(mask, domSvc.htmlRaw('<div class="alb-box"><div class="alb-head"><div class="alb-title"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="vertical-align:-2px;margin-right:5px;"><rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="M4 17.5l5-5 3.2 3.2 3.2-3.8 4.1 5"/></svg>本地画廊</div><button class="alb-close" id="albCloseBtn">✕</button></div><div class="alb-grid" id="albGrid"></div></div>'));
      const body = deps.dom.body();
      if (body) body.appendChild(mask);
      const maskEl = mask;
      deps.dom.on(maskEl, "click", function (e) {
        if (e.target === maskEl) closePanel();
      });
      const closeBtn = deps.dom.byId("albCloseBtn");
      if (closeBtn) deps.dom.on(closeBtn, "click", closePanel);
    }
    mask.classList.add("open");
    renderGrid();
  }

  return { open: open, renderGrid: renderGrid };
}
