/**
 * The attachment rendering half: the injected stylesheet, the text chip, the image card, the
 * in-bubble block, the pending strip above the composer and the long-user-message fold.
 *
 * Why one module: these five renderers share the same two rules — images on top, file chips below,
 * and every card/chip is removable through a callback the caller owns. Splitting them would put the
 * `.att-*` class names and the ZCode ordering in five files that must agree.
 * @module services/ui/attachments/render
 */
import type { AttachDeps } from "./deps";
import type { AttachStorage } from "./storage";
import type { AttachLate } from "./deps";
import type { AttachCore, AttFileMeta, AttImageMeta, AttMetaLike, AttPendingImage, AttPendingText } from "../attachments";
import { typeColor } from "../attachments";
import { arrOf, isPlainRecord } from "./values";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The block options: where to insert and how a removal is reported. */
export interface RenderOpts {
  /** Insert the attachment block BEFORE that element (in chat: above the bubble). */
  before?: HTMLElement;
  onRemoveFile?(file: AttFileMeta): void;
  onRemoveImage?(image: AttImageMeta): void;
}

/** What the facade and the core's pending hook call. */
export interface AttachRender {
  ensureCss(): void;
  renderInto(container: HTMLElement, att: unknown, opts?: RenderOpts): HTMLElement;
  renderPendingBar(): void;
  renderAttachmentsInto(bubble: HTMLElement, att: unknown): void;
  applyUserFold(bubble: HTMLElement): void;
}

const DOC_SVG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z"/><path d="M14 3v5h5"/></svg>';

// ───────── CSS (self-injected, colors via theme tokens) ─────────
const STYLE_ID = "attachStyles";
const CSS_TEXT = `
.att-strip{pointer-events:auto;width:100%;max-width:var(--content-max);margin:0 auto 8px;display:flex;flex-wrap:wrap;gap:8px;align-items:flex-start;}
.att-strip:empty{display:none;}
.att-chip{position:relative;display:inline-flex;align-items:center;gap:8px;max-width:min(250px,72vw);padding:8px 14px;border-radius:999px;background:var(--bubble-ai,rgba(127,127,127,.10));border:1px solid var(--border,rgba(127,127,127,.24));box-shadow:0 1px 6px rgba(0,0,0,.10);font-size:12.5px;line-height:1.2;color:inherit;}
.att-chip-ico{flex:none;display:inline-flex;align-items:center;justify-content:center;width:18px;height:18px;}
.att-chip-ico svg{width:18px;height:18px;display:block;}
.att-chip-name{min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-weight:600;}
.att-chip-trunc{flex:none;font-size:10px;font-weight:700;line-height:1;padding:3px 6px;border-radius:999px;color:#ffb648;border:1px solid rgba(255,182,72,.45);background:rgba(255,182,72,.12);}
.att-x{flex:none;width:19px;height:19px;border:none;border-radius:999px;background:rgba(127,127,127,.18);color:inherit;cursor:pointer;font-size:13px;line-height:1;padding:0;display:inline-flex;align-items:center;justify-content:center;opacity:.65;transition:opacity .15s,background .15s;}
.att-x:hover{opacity:1;background:rgba(232,96,125,.28);}
.att-wrap{display:flex;flex-direction:column;gap:6px;max-width:100%;margin:0 0 6px;}
.att-wrap:empty{display:none;}
.att-chips{display:flex;flex-wrap:wrap;gap:6px;}
.att-cards{display:flex;flex-wrap:wrap;gap:6px;}
.att-cards:empty{display:none;}
.att-card{position:relative;flex:none;height:96px;border-radius:10px;overflow:hidden;border:1px solid var(--border,rgba(127,127,127,.28));cursor:zoom-in;background:rgba(127,127,127,.12);transition:transform .15s ease,box-shadow .15s ease;}
.att-card:hover{transform:translateY(-1px);box-shadow:0 6px 18px rgba(0,0,0,.28);}
.att-card img{display:block;height:100%;width:auto;max-width:min(320px,60vw);object-fit:cover;}
.att-card.att-missing{display:flex;align-items:center;justify-content:center;width:120px;cursor:default;color:var(--muted,#9a9a9a);font-size:10.5px;text-align:center;padding:0 8px;line-height:1.4;}
.att-card .att-x{position:absolute;right:4px;top:4px;background:rgba(20,20,20,.72);color:#fff;}
#attLightbox{position:fixed;inset:0;background:rgba(0,0,0,.86);-webkit-backdrop-filter:blur(6px);backdrop-filter:blur(6px);display:flex;align-items:center;justify-content:center;z-index:9990;padding:24px;box-sizing:border-box;animation:attFade .16s ease;}
#attLightbox img{max-width:92vw;max-height:86vh;object-fit:contain;border-radius:10px;box-shadow:0 30px 80px rgba(0,0,0,.6);touch-action:none;user-select:none;-webkit-user-select:none;-webkit-touch-callout:none;will-change:transform;}
#attLightbox img.zoom-anim{transition:transform .18s ease;}
#attLightbox .att-lb-hint{position:absolute;bottom:16px;left:50%;transform:translateX(-50%);color:rgba(255,255,255,.6);font-size:11px;letter-spacing:.02em;pointer-events:none;white-space:nowrap;text-shadow:0 1px 4px rgba(0,0,0,.6);}
#attLightbox .att-lb-nav{position:absolute;top:50%;transform:translateY(-50%);width:40px;height:40px;border-radius:50%;border:1px solid rgba(255,255,255,.22);background:rgba(30,30,30,.7);color:#fff;font-size:18px;line-height:1;cursor:pointer;display:none;align-items:center;justify-content:center;font-family:inherit;}
#attLightbox .att-lb-nav.show{display:flex;}
#attLightbox .att-lb-nav:hover{background:rgba(60,60,60,.85);}
#attLightbox .att-lb-nav.prev{left:12px;}
#attLightbox .att-lb-nav.next{right:12px;}
#attLightbox .att-lb-count{position:absolute;bottom:17px;left:16px;color:rgba(255,255,255,.7);font-size:12px;font-variant-numeric:tabular-nums;}
@media (max-width:640px){#attLightbox .att-lb-nav{top:auto;bottom:40px;transform:none;}}
.att-lb-bar{position:absolute;top:14px;right:16px;display:flex;gap:8px;}
.att-lb-bar a,.att-lb-bar button{display:inline-flex;align-items:center;gap:6px;height:32px;padding:0 12px;border-radius:9px;border:1px solid rgba(255,255,255,.22);background:rgba(30,30,30,.7);color:#fff;font-size:12px;text-decoration:none;cursor:pointer;font-family:inherit;}
.att-lb-bar a:hover,.att-lb-bar button:hover{background:rgba(60,60,60,.85);}
@keyframes attFade{from{opacity:0}to{opacity:1}}
@media (prefers-reduced-motion:reduce){.att-card{transition:none;}#attLightbox{animation:none;}}
@media (max-width:640px){.att-card{height:76px;}#attLightbox{padding:12px;}}
`;

