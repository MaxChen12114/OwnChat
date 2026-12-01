/**
 * The gallery's view: the stylesheet, the workshop tab and panel, the tile grid, and the hook that
 * attaches the tab whenever the workshop modal is built.
 *
 * The workshop rewrites its own innerHTML on every open, which wipes the tab and the panel while a
 * one-shot "done" flag still says mounted; every open therefore re-attaches whatever is missing,
 * idempotent by element presence. The hooking is deliberately not a MutationObserver: watching the
 * whole body during a streaming chat cost a getElementById per DOM mutation.
 *
 * Concurrent renders used to interleave — each cleared the grid, awaited a thumbnail, then appended.
 * The sequence number makes a stale pass drop its work instead.
 * @module services/image/gallery/view
 */
import type { GalleryDeps, GalleryEl } from "./deps";
import type { GalleryItem } from "../gallery";
import type { GalleryStore } from "./store";
import { EMPTY_GRID_TEXT, fallbackUrlOf, metaTextOf } from "../gallery";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The one action the grid needs from the product (delete re-renders). */
export interface GalleryViewActions {
  remove(id: string): void;
}

/** The view surface the product and the adapter share. */
export interface GalleryView {
  /** Render the grid (the product's `pull`). */
  renderGrid(): void;
  /** Attach the tab/panel and the open hook; the adapter calls this at boot. */
  watch(): void;
  /** Open the workshop and show the picture there. */
  openInStudio(url: string): void;
}

/**
 * @param deps - the resolved dependency object.
 * @param store - the metadata list plus the blob cache.
 * @param actions - the product actions the tiles call.
 * @returns The render/mount surface.
 */
