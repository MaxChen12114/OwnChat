/**
 * One-click generation's dependency surface: the two panels' DOM, the chat transcript read, the
 * prompt-engine fetch, the four dialogs, and the sibling services the buttons call.
 *
 * Why this file exists: the quick panel used to be a 318-line classic script that read
 * `window.imageCommonSvc`, `window.characterSvc`, `window.appSvc`, `window.convSummarySvc`,
 * `window.chatImageSvc`, `window.imageStudioSvc` and `window.hostApi` at the point of use and
 * `document.getElementById` in a dozen places. Nothing named the seam. The markup, the engine
 * ports, the actions and the mount are now typed modules under this directory; each receives the
 * {@link QuickgenDeps} object and touches nothing else. {@link resolveQuickgenDeps} — called by
 * tooling/l0/wiring/image-quickgen.js, which is the adapter — is that seam.
 *
 * Three load-bearing choices:
 *  - `imageCommon` is captured once, exactly like the old `var IC = window.imageCommonSvc` guard:
 *    the engine is required (a build without it logs and publishes nothing), and the module never
 *    reassigns its global after boot.
 *  - The other services are getters. The character card, the conversation summary and the gallery
 *    can all mount or be replaced after this script, and the click that needs them is what should
 *    see the current value.
 *  - The model lists are functions, not values: `/config.js` is read when the prompt is built, not
 *    when this file loads.
 * @module services/image/quickgen/deps
 */
import type { ConvSummarySvc, GallerySvc } from "../../chat/app/deps";
import type { AppFacade } from "../../tools/agent/tools/deps";
import type { ImageStudioProduct } from "../embed";
import type { QuickKind } from "../quickgen";

/** A DOM handle as the panel uses it; expandos are the idempotence markers the old wiring set. */
export interface QuickEl extends HTMLElement {
  /** Inline value on an input/select (the model list is read only through the engine). */
  value?: string;
  /** `<img>` source, set on the placed preview. */
  src?: string;
  /** Bind marker on a mode button, so a re-injection cannot add a second listener. */
  __qgMb?: boolean;
  /** Bind marker on an action button. */
  __qgBound?: boolean;
  /** Mount marker on the sidebar placeholder. */
  __qgDone?: boolean;
}

/** DOM access; the adapter binds these to the real document, each call guarded. */
export interface QuickDom {
  /** The document node (transcript rows and status nodes are queried from it). */
  doc(): Document;
  head(): QuickEl | null;
  byId(id: string): QuickEl | null;
  make(tag: string): QuickEl;
  /** `root.querySelector` with the hit narrowed to {@link QuickEl}. */
  q(root: QuickEl | Document, selector: string): QuickEl | null;
  /** `root.querySelectorAll` as an array of {@link QuickEl}. */
  all(root: QuickEl | Document, selector: string): QuickEl[];
  /** `el.addEventListener(type, listener)`. */
  on(el: QuickEl, type: string, listener: () => void): void;
  /** Run once the document is parsed (immediately when it already is). */
  whenReady(run: () => void): void;
}

/** The image pipeline as the quick panel uses it (`services/image/common.ts`'s product). */
export interface QuickImageCommon {
  styleSuffix(): string;
  genImage(opts: { prompt: string; n?: number; size?: string }): Promise<string[]>;
  /**
   * `string[]` is the ComfyUI branch: it has always answered with its raw URL list, and the panel
   * reads `.fileUrl` off the result exactly like the old wiring did (so that branch reports no
   * image, as before).
   */
  genEdit(opts: {
    prompt: string;
    srcUrl: string;
    steps?: number;
    guidance?: number;
    intervalMs?: number;
    filename?: string;
    onTick?: (status: string) => void;
  }): Promise<{ fileUrl?: string } | string[]>;
}

/** The character card source; a missing module means "no card", not a crash. */
export interface QuickCharacter {
  getActiveCard?(): Record<string, unknown> | null;
}

/** The chat base-image setter (`image-chat.js`); `getBaseImage` is the declared overlap. */
export interface QuickChatImage {
  getBaseImage?(request: { characterId: string }): Promise<string | null>;
  setBaseImage?(request: { characterId: string; imageUrl: string }): Promise<unknown>;
}

/** The three value lists read when a prompt is built, not at load. */
export interface QuickStorage {
  read(key: string): string | null;
  write(key: string, value: string): void;
  remove(key: string): void;
}

