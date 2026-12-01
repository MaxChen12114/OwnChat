/**
 * The workshop gallery's dependency surface: the metadata storage, the blob download, the toast,
 * the workshop opener and the DOM port.
 *
 * Why this file exists: the gallery used to be a 249-line classic script that read
 * `window.localStorage`, `window.crypto`, `indexedDB`, `window.fetch`, `window.feedbackSvc`,
 * `window.imageStudioSvc`, `window.hostApi` and `document` at the point of use. Nothing named the
 * seam. The list/blob store, the view and the product are now typed modules under this directory;
 * each receives the {@link GalleryDeps} object and touches nothing else.
 * {@link resolveGalleryDeps} — called by tooling/l0/wiring/image-gallery.js, which is the adapter —
 * is the seam.
 *
 * The workshop is created on demand, so the opener stays a getter: the hook pass installs itself
 * once image-embed has mounted, and retries a few times when it loads later.
 * @module services/image/gallery/deps
 */
import type { ImageStudioProduct } from "../embed";
import type { FeedbackApi } from "../../ui/feedback";
import { LS_META } from "../gallery";

/** A DOM handle as the gallery uses it; expandos are the idempotence markers the old code set. */
export interface GalleryEl extends HTMLElement {
  /** `<img>` source. */
  src?: string;
  /** `<a download>` target (only the tile's open path sets src). */
  href?: string;
  /** Tab bind marker, so a re-injection cannot add a second listener. */
  __galBound?: boolean;
}

/** The event shape the tab listener reads (it filters on the clicked tab). */
export interface GalleryEvent {
  readonly target: GalleryEl | null;
}

/** DOM access; the adapter binds these to the real document, each call guarded. */
export interface GalleryDom {
  doc(): Document;
  body(): GalleryEl | null;
  head(): GalleryEl | null;
  byId(id: string): GalleryEl | null;
  q(root: GalleryEl | Document, selector: string): GalleryEl | null;
  make(tag: string): GalleryEl;
  /** `el.addEventListener(type, listener)` with the target narrowed. */
  on(el: GalleryEl, type: string, listener: (event: GalleryEvent) => void): void;
  /** Run once the document is parsed (immediately when it already is). */
  whenReady(run: () => void): void;
}

/** The metadata list's two storage calls; both guarded at the seam. */
export interface GalleryStorage {
  read(): string | null;
  write(value: string): void;
}

/** Everything the gallery reads off a `window.<service>` global. */
export interface GalleryServices {
  readonly studio: ImageStudioProduct | null;
  readonly feedback: FeedbackApi | null;
}

/** One dependency object per gallery product. */
export interface GalleryDeps {
  readonly dom: GalleryDom;
  readonly storage: GalleryStorage;
  /** One id per favourite; `crypto.randomUUID` when the browser has it. */
  uuid(): string;
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** The app token the download proxy accepts (`cfw_auth_token_v1`). */
  authToken(): string;
  /** Shared toast when the feedback module is loaded; a local element otherwise. */
  toast(message: string): void;
  readonly services: GalleryServices;
}

/** A handle is an element when it can take listeners; the only narrowing this slice does. */
function isEl(value: unknown): value is GalleryEl {
  return !!value && typeof value === "object" && "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
function elOf(value: unknown): GalleryEl | null {
  return isEl(value) ? value : null;
}

/**
 * The fallback toast, kept exactly like the old one: one element `#galToast`, opaque for 2s.
 * @param dom - the DOM port.
 * @param msg - the text.
 */
function fallbackToast(dom: GalleryDom, msg: string): void {
  try {
    let t = dom.byId("galToast");
    if (!t) {
      t = dom.make("div");
      t.id = "galToast";
      t.className = "gal-toast";
      const body = dom.body();
      if (body) body.appendChild(t);
    }
    t.textContent = msg;
    t.style.opacity = "1";
    setTimeout(function () {
      t.style.opacity = "0";
    }, 2000);
  } catch (e) { swallow("image.gallery.deps", e); }
}

/**
 * Resolve the gallery dependency object from the browser globals.
 * @returns The dependency object the store, the view and the product receive.
 */
export function resolveGalleryDeps(): GalleryDeps {
  const dom: GalleryDom = {
    doc() {
      return document;
    },
    body() {
      return elOf(document.body);
    },
    head() {
      return elOf(document.head);
    },
    byId(id: string) {
      try {
        return elOf(document.getElementById(id));
      } catch (e) {
        return null;
      }
    },
    q(root: GalleryEl | Document, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    on(el: GalleryEl, type: string, listener: (event: GalleryEvent) => void) {
      el.addEventListener(type, function (event: Event) {
        listener({ target: elOf(event.target) });
      });
    },
    whenReady(run: () => void) {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { run(); });
      else run();
    },
  };

  return {
    dom: dom,
    storage: {
      read(): string | null {
        try {
          return window.localStorage.getItem(LS_META);
        } catch (e) {
          return null;
        }
      },
      write(value: string): void {
        try {
          window.localStorage.setItem(LS_META, value);
        } catch (e) { swallow("image.gallery.deps", e); }
      },
    },
    uuid(): string {
      return (window.crypto && window.crypto.randomUUID)
        ? window.crypto.randomUUID()
        : ("g-" + Date.now() + "-" + Math.random().toString(16).slice(2));
    },
    fetch(url: string, init?: RequestInit): Promise<Response> {
      return window.fetch(url, init);
    },
    authToken(): string {
      try {
        return window.localStorage.getItem("cfw_auth_token_v1") || "";
      } catch (e) {
        return "";
      }
    },
    toast(message: string): void {
      const feedback = window.hostApi.service("feedbackSvc");
      if (feedback && feedback.toast) {
        feedback.toast(message, { ms: 2000 });
        return;
      }
      fallbackToast(dom, message);
    },
    services: {
      get studio() {
        return window.hostApi.service("imageStudioSvc") || null;
      },
      get feedback() {
        return window.hostApi.service("feedbackSvc") || null;
      },
    },
  };
}
