/**
 * The attachment lightbox: double-tap zoom, pinch, pan-when-zoomed, wheel zoom, swipe navigation,
 * keyboard navigation and the desktop-shell download.
 *
 * Why its own module: the gestures are ~200 lines of pointer-event geometry with no relationship to
 * the pending strip or the storage adapter, and the lightbox is the only consumer of the CSS that
 * the renderer injects. Pointer Events are one path for touch and mouse; `touchstart`/`mousedown`
 * pairs are deliberately absent.
 * @module services/ui/attachments/lightbox
 */
import type { AttachDeps } from "./deps";

/** One image in the nav list. */
export interface LightboxItem {
  src: string;
  name: string;
}

export interface AttachLightbox {
  openLightbox(src: string, name: string, list: LightboxItem[] | null, index: number): void;
  closeLightbox(): void;
}

/** One pinch baseline: the two-finger distance and midpoint at gesture start. */
interface PinchBase {
  dist: number;
  midX: number;
  midY: number;
  scale0: number;
  tx0: number;
  ty0: number;
}

/** One pan baseline: the pointer position and the translation at gesture start. */
interface PanBase {
  x: number;
  y: number;
  tx0: number;
  ty0: number;
}

/**
 * Build the lightbox.
 * @param deps - platform ports (the DOM, the shell exit, the toast).
 * @param ensureCss - the renderer's stylesheet installer (the lightbox markup needs it).
 * @returns The open/close pair the card renderer and the facade call.
 */