/** Everything the panel and the engine ports may touch. */
export interface QuickgenServices {
  readonly imageCommon: QuickImageCommon;
  readonly character: QuickCharacter | null;
  readonly app: AppFacade | null;
  readonly summary: ConvSummarySvc | null;
  readonly studio: ImageStudioProduct | null;
  readonly chatImage: QuickChatImage | null;
  readonly gallery: GallerySvc | undefined;
  /** `/config.js` free-tier model list; absent means the engine's built-in default. */
  freeModels(): unknown;
  /** `/config.js` fast-tier default; absent means the engine's built-in default. */
  fastModel(): unknown;
}

/** One resolved dependency object per quick panel. */
export interface QuickgenDeps {
  readonly dom: QuickDom;
  readonly storage: QuickStorage;
  readonly fetch: (url: string, init?: RequestInit) => Promise<Response>;
  readonly alert: (message: string) => void;
  readonly prompt: (message: string, fallback?: string) => string | null;
  readonly services: QuickgenServices;
}

/** A handle is an element when it can take listeners; the only narrowing this slice does. */
function isEl(value: unknown): value is QuickEl {
  return !!value && typeof value === "object" && "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
function elOf(value: unknown): QuickEl | null {
  return isEl(value) ? value : null;
}

/** The pipeline product is whatever image-common mounted: an object, or missing. */
function isPipeline(value: unknown): value is QuickImageCommon {
  return !!value && typeof value === "object";
}

/**
 * Resolve the quick panel's dependency object from the browser globals.
 *
 * The engine is required. A build without it reports the same message the old script printed and
 * `null` tells the adapter to publish nothing; every other service is optional and guarded where
 * the old code guarded it.
 * @returns The dependency object, or null when image-common did not load first.
 */
export function resolveQuickgenDeps(): QuickgenDeps | null {
  // One read, then narrow: the registry answers the same global each call, but a second call is a
  // second property read and would defeat the type predicate's narrowing.
  const common = window.hostApi.service("imageCommonSvc");
  const pipeline = isPipeline(common) ? common : null;
  if (!pipeline) {
    try {
      console.error("[image-quickgen] 缺少 image-common.js，请确认其在本文件之前加载");
    } catch (e) { swallow("image.quickgen.deps", e); }
    return null;
  }

  const dom: QuickDom = {
    doc() {
      return document;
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
    make(tag: string) {
      return document.createElement(tag);
    },
    q(root: QuickEl | Document, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    all(root: QuickEl | Document, selector: string) {
      const out: QuickEl[] = [];
      try {
        const nodes = root.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = elOf(nodes[i]);
          if (el) out.push(el);
        }
      } catch (e) { swallow("image.quickgen.deps", e); }
      return out;
    },
    on(el: QuickEl, type: string, listener: () => void) {
      el.addEventListener(type, listener);
    },
    whenReady(run: () => void) {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { run(); });
      else run();
    },
  };

  return {
    dom: dom,
    storage: {
      read(key: string): string | null {
        try {
          return window.localStorage.getItem(key);
        } catch (e) {
          return null;
        }
      },
      write(key: string, value: string): void {
        try {
          window.localStorage.setItem(key, value);
        } catch (e) { swallow("image.quickgen.deps", e); }
      },
      remove(key: string): void {
        try {
          window.localStorage.removeItem(key);
        } catch (e) { swallow("image.quickgen.deps", e); }
      },
    },
    fetch(url: string, init?: RequestInit): Promise<Response> {
      return window.fetch(url, init);
    },
    alert(message: string): void {
      window.alert(message);
    },
    prompt(message: string, fallback?: string): string | null {
      return window.prompt(message, fallback);
    },
    services: {
      imageCommon: pipeline,
      get character() {
        return window.hostApi.service("characterSvc") || null;
      },
      get app() {
        return window.hostApi.service("appSvc") || null;
      },
      get summary() {
        return window.hostApi.service("convSummarySvc") || null;
      },
      get studio() {
        return window.hostApi.service("imageStudioSvc") || null;
      },
      get chatImage() {
        return window.hostApi.service("chatImageSvc") || null;
      },
      get gallery() {
        return window.hostApi ? window.hostApi.get("gallery") : undefined;
      },
      freeModels() {
        return window.hostApi.service("APP_MODELS_FREE") || [];
      },
      fastModel() {
        return window.hostApi.service("APP_DEFAULT_MODEL_FAST") || "";
      },
    },
  };
}
