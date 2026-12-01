/**
 * The frozen `attachSvc` facade: the one object the rest of the page talks to.
 *
 * Why the key set is spelled out here: chat-extras writes attachments through it, app.js and
 * chat-ux read them back on retry/restore, and the lightbox plus the orphan sweep are called from
 * the composer. Renaming a key silently breaks a caller, so the literal lives beside the code that
 * feeds it instead of in the browser adapter.
 * @module services/ui/attachments/facade
 */
import type { AttachCore, AttMetaLike, AttPending, AttPendingImage, AttTextItem, AttImageItem, AttTaken } from "../attachments";
import type { AttachRender } from "./render";
import type { AttachLightbox, LightboxItem } from "./lightbox";
import type { AttachStorage } from "./storage";
import { ATT_MAX_CHARS } from "../attachments";

/** The published object; every member is load-bearing for a caller outside this slice. */
export interface AttachFacade {
  list(): AttPending[];
  count(): number;
  countImages(): number;
  clear(): void;
  remove(id: string): void;
  addText(item: AttTextItem): void;
  addImage(item: AttImageItem): AttPendingImage;
  takePending(): AttTaken;
  restage(msg: unknown): number;
  renderInto(container: HTMLElement, att: unknown, opts?: { before?: HTMLElement; onRemoveFile?(file: unknown): void; onRemoveImage?(image: unknown): void }): HTMLElement;
  renderPendingBar(): void;
  openLightbox(src: string, name: string, list: LightboxItem[] | null, index: number): void;
  putBlob(id: string, blob: Blob | null, name?: string): Promise<boolean>;
  getBlob(id: string): Promise<Blob | null>;
  delBlob(id: string): Promise<void>;
  imageDataUrl(meta: unknown): Promise<string>;
  fileFullText(f: unknown): Promise<string>;
  fmtChars(n: unknown): string;
  fmtBytes(n: unknown): string;
  esc(value: unknown): string;
  attHasAny(att: AttMetaLike | null | undefined): boolean;
  attMeta(att: AttMetaLike | null | undefined): Record<string, unknown>;
  attMaxChars(): number;
  attFileTokens(att: AttMetaLike | null | undefined, estimate?: (text: string) => number): number;
  renderAttachmentsInto(bubble: HTMLElement, att: unknown): void;
  applyUserFold(bubble: HTMLElement): void;
  expandAttachmentMessages(msgs: unknown): Promise<unknown>;
  ATT_MAX_CHARS: number;
}

export interface AttachFacadePorts {
  core: AttachCore;
  render: AttachRender;
  lightbox: AttachLightbox;
  storage: AttachStorage;
  /** `window.escapeSvc.esc`; the facade re-exports it for the modules that render attachments. */
  esc(value: unknown): string;
}

/** Put a sent message's attachments back into the pending list (the retry path). */
function restageOf(core: AttachCore, msg: unknown): number {
  return core.restage(msg);
}

/**
 * Build the facade.
 * @param ports - the four handles plus the escaper.
 * @returns The object the adapter assigns to `window.attachSvc`.
 */
export function createAttachFacade(ports: AttachFacadePorts): AttachFacade {
  const core = ports.core;
  const render = ports.render;
  return {
    list: core.list,
    count: core.count,
    countImages: core.countImages,
    clear: core.clear,
    remove: core.remove,
    addText: core.addText,
    addImage: core.addImage,
    takePending: core.takePending,
    restage: function (msg: unknown) {
      return restageOf(core, msg);
    },
    renderInto: render.renderInto,
    renderPendingBar: render.renderPendingBar,
    openLightbox: ports.lightbox.openLightbox,
    putBlob: ports.storage.put,
    getBlob: ports.storage.get,
    delBlob: ports.storage.del,
    imageDataUrl: core.imageDataUrl,
    fileFullText: core.fileFullText,
    fmtChars: core.fmtChars,
    fmtBytes: core.fmtBytes,
    esc: ports.esc,
    attHasAny: core.attHasAny,
    attMeta: core.attMeta,
    attMaxChars: core.attMaxChars,
    attFileTokens: core.attFileTokens,
    renderAttachmentsInto: render.renderAttachmentsInto,
    applyUserFold: render.applyUserFold,
    expandAttachmentMessages: core.expandAttachmentMessages,
    ATT_MAX_CHARS: ATT_MAX_CHARS,
  };
}
