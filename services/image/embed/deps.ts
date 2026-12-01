/**
 * The image workshop slice's dependency surface: the two page services it talks to, the DOM port the
 * shell and both forms go through, and the one function in this slice allowed to read a
 * `window.<service>` global.
 *
 * Why this file exists: the workshop used to be one 496-line classic script that reached for
 * `window.imageCommonSvc`, `window.imageChannelsSvc` and `window.localStorage` at the point of use
 * and called `document.getElementById` in twenty places. Nothing named a dependency, so every new
 * field or button could invent another global silently. The shell, the forms and the two runs are
 * now typed factory modules under this directory; each receives the {@link EmbedDeps} object and
 * touches nothing else. {@link resolveEmbedDeps} — called by tooling/l0/wiring/image-embed.js, which
 * is the adapter — is the seam.
 *
 * Two choices are load-bearing:
 *  - Both services are captured once, exactly like the old script's `var IC = window...` pair: the
 *    engine is required (a build without it must log and do nothing), the channel registry is not
 *    (a build without it opens the workshop with an empty select), and neither module reassigns its
 *    global after boot, so late binding would buy nothing and hide a rebind.
 *  - {@link El} adds only optional members on top of `HTMLElement`. The vm tests in
 *    test/image-embed.test.mjs and the sibling quickgen/gallery harnesses build plain objects, so
 *    {@link elOf} is a duck-typed user-defined guard (it cannot be `instanceof HTMLElement`), and
 *    every optional member keeps a plain element assignable to the port.
 * @module services/image/embed/deps
 */
import type { Channels, ImageChannel } from "../channels";

/** One DOM handle as the workshop uses it; additions are optional so `HTMLElement` satisfies it. */
export interface El extends HTMLElement {
  /** Input / select / textarea value. */
  value?: string;
  /** Checkbox state on the task-type rows. */
  checked?: boolean;
  /** Run button disabled state when no editable channel exists. */
  disabled?: boolean;
  /** `<input type=file>` selection. */
  files?: FileList | null;
  /** `<img>` source. */
  src?: string;
  /** `<a download>` shaping for a finished picture. */
  href?: string;
  download?: string;
  target?: string;
  rel?: string;
  /** Input name (the task-type query selects by it). */
  name?: string;
  /** Input type discriminator. */
  type?: string;
  /** Mount marker for the left-rail button, so a second boot cannot bind twice. */
  __imgBound?: boolean;
}

/** The event shape the shell's listeners read. `target` is already narrowed. */
export interface DomEvent {
  readonly target: El | null;
  readonly key: string;
  preventDefault(): void;
}

/** DOM access; the adapter binds these to the real document, each call guarded. */
export interface DomPort {
  /** The document node itself — `dom.doc.querySelectorAll` for the task-type checkboxes. */
  readonly doc: Document;
  body(): El | null;
  head(): El | null;
  byId(id: string): El | null;
  make(tag: string): El;
  /** A text node (the task-type label's space + name). */
  textNode(value: string): Text;
  /** Narrow an `unknown` handle (a query hit, an event target) to {@link El}. */
  of(value: unknown): El | null;
  /** `root.querySelector` with the hit narrowed to {@link El}. */
  q(root: El | Document, selector: string): El | null;
  /** `root.querySelectorAll` as an array of {@link El}. */
  all(root: El | Document, selector: string): El[];
  /** `el.addEventListener(type, listener)` with the event narrowed to {@link DomEvent}. */
  on(el: El, type: string, listener: (event: DomEvent) => void): void;
  /** A document-level listener (the ESC close). */
  onDoc(type: string, listener: (event: DomEvent) => void): void;
  /** Run once the document is parsed (immediately when it already is). */
  whenReady(run: () => void): void;
}

/* ── Service shapes ───────────────────────────────────────────────────────────────────────── */

/** What `imageCommonSvc.genImage` accepts (the fields this form fills). */
export interface GenImageRequest {
  prompt: string;
  n: number;
  size: string;
  model: string;
  channel?: ImageChannel;
}

/** What `imageCommonSvc.genEdit` accepts (the fields this form fills). */
export interface GenEditRequest {
  blob: File;
  filename: string;
  image2?: File | null;
  filename2?: string;
  prompt: string;
  model: string;
  steps: number;
  guidance: number;
  taskTypes: string[];
  channel?: ImageChannel;
  intervalMs: number;
  timeoutMs: number;
  isAborted(): boolean;
  onTick(status: string): void;
}

/** The finished edit task; `fileUrl` absent means "success with nothing to show". */
export interface GenEditResult {
  fileUrl?: string;
  taskId?: string;
}

