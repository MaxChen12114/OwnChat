/**
 * Explicit dependency contract for the avatar slice (`services/image/avatar.ts` plus the settings
 * card under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/image-avatar.js` used to be the whole feature — the
 * `cfw_char_avatar_v1` storage adapter, the `chatImageSvc`/`characterSvc` reads, the
 * `avatar:changed` CustomEvent, the card markup and its status/preview DOM writes, all in one
 * 142-line classic script. The bodies now live behind {@link AvatarDeps}, and
 * {@link resolveAvatarDeps} — called by `tooling/l0/wiring/image-avatar.js`, which is the adapter —
 * is the slice's only page boundary.
 *
 * The card's `status`/`preview` ports are *not* here: they are the card's own DOM writes, wired by
 * the host assembly. This object only carries the page half: storage, the two sibling facades, the
 * event dispatch and the document handles.
 *
 * @module services/image/avatar/deps
 */
import type { SlotRegistryRuntime } from "../../../core/slot-registry";
import type { CardShellApi } from "../../ui/settings-card";
import type { AvatarStorage } from "../avatar";

/** One document handle as the card uses it: `HTMLElement` plus the control members it sets. */
export interface AvatarEl extends HTMLElement {
  /** `<select>` / `<option>` value read on generate. */
  value?: string;
  /** `<img>` source and alt text. */
  src?: string;
  alt?: string;
  /** `<a download>` attributes the "下载" button sets. */
  href?: string;
  download?: string;
  target?: string;
}

/** The document half of the seam: every lookup and node creation the card performs. */
export interface AvatarDom {
  byId(id: string): AvatarEl | null;
  make(tag: string): AvatarEl;
  head(): AvatarEl | null;
  body(): AvatarEl | null;
  /** Narrow a loose handle (slot node, shell card) to an element; a non-element reads as null. */
  of(value: unknown): AvatarEl | null;
  /** `el.addEventListener(type, listener)`. */
  onEl(el: AvatarEl, type: string, listener: () => void): void;
  /** `window.addEventListener(type, listener)`. */
  onWin(type: string, listener: () => void): void;
  /** `window.open(url, "_blank")`. */
  open(url: string): void;
  /** Run once the document is parsed (immediately when it already is). */
  whenReady(run: () => void): void;
}

/** One dependency object for the avatar product. */
export interface AvatarDeps {
  /** The raw blob store; parsing stays on the engine side of the port. */
  readonly storage: AvatarStorage;
  /** False when the chat-image edit module is not loaded. */
  hasEdit(): boolean;
  /** One edited image through `chatImageSvc.editImage`. */
  edit(arg: { characterId: string; instruction: string }): Promise<unknown>;
  /** The active scene card through `characterSvc.getActiveCard`. */
  activeCard(): unknown;
  /** True when `chatImageSvc.setBaseImage` is loaded (the "设为基准图" button's gate). */
  hasBaseImage(): boolean;
  /** `chatImageSvc.setBaseImage({ characterId, imageUrl })`. */
  setBaseImage(characterId: string, imageUrl: string): void;
  /** `avatar:changed` on the window bus. */
  dispatchChanged(id: string, url: string | null): void;
  /** Render a copy descriptor from the engine through the page's i18n engine. */
  tCopy(copy: unknown): string;
  /** `slotRegistry.declareCard` at mount time; read lazily so a page without it behaves as before. */
  slotRegistry(): SlotRegistryRuntime | null;
  /** `cardShell.createCardShell`. */
  cardShell(): CardShellApi | null;
  readonly dom: AvatarDom;
}

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** The document, or null in a realm without one. */
function docOf(): Document | null {
  return typeof document === "undefined" ? null : document;
}

/** A plain record view of a JS facade; the declared facade types omit the optional members. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `chatImageSvc.editImage` as a callable, or null when the module is not loaded. */
function editImageOf(): ((arg: unknown) => Promise<unknown>) | null {
  const page = pageOf();
  if (!page || !isRecord(page.hostApi.service("chatImageSvc"))) return null;
  const fn = page.hostApi.service("chatImageSvc")["editImage"];
  if (typeof fn !== "function") return null;
  return function (arg: unknown): Promise<unknown> {
    return fn(arg);
  };
}