/** Narrow a message's attachment object to the shape the renderers read. */
function attMetaOf(value: unknown): AttMetaLike {
  const out: AttMetaLike = {};
  const rec = isPlainRecord(value) ? value : {};
  const files = arrOf(rec.files)
    .filter(isPlainRecord)
    .map(fileOf);
  const images = arrOf(rec.images)
    .filter(isPlainRecord)
    .map(imageOf);
  const mem = arrOf(rec._memImages)
    .filter(isPlainRecord)
    .map(imageOf);
  if (files.length) out.files = files;
  if (images.length) out.images = images;
  if (mem.length) out._memImages = mem;
  return out;
}

function fileOf(rec: Record<string, unknown>): AttFileMeta {
  const out: AttFileMeta = {};
  if (typeof rec.id === "string") out.id = rec.id;
  if (typeof rec.name === "string") out.name = rec.name;
  if (typeof rec.chars === "number") out.chars = rec.chars;
  if (typeof rec.truncated === "boolean") out.truncated = rec.truncated;
  if (typeof rec.text === "string") out.text = rec.text;
  return out;
}

function imageOf(rec: Record<string, unknown>): AttImageMeta {
  const out: AttImageMeta = {};
  if (typeof rec.id === "string") out.id = rec.id;
  if (typeof rec.name === "string") out.name = rec.name;
  if (typeof rec.dataUrl === "string") out.dataUrl = rec.dataUrl;
  if (typeof rec.w === "number") out.w = rec.w;
  if (typeof rec.h === "number") out.h = rec.h;
  return out;
}

