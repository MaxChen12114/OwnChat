/**
 * Explicit dependency contract for the expression-pack slice (`services/image/expressions.ts` plus
 * the settings card under this directory).
 *
 * Why this file exists: `tooling/l0/wiring/image-expressions.js` used to be the whole feature — the
 * `chatImageSvc`/`characterSvc` reads, the status line, the thumbnail strip, the stylesheet and the
 * card markup, all in one 104-line classic script. The bodies now live behind
 * {@link ExpressionsDeps}, and {@link resolveExpressionsDeps} — called by
 * `tooling/l0/wiring/image-expressions.js`, which is the adapter — is the slice's only page boundary.
 *
 * @module services/image/expressions/deps
 */
import type { SlotRegistryRuntime } from "../../../core/slot-registry";
import type { CardShellApi } from "../../ui/settings-card";

/** One document handle as the card uses it: `HTMLElement` plus the members it sets. */
export interface ExpressionsEl extends HTMLElement {
  /** `<img>` source and alt text. */
  src?: string;
  alt?: string;
}

/** The document half of the seam: every lookup and node creation the card performs. */
export interface ExpressionsDom {
  byId(id: string): ExpressionsEl | null;
  make(tag: string): ExpressionsEl;
  head(): ExpressionsEl | null;
  /** Narrow a loose handle (slot node, shell card) to an element; a non-element reads as null. */
  of(value: unknown): ExpressionsEl | null;
  /** `el.addEventListener(type, listener)`. */
  onEl(el: ExpressionsEl | Element, type: string, listener: () => void): void;
  /** `window.addEventListener(type, listener)`. */
  onWin(type: string, listener: () => void): void;
  /** `window.open(url, "_blank")`. */
  open(url: string): void;
  /** Run once the document is parsed (immediately when it already is). */
  whenReady(run: () => void): void;
}

/** One dependency object for the expression-pack product. */
export interface ExpressionsDeps {
  /** False when the chat-image edit module is not loaded. */
  hasEdit(): boolean;
  /** One edited image through `chatImageSvc.editImage`. */
  edit(arg: { characterId: string; instruction: string }): Promise<unknown>;
  /** The active scene card through `characterSvc.getActiveCard`, or null. */
  activeCard(): unknown;
  /** The active character's display name, falling back to 当前角色 — the old wiring read it twice. */
  activeCharName(): string;
  /** Render a copy descriptor from the engine through the page's i18n engine. */
  tCopy(copy: unknown): string;
  /** `slotRegistry.declareCard` at mount time; read lazily so a page without it behaves as before. */
  slotRegistry(): SlotRegistryRuntime | null;
  /** `cardShell.createCardShell`. */
  cardShell(): CardShellApi | null;
  readonly dom: ExpressionsDom;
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

/**
 * Resolve the page ports for one expression-pack product.
 *
 * Every facade read is guarded the way the old wiring guarded it: a missing or half-loaded sibling
 * service reads as "not there", never as a thrown error inside a button handler.
 */
export function resolveExpressionsDeps(): ExpressionsDeps {
  const dom: ExpressionsDom = {
    byId: function (id: string): ExpressionsEl | null {
      const doc = docOf();
      return doc ? doc.getElementById(id) : null;
    },
    make: function (tag: string): ExpressionsEl {
      const doc = docOf();
      return doc!.createElement(tag);
    },
    head: function (): ExpressionsEl | null {
      const doc = docOf();
      return doc ? doc.head : null;
    },
    of: function (value: unknown): ExpressionsEl | null {
      return typeof HTMLElement !== "undefined" && value instanceof HTMLElement ? value : null;
    },
    onEl: function (el: ExpressionsEl | Element, type: string, listener: () => void): void {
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
    activeCharName: function (): string {
      try {
        const page = pageOf();
        const character = page ? page.hostApi.service("characterSvc") : null;
        const c: unknown = character && character.getActiveCard ? character.getActiveCard() : null;
        const name = isRecord(c) ? c["name"] : null;
        return name ? String(name) : "当前角色";
      } catch (e) {
        return "当前角色";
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