/** The subset of `Response` the download helpers use (a real fetch response satisfies it). */
export interface DownloadResponse {
  ok: boolean;
  status?: number;
  text(): Promise<string>;
  blob(): Promise<Blob>;
}

/** `services/image/common.ts` facade slice the workshop calls. */
export interface ImageCommonFacade {
  getKey(): string;
  dlFetch(url: string, opts?: RequestInit): Promise<DownloadResponse>;
  genImage(request: GenImageRequest): Promise<string[] | null>;
  genEdit(request: GenEditRequest): Promise<GenEditResult | null>;
  /** Programmatic generation follows the active channel when none is passed. */
  getChannel?(): ImageChannel | null;
}

/** Everything the workshop reads off a `window.<service>` global, named as that global. */
export interface EmbedServices {
  readonly imageCommon: ImageCommonFacade;
  /** Absent in builds without the registry: the selects then stay empty. */
  readonly imageChannels: Channels | undefined;
}

/** One dependency object per workshop run. */
export interface EmbedDeps {
  readonly dom: DomPort;
  readonly services: EmbedServices;
}

/* ── The one window read ─────────────────────────────────────────────────────────────────── */

/** A handle is an element when it can take listeners; this is the only narrowing the slice does. */
function isEl(value: unknown): value is El {
  if (!value || typeof value !== "object") return false;
  return "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
function elOf(value: unknown): El | null {
  return isEl(value) ? value : null;
}

/** An event's `key` without naming `KeyboardEvent` (vm harnesses pass plain objects). */
function keyOf(event: Event): string {
  if ("key" in event && typeof event.key === "string") return event.key;
  return "";
}

/** One listener wrapper, so every handler sees the same narrowed shape. */
function wrapListener(listener: (event: DomEvent) => void): (event: Event) => void {
  return function (event: Event) {
    listener({
      target: elOf(event.target),
      key: keyOf(event),
      preventDefault: function () {
        if (typeof event.preventDefault === "function") event.preventDefault();
      },
    });
  };
}

/* ── Legacy key migration ───────────────────────────────────────────────────────────────── */

/** Storage key of the workshop's own channel key; `cfw_image_key_v1`. */
const KEY_LS = "cfw_image_key_v1";
/** The standalone tool's key, imported once and then removed. */
const OLD_KEY_LS = "moark_api_key";

/**
 * One-shot migration from the standalone tool's key. Seeding it on every load used to fight the
 * channel registry's own backfill: the user cleared the key and the next page load put it back.
 */
function migrateLegacyKey(): void {
  try {
    if (!localStorage.getItem(KEY_LS)) {
      const legacy = localStorage.getItem(OLD_KEY_LS);
      if (legacy) {
        localStorage.setItem(KEY_LS, legacy);
        localStorage.removeItem(OLD_KEY_LS);
      }
    }
  } catch (e) { swallow("image.embed.deps", e); }
}

/**
 * Resolve the workshop dependency object from the browser globals.
 *
 * The legacy-key migration runs here because the adapter resolves only after it has confirmed the
 * engine exists — the same order the old script used (the IC guard, then the migration), so a build
 * without image-common never rewrites storage. The missing engine is reported once, with the old
 * message, and `null` tells the adapter to publish nothing.
 * @returns The dependency object, or null when image-common did not load first.
 */
export function resolveEmbedDeps(): EmbedDeps | null {
  const IC = window.hostApi.service("imageCommonSvc");
  if (!IC) {
    try {
      console.error("[image-embed] 缺少 image-common.js，请确认其在本模块前加载");
    } catch (e) { swallow("image.embed.deps", e); }
    return null;
  }
  // Channels are data: the preset is one row, and the select only picks or overrides.
  const C = window.hostApi.service("imageChannelsSvc");

  migrateLegacyKey();

  const dom: DomPort = {
    get doc() {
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
    make(tag: string) {
      return document.createElement(tag);
    },
    textNode(value: string) {
      return document.createTextNode(value);
    },
    of(value: unknown) {
      return elOf(value);
    },
    q(root: El | Document, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    all(root: El | Document, selector: string) {
      const out: El[] = [];
      try {
        const nodes = root.querySelectorAll(selector);
        for (let i = 0; i < nodes.length; i++) {
          const el = elOf(nodes[i]);
          if (el) out.push(el);
        }
      } catch (e) { swallow("image.embed.deps", e); }
      return out;
    },
    on(el: El, type: string, listener: (event: DomEvent) => void) {
      el.addEventListener(type, wrapListener(listener));
    },
    onDoc(type: string, listener: (event: DomEvent) => void) {
      document.addEventListener(type, wrapListener(listener));
    },
    whenReady(run: () => void) {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { run(); });
      else run();
    },
  };

  return { dom: dom, services: { imageCommon: IC, imageChannels: C || undefined } };
}