export function createAttachLightbox(deps: AttachDeps, ensureCss: () => void): AttachLightbox {
  let lbEl: HTMLElement | null = null;
  let navFn: ((delta: number) => void) | null = null;

  function closeLightbox(): void {
    if (!lbEl) return;
    if (lbEl.parentNode) lbEl.parentNode.removeChild(lbEl);
    lbEl = null;
    navFn = null;
    deps.dom.doc.removeEventListener("keydown", lbKey, true);
  }

  function lbKey(e: KeyboardEvent): void {
    if (e.key === "Escape") {
      e.stopPropagation();
      closeLightbox();
      return;
    }
    // Multi-image keyboard navigation (desktop)
    if (navFn) {
      if (e.key === "ArrowRight") {
        e.stopPropagation();
        navFn(1);
      } else if (e.key === "ArrowLeft") {
        e.stopPropagation();
        navFn(-1);
      }
    }
  }

  function openLightbox(src: string, name: string, list: LightboxItem[] | null, index: number): void {
    ensureCss();
    closeLightbox();
    const root = deps.dom.make("div");
    root.id = "attLightbox";
    lbEl = root;
    const items: LightboxItem[] = Array.isArray(list) && list.length ? list : [{ src: src, name: name }];
    let cur = Math.max(0, Math.min(items.length - 1, index || 0));
    const img = deps.dom.make("img");
    img.src = src;
    img.alt = name || deps.t("attachment.imageAlt");
    img.draggable = false;
    const hint = deps.dom.make("div");
    hint.className = "att-lb-hint";
    hint.textContent = deps.t("attachment.lightbox.hint");
    const count = deps.dom.make("div");
    count.className = "att-lb-count";
    const bar = deps.dom.make("div");
    bar.className = "att-lb-bar";
    const dl = deps.dom.make("a");
    dl.href = src;
    dl.download = name || "image";
    dl.textContent = deps.t("attachment.lightbox.download");
    // The mobile shell does not support <a download> — route through the shell's
    // export_binary_file (writes into the Android/media visible dir); the web build keeps the
    // native download untouched.
    dl.addEventListener("click", function (e) {
      const sf = deps.services.saveFile;
      if (!sf || typeof sf.isTauri !== "function" || typeof sf.saveBinaryFile !== "function" || !sf.isTauri()) return;
      e.preventDefault();
      e.stopPropagation();
      const it = items[cur] || { src: img.src, name: "" };
      sf.saveBinaryFile(it.src || img.src, it.name || "image.png").then(function (r) {
        const msg = r && r.ok
          ? deps.t("attachment.lightbox.saved", { path: r.path || r.filename || deps.t("attachment.file") })
          : deps.t("attachment.lightbox.saveFailed", { error: (r && r.error) || deps.t("common.unknownError") });
        try {
          const feedback = deps.services.feedback;
          if (feedback && feedback.toast) feedback.toast(msg, 3200);
        } catch (e3) {
          /* the toast is best-effort */
        }
      });
    });
    const op = deps.dom.make("button");
    op.type = "button";
    op.textContent = deps.t("attachment.lightbox.openTab");
    op.addEventListener("click", function (e) {
      e.stopPropagation();
      try {
        deps.win.openUrl(img.src, "_blank");
      } catch (e2) {
        /* a blocked popup only loses the convenience */
      }
    });
    const cl = deps.dom.make("button");
    cl.type = "button";
    cl.textContent = deps.t("common.close");
    bar.appendChild(dl);
    bar.appendChild(op);
    bar.appendChild(cl);
    const prev = deps.dom.make("button");
    prev.type = "button";
    prev.className = "att-lb-nav prev";
    prev.textContent = "‹";
    prev.setAttribute("aria-label", deps.t("attachment.lightbox.prev"));
    const next = deps.dom.make("button");
    next.type = "button";
    next.className = "att-lb-nav next";
    next.textContent = "›";
    next.setAttribute("aria-label", deps.t("attachment.lightbox.next"));
    root.appendChild(img);
    root.appendChild(bar);
    root.appendChild(hint);
    root.appendChild(count);
    root.appendChild(prev);
    root.appendChild(next);
    root.addEventListener("click", function (e) {
      if (e.target === root || e.target === cl) closeLightbox();
    });
    deps.dom.body().appendChild(root);
    deps.dom.doc.addEventListener("keydown", lbKey, true);

    function show(i: number): void {
      cur = Math.max(0, Math.min(items.length - 1, i));
      const it = items[cur];
      reset();
      img.src = it.src;
      img.alt = it.name || deps.t("attachment.imageAlt");
      dl.href = it.src;
      dl.download = it.name || "image";
      const many = items.length > 1;
      prev.classList.toggle("show", many);
      next.classList.toggle("show", many);
      count.textContent = many ? cur + 1 + "/" + items.length : "";
    }
    function nav(delta: number): void {
      if (items.length > 1) show(cur + delta);
    }
    navFn = nav;
    prev.addEventListener("click", function (e) {
      e.stopPropagation();
      nav(-1);
    });
    next.addEventListener("click", function (e) {
      e.stopPropagation();
      nav(1);
    });

    // ── Zoom / pan gestures (Pointer Events: one path for touch and mouse) ──
    let scale = 1;
    let tx = 0;
    let ty = 0;
    const pointers = new Map<number, { x: number; y: number }>();
    let pinchBase: PinchBase | null = null;
    let panBase: PanBase | null = null;
    let lastTap = { t: 0, x: 0, y: 0 };
    let swipeStart: { x: number; y: number } | null = null; // horizontal swipe switches image at 1x
    const MAX_SCALE = 8;
    const MIN_SCALE = 1;
    show(cur);

    function apply(anim: boolean): void {
      if (anim) img.classList.add("zoom-anim");
      else img.classList.remove("zoom-anim");
      img.style.transform = "translate(" + tx + "px," + ty + "px) scale(" + scale + ")";
    }
    function clampPan(): void {
      const maxX = Math.max(0, (img.clientWidth * scale - root.clientWidth) / 2 + 24);
      const maxY = Math.max(0, (img.clientHeight * scale - root.clientHeight) / 2 + 24);
      tx = Math.max(-maxX, Math.min(maxX, tx));
      ty = Math.max(-maxY, Math.min(maxY, ty));
      if (scale <= MIN_SCALE + 0.001) {
        tx = 0;
        ty = 0;
      }
    }
    function zoomAt(factor: number, cx: number, cy: number): void {
      // cx/cy = client focus point; zoom around it (translate outer, scale inner)
      const s0 = scale;
      const s1 = Math.max(MIN_SCALE, Math.min(MAX_SCALE, scale * factor));
      if (s1 === s0) return;
      const rect = img.getBoundingClientRect();
      const cx0 = rect.left + rect.width / 2;
      const cy0 = rect.top + rect.height / 2;
      scale = s1;
      tx = tx + (cx - cx0) * (1 - scale / s0);
      ty = ty + (cy - cy0) * (1 - scale / s0);
      clampPan();
      apply(false);
    }
    function reset(): void {
      scale = 1;
      tx = 0;
      ty = 0;
      apply(true);
    }

    img.addEventListener("pointerdown", function (e) {
      e.preventDefault(); // swallow the synthetic click so pinch/pan never closes on backdrop
      try {
        img.setPointerCapture(e.pointerId);
      } catch (e2) {
        /* capture is an optimisation */
      }
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size === 2) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        pinchBase = {
          dist: dist,
          midX: (pts[0].x + pts[1].x) / 2,
          midY: (pts[0].y + pts[1].y) / 2,
          scale0: scale,
          tx0: tx,
          ty0: ty,
        };
        panBase = null;
      } else if (pointers.size === 1 && scale > MIN_SCALE + 0.001) {
        panBase = { x: e.clientX, y: e.clientY, tx0: tx, ty0: ty };
        swipeStart = null;
      } else if (pointers.size === 1) {
        swipeStart = { x: e.clientX, y: e.clientY };
      }
    });
    img.addEventListener("pointermove", function (e) {
      if (!pointers.has(e.pointerId)) return;
      pointers.set(e.pointerId, { x: e.clientX, y: e.clientY });
      if (pointers.size >= 2 && pinchBase) {
        const pts = Array.from(pointers.values());
        const dist = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y) || 1;
        const midX = (pts[0].x + pts[1].x) / 2;
        const midY = (pts[0].y + pts[1].y) / 2;
        const s0 = pinchBase.scale0;
        const s1 = Math.max(MIN_SCALE, Math.min(MAX_SCALE, s0 * (dist / pinchBase.dist)));
        // Baseline geometry: zoom from the pinch start, keeping the two-finger midpoint fixed
        const rect = img.getBoundingClientRect();
        const cx0 = rect.left + rect.width / 2 - tx;
        const cy0 = rect.top + rect.height / 2 - ty; // untransformed center
        const baseMidDX = pinchBase.midX - (cx0 + pinchBase.tx0);
        const baseMidDY = pinchBase.midY - (cy0 + pinchBase.ty0);
        scale = s1;
        tx = midX - cx0 - baseMidDX * (scale / s0);
        ty = midY - cy0 - baseMidDY * (scale / s0);
        clampPan();
        apply(false);
      } else if (pointers.size === 1 && panBase) {
        tx = panBase.tx0 + (e.clientX - panBase.x);
        ty = panBase.ty0 + (e.clientY - panBase.y);
        clampPan();
        apply(false);
      }
    });
    function onUp(e: PointerEvent): void {
      if (!pointers.has(e.pointerId)) return;
      pointers.delete(e.pointerId);
      if (pointers.size < 2) pinchBase = null;
      if (pointers.size === 1) {
        let rest: { x: number; y: number } | null = null;
        pointers.forEach(function (p) {
          rest = p;
        });
        panBase = scale > MIN_SCALE + 0.001 && rest ? { x: rest.x, y: rest.y, tx0: tx, ty0: ty } : null;
      } else {
        panBase = null;
        if (scale <= MIN_SCALE + 0.001) reset();
      }
      // 1x horizontal swipe -> previous/next image (multi-image only)
      if (swipeStart && scale <= MIN_SCALE + 0.001) {
        const sdx = e.clientX - swipeStart.x;
        const sdy = e.clientY - swipeStart.y;
        if (Math.abs(sdx) > 60 && Math.abs(sdx) > 2 * Math.abs(sdy)) {
          swipeStart = null;
          nav(sdx < 0 ? 1 : -1);
          return;
        }
      }
      swipeStart = null;
      // Double-tap detection (two quick pointerups near the same spot)
      const now = deps.win.now();
      if (now - lastTap.t < 300 && Math.hypot(e.clientX - lastTap.x, e.clientY - lastTap.y) < 28) {
        lastTap = { t: 0, x: 0, y: 0 };
        if (scale > MIN_SCALE + 0.05) reset();
        else zoomAt(2.5, e.clientX, e.clientY);
        return;
      }
      lastTap = { t: now, x: e.clientX, y: e.clientY };
    }
    img.addEventListener("pointerup", onUp);
    img.addEventListener("pointercancel", function (e) {
      pointers.delete(e.pointerId);
      pinchBase = null;
      panBase = null;
      if (scale <= MIN_SCALE + 0.001) reset();
    });
    img.addEventListener(
      "wheel",
      function (e) {
        e.preventDefault();
        zoomAt(e.deltaY < 0 ? 1.15 : 1 / 1.15, e.clientX, e.clientY);
      },
      { passive: false },
    );
  }

  return { openLightbox: openLightbox, closeLightbox: closeLightbox };
}