export function createGalleryView(deps: GalleryDeps, store: GalleryStore, actions: GalleryViewActions): GalleryView {
  let renderSeq = 0;
  let hooked = false;

  function ensureStyles(): void {
    if (deps.dom.byId("galStyles")) return;
    const s = deps.dom.make("style");
    s.id = "galStyles";
    s.textContent = [
      /* Everything is a theme variable: the old transparent/inherit values made the whole bar
         invisible on light themes, with the panel ghosting over the form beneath it. */
      ".gal-bar{display:flex;gap:6px;align-items:center;margin-bottom:8px;flex-wrap:wrap;}",
      ".gal-btn{display:inline-flex;align-items:center;gap:5px;font-size:12px;padding:4px 10px;border:1px solid var(--border,rgba(127,127,127,.3));border-radius:999px;background:var(--bubble-ai,rgba(127,127,127,.08));color:inherit;cursor:pointer;transition:background .15s,border-color .15s;font-family:inherit;}",
      ".gal-btn:hover{background:var(--bubble-user,rgba(127,127,127,.16));border-color:var(--accent,#8a8a8a);}",
      ".gal-btn svg{width:13px;height:13px;flex:none;}",
      "#galPanel{position:absolute;inset:0;z-index:6;background:var(--bg,#1a1a1a);overflow:auto;padding:16px 20px 20px;box-sizing:border-box;}",
      ".gal-head{display:flex;align-items:flex-start;gap:12px;padding-bottom:12px;margin-bottom:16px;border-bottom:1px solid rgba(127,127,127,.14);}",
      ".gal-head-name{font-size:16px;font-weight:700;display:flex;align-items:center;gap:8px;}",
      ".gal-head-name svg{color:var(--img-accent,var(--ue-tab-accent,#8a8a8a));flex:none;}",
      ".gal-head-desc{font-size:12.5px;line-height:1.65;opacity:.62;margin-top:5px;max-width:560px;}",
      ".gal-toolbar{margin-left:auto;display:flex;gap:6px;flex:none;}",
      ".gal-grid{display:grid;grid-template-columns:repeat(auto-fill,minmax(150px,1fr));gap:12px;}",
      ".gal-cell{position:relative;border:1px solid var(--border,rgba(127,127,127,.3));border-radius:12px;overflow:hidden;background:var(--bubble-ai,rgba(127,127,127,.06));padding:8px;transition:border-color .16s,box-shadow .16s,transform .16s;}",
      ".gal-cell:hover{transform:translateY(-1px);box-shadow:0 4px 16px rgba(0,0,0,.12);border-color:var(--img-accent,var(--ue-tab-accent,#8a8a8a));}",
      ".gal-cell img{width:100%;display:block;cursor:zoom-in;border-radius:8px;background:rgba(127,127,127,.08);min-height:60px;}",
      ".gal-cell .gal-meta{font-size:11px;opacity:.55;margin-top:7px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}",
      ".gal-cell .gal-actions{position:absolute;top:12px;right:12px;display:flex;gap:4px;opacity:0;transition:opacity .15s;}",
      ".gal-cell:hover .gal-actions{opacity:1;}",
      ".gal-cell .gal-actions button{font-size:11px;padding:3px 8px;border-radius:6px;border:none;background:rgba(0,0,0,.6);color:#fff;cursor:pointer;backdrop-filter:blur(4px);}",
      ".gal-empty{border:1px dashed rgba(127,127,127,.3);border-radius:12px;padding:38px 16px;text-align:center;opacity:.6;font-size:12.5px;line-height:1.7;}",
      ".gal-toast{position:fixed;left:50%;bottom:40px;transform:translateX(-50%);background:rgba(0,0,0,.82);color:#fff;padding:8px 14px;border-radius:8px;font-size:13px;z-index:9999;opacity:0;transition:opacity .3s;pointer-events:none;}",
    ].join("\n");
    const head = deps.dom.head();
    if (head) head.appendChild(s);
  }

  function renderGrid(): void {
    const grid = deps.dom.byId("galGrid");
    if (!grid) return;
    const seq = ++renderSeq;
    const items = store.items();
    if (!items.length) {
      if (seq === renderSeq) domSvc.setHtml(grid, domSvc.html`<div class="gal-empty">${EMPTY_GRID_TEXT}</div>`);
      return;
    }
    const built: GalleryEl[] = [];
    const run = async function (): Promise<void> {
      for (let i = 0; i < items.length; i++) {
        const it = items[i];
        const cell = deps.dom.make("div");
        cell.className = "gal-cell";
        const im = deps.dom.make("img");
        im.src = await thumbSrc(it);
        if (seq !== renderSeq) return;
        im.title = metaTextOf(it);
        (function (u: string) {
          im.onclick = function () {
            openInStudio(u);
          };
        })(it.url || it.src);
        const meta = deps.dom.make("div");
        meta.className = "gal-meta";
        meta.textContent = metaTextOf(it);
        const acts = deps.dom.make("div");
        acts.className = "gal-actions";
        const del = deps.dom.make("button");
        del.textContent = "删除";
        del.title = "从画廊删除";
        (function (id: string) {
          del.onclick = function (e: MouseEvent) {
            e.stopPropagation();
            actions.remove(id);
          };
        })(it.id);
        acts.appendChild(del);
        cell.appendChild(im);
        cell.appendChild(meta);
        cell.appendChild(acts);
        built.push(cell);
      }
      if (seq !== renderSeq) return;
      domSvc.clear(grid);
      built.forEach(function (c) {
        grid.appendChild(c);
      });
    };
    run();
  }

  /** Thumbnail source: the cached blob first, the original URL only as a fallback. */
  async function thumbSrc(it: GalleryItem): Promise<string> {
    const b = await store.blobFor(it);
    if (b) return URL.createObjectURL(b);
    return fallbackUrlOf(it);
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
      const p = deps.dom.byId("galPanel");
      if (p) p.style.display = "none";
    } catch (e) { swallow("image.gallery.view", e); }
  }

  function ensureUI(): void {
    const body = deps.dom.byId("imgBody");
    if (!body) return;
    // Idempotent by element presence, not by a one-shot flag: the workshop rewrites its own
    // innerHTML on every open, which wiped the tab and panel while the flag still said "done".
    try {
      if (getComputedStyle(body).position === "static") body.style.position = "relative";
    } catch (e) { swallow("image.gallery.view", e); }
    if (!deps.dom.byId("galToggleBtn")) {
      const tabs = deps.dom.q(deps.dom.doc(), "#imageStudioMask .img-tabs");
      if (!tabs) return;
      const btn = deps.dom.make("button");
      btn.id = "galToggleBtn";
      btn.className = "img-tab";
      btn.setAttribute("role", "tab");
      domSvc.setHtml(btn, domSvc.htmlRaw('<svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="M4 17.5l5-5 3.2 3.2 3.2-3.8 4.1 5"/></svg><span>画廊</span>'));
      tabs.appendChild(btn);
      btn.onclick = function () {
        const p = deps.dom.byId("galPanel");
        if (!p) return;
        const opening = p.style.display !== "block";
        p.style.display = opening ? "block" : "none";
        btn.classList.toggle("active", opening);
        if (opening) renderGrid();
      };
      // Switching back to a form tab hides the panel and clears the tab; bound once, since those
      // two tabs are static markup.
      if (!tabs.__galBound) {
        tabs.__galBound = true;
        deps.dom.on(tabs, "click", function (e) {
          const target = e.target;
          const t = target && target.closest ? target.closest(".img-tab[data-mode]") : null;
          if (!t) return;
          const p = deps.dom.byId("galPanel");
          const g = deps.dom.byId("galToggleBtn");
          if (p) p.style.display = "none";
          if (g) g.classList.remove("active");
        });
      }
    }
    if (!deps.dom.byId("galPanel")) {
      const panel = deps.dom.make("div");
      panel.id = "galPanel";
      panel.style.display = "none";
      // Same anatomy as the form tabs: header block plus a card grid.
      domSvc.setHtml(
        panel,
        domSvc.htmlRaw(
          '<div class="gal-head">' +
            '<div class="gal-head-txt">' +
              '<div class="gal-head-name"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="M4 17.5l5-5 3.2 3.2 3.2-3.8 4.1 5"/></svg>画廊</div>' +
              '<div class="gal-head-desc">生成过的图片都会留在这里。点图片可放回下方输出区查看或另存；悬停图片可删除。</div>' +
            "</div>" +
            '<div class="gal-toolbar">' +
              '<button id="galRefreshBtn" class="img-btn"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v3.5h-3.5"/></svg>刷新</button>' +
              '<button id="galBackBtn" class="img-btn"><svg viewBox="0 0 24 24" width="13" height="13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M19 12H5"/><path d="M11 6l-6 6 6 6"/></svg>返回生成</button>' +
            "</div>" +
          "</div>" +
          '<div class="gal-grid" id="galGrid"></div>',
        ),
      );
      body.appendChild(panel);
      const back = deps.dom.q(panel, "#galBackBtn");
      if (back) {
        back.onclick = function () {
          panel.style.display = "none";
          const g = deps.dom.byId("galToggleBtn");
          if (g) g.classList.remove("active");
        };
      }
      const refresh = deps.dom.q(panel, "#galRefreshBtn");
      if (refresh) {
        refresh.onclick = function () {
          renderGrid();
        };
      }
    }
    renderGrid();
  }

  // The workshop modal is created on demand, so there is nothing to observe at load. Watching the
  // whole body instead cost a getElementById per DOM mutation during a streaming chat; hooking the
  // workshop's open entry point and retrying a few times after startup is enough.
  function hookWorkshopOpen(): boolean {
    try {
      const studio = deps.services.studio;
      if (studio && typeof studio.open === "function" && !hooked) {
        const origOpen = studio.open;
        studio.open = function (mode?: string): void {
          origOpen.call(studio, mode);
          setTimeout(ensureUI, 50);
          setTimeout(ensureUI, 400); // second pass in case the modal builds asynchronously
        };
        hooked = true;
      }
      return !!(studio && hooked);
    } catch (e) {
      return false;
    }
  }

  function watch(): void {
    ensureStyles();
    if (deps.dom.byId("imgBody")) ensureUI();
    if (hookWorkshopOpen()) return;
    // image-embed may not be loaded yet; retry a few times instead of observing forever.
    [1500, 4000, 8000].forEach(function (ms) {
      setTimeout(function () {
        hookWorkshopOpen();
      }, ms);
    });
  }

  return { renderGrid: renderGrid, watch: watch, openInStudio: openInStudio };
}