/** The legacy tooltip reads a member the core never carried; keep the observable string as-is. */
function legacyMaxChars(core: AttachCore): string {
  const raw: unknown = core;
  if (!raw || typeof raw !== "object" || !("ATT_MAX_CHARS" in raw)) return "undefined";
  return String(raw.ATT_MAX_CHARS);
}

/**
 * Build the renderers.
 * @param deps - platform ports (the DOM, object URLs).
 * @param coreOf - the attachment core, available after the host finishes constructing it.
 * @param storage - blob reads for history-restored images.
 * @param late - the lightbox opener, filled right after this factory returns.
 * @returns The five render entry points.
 */
export function createAttachRender(deps: AttachDeps, coreOf: () => AttachCore | null, storage: AttachStorage, late: AttachLate): AttachRender {
  function core(): AttachCore {
    const c = coreOf();
    if (!c) throw new Error("attachments core is not mounted yet");
    return c;
  }

  function ensureCss(): void {
    if (deps.dom.byId(STYLE_ID)) return;
    const s = deps.dom.make("style");
    s.id = STYLE_ID;
    s.textContent = CSS_TEXT;
    const head = deps.dom.head();
    (head || deps.dom.root()).appendChild(s);
  }

  // ───────── Rendering: text chip ─────────
  // Pill + colored doc icon + truncated filename; a visible "truncated" badge replaces the
  // hover-only title (mobile has no hover at all).
  function makeChipEl(f: AttFileMeta, onRemove: (() => void) | null): HTMLElement {
    const el = deps.dom.make("span");
    el.className = "att-chip";
    el.title = deps.t("attachment.chipTitle", { name: String(f.name), size: core().fmtChars(f.chars) }) + (f.truncated ? deps.t("attachment.truncatedInline") : "");
    const ico = deps.dom.make("span");
    ico.className = "att-chip-ico";
    ico.style.color = typeColor(f.name);
    domSvc.setHtml(ico, domSvc.htmlTrusted(DOC_SVG, "icon:repository-table"));
    const nm = deps.dom.make("span");
    nm.className = "att-chip-name";
    nm.textContent = String(f.name);
    el.appendChild(ico);
    el.appendChild(nm);
    if (f.truncated) {
      const tg = deps.dom.make("span");
      tg.className = "att-chip-trunc";
      tg.textContent = deps.t("attachment.truncated");
      tg.title = deps.t("attachment.truncatedTitle", { chars: core().fmtChars(f.chars), max: legacyMaxChars(core()) });
      el.appendChild(tg);
    }
    if (onRemove) {
      const x = deps.dom.make("button");
      x.type = "button";
      x.className = "att-x";
      x.textContent = "×";
      x.title = deps.t("attachment.remove");
      x.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        onRemove();
      });
      el.appendChild(x);
    }
    return el;
  }

  // ───────── Rendering: image card (+ lightbox) ─────────
  // srcOf: use the in-memory dataUrl when present; on history restore fetch the blob by id
  // from IDB and convert to an objectURL (cached, bounded eviction).
  const urlCache = new Map<string, string>();
  const URL_CACHE_MAX = 40;

  function cachedUrl(id: string, blob: Blob): string {
    const hit = urlCache.get(id);
    if (hit) return hit;
    const u = deps.win.objectUrl(blob);
    urlCache.set(id, u);
    if (urlCache.size > URL_CACHE_MAX) {
      const firstKey = urlCache.keys().next().value;
      if (firstKey !== undefined) {
        try {
          deps.win.revokeUrl(urlCache.get(firstKey) || "");
        } catch (e) {
          /* a revoked URL is already gone */
        }
        urlCache.delete(firstKey);
      }
    }
    return u;
  }

  function makeCardEl(meta: AttImageMeta | null | undefined, src: string, onRemove: (() => void) | null): HTMLElement {
    if (!src) {
      const ph = deps.dom.make("div");
      ph.className = "att-card att-missing";
      ph.textContent = deps.t("attachment.imageUnavailable");
      ph.title = meta && meta.name ? meta.name : "";
      if (onRemove) {
        const x0 = deps.dom.make("button");
        x0.type = "button";
        x0.className = "att-x";
        x0.textContent = "×";
        x0.addEventListener("click", function (e) {
          e.preventDefault();
          e.stopPropagation();
          onRemove();
        });
        ph.appendChild(x0);
      }
      return ph;
    }
    const card = deps.dom.make("div");
    card.className = "att-card";
    const img = deps.dom.make("img");
    img.src = src;
    img.alt = (meta && meta.name) || deps.t("attachment.imageAlt");
    // Memory: a full history restore decodes every attachment image of the conversation —
    // keep offscreen ones unloaded / undecoded.
    try {
      img.loading = "lazy";
      img.decoding = "async";
    } catch (e) {
      /* older engines ignore both hints */
    }
    card.appendChild(img);
    card.addEventListener("click", function () {
      // Collect the loaded images of this group for the lightbox -> multi-image nav (placeholder
      // cards have no img and are skipped automatically)
      let group: Array<{ src: string; name: string }> = [];
      let idx = 0;
      try {
        const parent = card.parentNode;
        const imgs = parent && "querySelectorAll" in parent ? parent.querySelectorAll(".att-card img") : [];
        for (let i = 0; i < imgs.length; i++) {
          const im = imgs[i];
          if ("src" in im && im.src) group.push({ src: String(im.src), name: "alt" in im ? String(im.alt || "") : "" });
          if (im === img) idx = group.length - 1;
        }
      } catch (e) {
        /* the lightbox opens without a nav list */
      }
      if (late.openLightbox) late.openLightbox(src, (meta && meta.name) || "", group.length > 1 ? group : null, idx);
    });
    if (onRemove) {
      const x = deps.dom.make("button");
      x.type = "button";
      x.className = "att-x";
      x.textContent = "×";
      x.title = deps.t("attachment.remove");
      x.addEventListener("click", function (e) {
        e.preventDefault();
        e.stopPropagation();
        onRemove();
      });
      card.appendChild(x);
    }
    return card;
  }

  // The one "append an image card" entry: dataUrl is used directly; with only an id, place the
  // placeholder first and swap in the real image once IDB yields the blob.
  function appendImageCard(container: HTMLElement, meta: AttImageMeta | null | undefined, onRemove: (() => void) | null): HTMLElement {
    const inner = makeCardEl(meta, (meta && meta.dataUrl) || "", onRemove);
    container.appendChild(inner);
    if (meta && !meta.dataUrl && meta.id) {
      const id = meta.id;
      storage.get(id).then(function (blob) {
        if (!blob) return; // not on this device / already cleaned -> keep the placeholder
        const real = makeCardEl(meta, cachedUrl(id, blob), onRemove);
        if (inner.parentNode === container) container.replaceChild(real, inner);
      });
    }
    return inner;
  }

  // Render one {files, images, _memImages} bundle into a container.
  // opts.before: insert the attachment block BEFORE that element (in chat = above the bubble,
  // its own block like ZCode); omit to append at the end (pending strip use).
  function renderInto(container: HTMLElement, attValue: unknown, opts?: RenderOpts): HTMLElement {
    if (!container || !attValue) return container;
    ensureCss();
    const o = opts || {};
    const att = attMetaOf(attValue);
    const beforeParent = o.before ? deps.dom.of(o.before.parentNode) : null;
    const host: HTMLElement = beforeParent || container;
    let wrap = host.querySelector(":scope > .att-wrap");
    if (!wrap) {
      const made = deps.dom.make("div");
      made.className = "att-wrap";
      if (o.before && beforeParent === host) host.insertBefore(made, o.before);
      else host.appendChild(made);
      wrap = made;
    }
    // ZCode order: image thumbnails on top, file chips on the next row, bubble at the bottom
    const imgs = att._memImages && att._memImages.length ? att._memImages : att.images || [];
    if (imgs.length) {
      const cards = deps.dom.make("div");
      cards.className = "att-cards";
      wrap.appendChild(cards);
      imgs.forEach(function (m) {
        appendImageCard(cards, m, o.onRemoveImage ? function () {
          if (o.onRemoveImage && m) o.onRemoveImage(m);
        } : null);
      });
    }
    if (att.files && att.files.length) {
      const row = deps.dom.make("div");
      row.className = "att-chips";
      att.files.forEach(function (f) {
        row.appendChild(makeChipEl(f, o.onRemoveFile ? function () {
          if (o.onRemoveFile) o.onRemoveFile(f);
        } : null));
      });
      wrap.appendChild(row);
    }
    return container;
  }

  // ───────── Pending strip (above the composer) ─────────
  let stripEl: HTMLElement | null = null;

  function mountStrip(): HTMLElement | null {
    ensureCss();
    if (stripEl && stripEl.parentNode) return stripEl;
    const anchor = deps.dom.byId("composer");
    const floating = deps.dom.q(".input-floating");
    if (!anchor && !floating) return null;
    const made = deps.dom.make("div");
    made.id = "attachStrip";
    made.className = "att-strip";
    if (anchor && anchor.parentNode) {
      const parent = anchor.parentNode;
      if (parent && typeof parent === "object" && "insertBefore" in parent) parent.insertBefore(made, anchor);
    } else if (floating) floating.insertBefore(made, floating.firstChild);
    stripEl = made;
    return stripEl;
  }

  function renderPendingBar(): void {
    const el = mountStrip();
    if (!el) return;
    el.textContent = "";
    const all = core().list();
    if (!all.length) {
      el.style.display = "none";
      return;
    }
    el.style.display = "";
    // Same order as in chat: images on top, file chips below (each removable)
    const imgs = all.filter(function (p): p is AttPendingImage {
      return p.kind === "image";
    });
    const files = all.filter(function (p): p is AttPendingText {
      return p.kind === "text";
    });
    if (imgs.length) {
      const cards = deps.dom.make("div");
      cards.className = "att-cards";
      imgs.forEach(function (p) {
        appendImageCard(cards, p, function () {
          core().remove(p.id);
        });
      });
      el.appendChild(cards);
    }
    if (files.length) {
      const row = deps.dom.make("div");
      row.className = "att-chips";
      files.forEach(function (p) {
        row.appendChild(makeChipEl(p, function () {
          core().remove(p.id);
        }));
      });
      el.appendChild(row);
    }
  }

  // ───────── History-restore rendering + long-message fold ─────────
  // Render a restored message's attachments ABOVE the bubble (chips + image cards, ZCode look)
  function renderAttachmentsInto(bubble: HTMLElement, attValue: unknown): void {
    if (!bubble || !attValue) return;
    const att = attMetaOf(attValue);
    if (!core().attHasAny(att) && !(att._memImages && att._memImages.length)) return;
    try {
      const target = deps.dom.of(bubble.parentNode) || bubble;
      renderInto(target, att, { before: bubble });
    } catch (e) {
      /* a bubble without a stable parent still renders nothing */
    }
  }

  const USER_FOLD_CHARS = 420;
  const USER_FOLD_LINES = 12;
  // Long user-message fold (2026-09-14): pasted long texts collapse the bubble (bottom fade +
  // expand arrow) instead of flooding the screen. Presentation only: the session keeps the
  // full content (retry/resend read the session, not the bubble text), so nothing is lost.
  function applyUserFold(bubble: HTMLElement): void {
    if (!bubble || bubble.querySelector(":scope > .uc-wrap")) return;
    const raw = bubble.textContent || "";
    if (raw.length <= USER_FOLD_CHARS && raw.split(String.fromCharCode(10)).length <= USER_FOLD_LINES) return;
    const inner = deps.dom.make("div");
    inner.className = "uc-inner";
    // Move text nodes only; the attachment block (att-wrap) stays outside the fold
    Array.prototype.slice.call(bubble.childNodes).forEach(function (n: Node) {
      const el = deps.dom.of(n);
      if (el && el.classList && el.classList.contains("att-wrap")) return;
      inner.appendChild(n);
    });
    if (!inner.childNodes.length) return;
    const wrap = deps.dom.make("div");
    wrap.className = "uc-wrap folded";
    wrap.appendChild(inner);
    bubble.appendChild(wrap);
    const btn = deps.dom.make("button");
    btn.type = "button";
    btn.className = "uc-toggle";
    btn.title = "展开全文";
    btn.setAttribute("aria-label", "展开全文");
    domSvc.setHtml(btn, domSvc.htmlRaw('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>'));
    btn.addEventListener("click", function (e) {
      e.stopPropagation();
      const folded = wrap.classList.toggle("folded");
      btn.title = folded ? "展开全文" : "收起";
      btn.setAttribute("aria-label", btn.title);
    });
    bubble.appendChild(btn);
  }

  return { ensureCss: ensureCss, renderInto: renderInto, renderPendingBar: renderPendingBar, renderAttachmentsInto: renderAttachmentsInto, applyUserFold: applyUserFold };
}