/** `chatImageSvc.setBaseImage` as a callable, or null. */
function setBaseImageOf(): ((arg: unknown) => void) | null {
  const page = pageOf();
  if (!page || !isRecord(page.hostApi.service("chatImageSvc"))) return null;
  const fn = page.hostApi.service("chatImageSvc")["setBaseImage"];
  if (typeof fn !== "function") return null;
  return function (arg: unknown): void {
    fn(arg);
  };
}

/**
 * Resolve the page ports for one avatar product.
 *
 * Every facade read is guarded the way the old wiring guarded it: a missing or half-loaded sibling
 * service reads as "not there", never as a thrown error inside a button handler.
 */
export function resolveAvatarDeps(): AvatarDeps {
  const dom: AvatarDom = {
    byId: function (id: string): AvatarEl | null {
      const doc = docOf();
      return doc ? doc.getElementById(id) : null;
    },
    make: function (tag: string): AvatarEl {
      const doc = docOf();
      return doc!.createElement(tag);
    },
    head: function (): AvatarEl | null {
      const doc = docOf();
      return doc ? doc.head : null;
    },
    body: function (): AvatarEl | null {
      const doc = docOf();
      return doc ? doc.body : null;
    },
    of: function (value: unknown): AvatarEl | null {
      return typeof HTMLElement !== "undefined" && value instanceof HTMLElement ? value : null;
    },
    onEl: function (el: AvatarEl, type: string, listener: () => void): void {
      el.addEventListener(type, listener);
    },
    onWin: function (type: string, listener: () => void): void {
      const page = pageOf();
      if (page) page.addEventListener(type, listener);
    },
    open: function (url: string): void {
      const page = pageOf();
      if (page) page.open(url, "_blank");
    },
    whenReady: function (run: () => void): void {
      const doc = docOf();
      if (!doc) return;
      if (doc.readyState === "loading") doc.addEventListener("DOMContentLoaded", run);
      else run();
    },
  };

  return {
    storage: {
      getItem: function (key: string): string | null {
        try {
          const page = pageOf();
          return page ? page.localStorage.getItem(key) : null;
        } catch (e) {
          return null;
        }
      },
      setItem: function (key: string, value: string): void {
        try {
          const page = pageOf();
          if (page) page.localStorage.setItem(key, value);
        } catch (e) {
          /* storage is best effort, same as the old adapter */
        }
      },
    },
    hasEdit: function (): boolean {
      return editImageOf() !== null;
    },
    edit: function (arg: { characterId: string; instruction: string }): Promise<unknown> {
      return editImageOf()!(arg);
    },
    activeCard: function (): unknown {
      try {
        const page = pageOf();
        const character = page ? page.hostApi.service("characterSvc") : null;
        return character && character.getActiveCard ? character.getActiveCard() : null;
      } catch (e) {
        return null;
      }
    },
    hasBaseImage: function (): boolean {
      return setBaseImageOf() !== null;
    },
    setBaseImage: function (characterId: string, imageUrl: string): void {
      setBaseImageOf()!({ characterId: characterId, imageUrl: imageUrl });
    },
    dispatchChanged: function (id: string, url: string | null): void {
      try {
        const page = pageOf();
        if (page) page.dispatchEvent(new CustomEvent("avatar:changed", { detail: { id: id, url: url } }));
      } catch (e) {
        /* a realm without CustomEvent keeps the write, just no notification */
      }
    },
    tCopy: function (copy: unknown): string {
      try {
        const page = pageOf();
        const api = page ? page.__i18n : undefined;
        if (api && typeof api.tCopy === "function") return String(api.tCopy(copy));
        return isRecord(copy) && typeof copy["key"] === "string" ? copy["key"] : "";
      } catch (e) {
        return "";
      }
    },
    slotRegistry: function (): SlotRegistryRuntime | null {
      const page = pageOf();
      return (page && page.hostApi.service("slotRegistry")) || null;
    },
    cardShell: function (): CardShellApi | null {
      const page = pageOf();
      return (page && page.hostApi.service("cardShell")) || null;
    },
    dom: dom,
  };
}
