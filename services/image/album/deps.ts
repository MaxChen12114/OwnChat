/**
 * The local album's dependency surface: the app token, the original fetch (before the capture
 * wrapper), the blob reader, the dialogs, the character/chat-image services and the DOM port.
 *
 * Why this file exists: the album used to be a 234-line classic script that captured
 * `window.fetch.bind(window)`, replaced `window.fetch`, read `window.localStorage`,
 * `window.characterSvc`, `window.chatImageSvc`, `window.dispatchEvent` and `document` at the point
 * of use. Nothing named the seam. The IndexedDB store, the capture wrapper and the modal are now
 * typed modules under this directory; each receives the {@link AlbumDeps} object and touches
 * nothing else. {@link resolveAlbumDeps} — called by tooling/l0/wiring/image-album.js, which is the
 * adapter — is the seam.
 *
 * The fetch port is the one delicate bit: the original binding is captured here, once, and the
 * capture module installs the replacement through {@link AlbumFetchPort.install}. That keeps the
 * wrapper outside every other wrapper that mounted earlier, exactly like the old script's load
 * order (after image-cache, outside it).
 * @module services/image/album/deps
 */
/** The arguments `window.fetch` accepts. */
export type AlbumFetchInput = RequestInfo | URL;
/** The next fetch in the chain (the original, un-wrapped one). */
export type AlbumNextFetch = (input: AlbumFetchInput, init?: RequestInit) => Promise<Response>;

/** The fetch seam: capture once, install the wrapper once. */
export interface AlbumFetchPort {
  /** The binding captured at resolve time; the wrapper's `next`. */
  original: AlbumNextFetch;
  /** Install the capture wrapper as `window.fetch`. */
  install(wrapper: (input: AlbumFetchInput, init: RequestInit | undefined, next: AlbumNextFetch) => Promise<Response>): void;
}

/** One DOM handle as the modal uses it. */
export interface AlbumEl extends HTMLElement {
  /** `<img>` source / `<a download>` target. */
  src?: string;
  href?: string;
  download?: string;
  /** Lazy-load hint on the tile images. */
  loading?: string;
}

/** The event shape the mask listener reads. */
export interface AlbumEvent {
  readonly target: AlbumEl | null;
}

/** DOM access; the adapter binds these to the real document, each call guarded. */
export interface AlbumDom {
  body(): AlbumEl | null;
  head(): AlbumEl | null;
  byId(id: string): AlbumEl | null;
  make(tag: string): AlbumEl;
  q(root: AlbumEl, selector: string): AlbumEl | null;
  on(el: AlbumEl, type: string, listener: (event: AlbumEvent) => void): void;
  /** Open a blob URL in a new tab (the tile click). */
  openUrl(url: string, target: string): void;
}

/** The character card source; a missing module means "default" (the old fallback). */
export interface AlbumCharacter {
  getActiveCard?(): Record<string, unknown> | null;
}

/** The chat base-image / photo sender (`image-chat.js`); `getBaseImage` is the declared overlap. */
export interface AlbumChatImage {
  getBaseImage?(request: { characterId: string }): Promise<string | null>;
  setBaseImage?(request: { characterId: string; imageUrl: string }): Promise<unknown>;
  sendPhoto?(input: Record<string, unknown>): Promise<unknown>;
}

/** Everything the album reads off a `window.<service>` global. */
export interface AlbumServices {
  readonly character: AlbumCharacter | null;
  readonly chatImage: AlbumChatImage | null;
}

/** One dependency object per album product. */
export interface AlbumDeps {
  readonly dom: AlbumDom;
  readonly fetchPort: AlbumFetchPort;
  /** The app token the `/img/*` endpoints require (only those; never a provider key). */
  authToken(): string;
  /** FileReader → data URL; rejects with the reader error. */
  readDataUrl(blob: Blob): Promise<string>;
  /** The `imagealbum:changed` event the grid listens for. */
  emit(name: string): void;
  readonly alert: (message: string) => void;
  readonly prompt: (message: string, fallback?: string) => string | null;
  readonly services: AlbumServices;
}

/** A handle is an element when it can take listeners; the only narrowing this slice does. */
function isEl(value: unknown): value is AlbumEl {
  return !!value && typeof value === "object" && "addEventListener" in value;
}

/** The narrowing as a value: `isEl` answers yes, this hands back the handle. */
function elOf(value: unknown): AlbumEl | null {
  return isEl(value) ? value : null;
}

/**
 * Resolve the album dependency object from the browser globals.
 *
 * The fetch binding is captured here, before anything is installed, so the wrapper's `next` is the
 * same original the old script held.
 * @returns The dependency object the store, the capture and the modal receive.
 */
export function resolveAlbumDeps(): AlbumDeps {
  const original: AlbumNextFetch = window.fetch.bind(window);

  const dom: AlbumDom = {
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
    q(root: AlbumEl, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    on(el: AlbumEl, type: string, listener: (event: AlbumEvent) => void) {
      el.addEventListener(type, function (event: Event) {
        listener({ target: elOf(event.target) });
      });
    },
    openUrl(url: string, target: string) {
      window.open(url, target);
    },
  };

  return {
    dom: dom,
    fetchPort: {
      original: original,
      install(wrapper: (input: AlbumFetchInput, init: RequestInit | undefined, next: AlbumNextFetch) => Promise<Response>): void {
        window.fetch = function (input: AlbumFetchInput, init?: RequestInit): Promise<Response> {
          return wrapper(input, init, original);
        };
      },
    },
    authToken(): string {
      try {
        return window.localStorage.getItem("cfw_auth_token_v1") || "";
      } catch (e) {
        return "";
      }
    },
    readDataUrl(blob: Blob): Promise<string> {
      return new Promise<string>(function (res, rej) {
        const fr = new FileReader();
        fr.onload = function () {
          res(String(fr.result || ""));
        };
        fr.onerror = function () {
          rej(fr.error);
        };
        fr.readAsDataURL(blob);
      });
    },
    emit(name: string): void {
      try {
        window.dispatchEvent(new CustomEvent(name));
      } catch (e) { swallow("image.album.deps", e); }
    },
    alert(message: string): void {
      window.alert(message);
    },
    prompt(message: string, fallback?: string): string | null {
      return window.prompt(message, fallback);
    },
    services: {
      get character() {
        return window.hostApi.service("characterSvc") || null;
      },
      get chatImage() {
        return window.hostApi.service("chatImageSvc") || null;
      },
    },
  };
}
