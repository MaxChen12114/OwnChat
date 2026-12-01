/**
 * The four image exits of a `pc_shot`: the vision data URL, the attachment store, the live
 * conversation append, the throwaway bubble and the model hand-off.
 *
 * All five are "false means the host has no such hook" — the engine turns that into the tool's result
 * text, so the wiring must never throw out of one. The bubble owns its object-URL lifetime (revoked
 * after five minutes, or immediately when nobody took it) because the URL would otherwise pin the
 * screenshot's bytes for the rest of the session.
 * @module services/local/pc-tools/image
 */
import type { PcImageMeta } from "../pc-tools";
import type { PcToolsDeps } from "./deps";

/** The throwaway-bubble lifetime: long enough to look at a screenshot, short enough to free the blob. */
const BUBBLE_TTL_MS = 5 * 60 * 1000;

export interface PcImagePort {
  visionOn(ctx: unknown): boolean;
  readDataUrl(blob: unknown): Promise<string>;
  putBlob(id: string, blob: unknown): Promise<boolean>;
  appendImage(meta: PcImageMeta, ctx: unknown): boolean;
  showBubble(blob: unknown, meta: PcImageMeta, ctx: unknown): boolean;
  pushImage(dataUrl: string, size: { w: unknown; h: unknown }, ctx: unknown): boolean;
}

/** A record value; used to read the tool context without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** A `hostApi.get` answer narrowed to a callable, exactly like the old `typeof === "function"` probe. */
function isCallable(value: unknown): value is Function {
  return typeof value === "function";
}

/**
 * Build the image ports.
 * @param deps Platform ports (FileReader, URLs, the attachment store, the four hostApi hooks).
 * @returns The six image members the tool ports carry.
 */
export function createPcImage(deps: PcToolsDeps): PcImagePort {
  function visionOn(ctx: unknown): boolean {
    if (isRecord(ctx) && typeof ctx["__visionOn"] === "boolean") return ctx["__visionOn"];
    return !!deps.hostVisionOn();
  }

  function readDataUrl(blob: unknown): Promise<string> {
    return deps.readAsDataUrl(blob);
  }

  async function putBlob(id: string, blob: unknown): Promise<boolean> {
    try {
      const attach = deps.attach();
      if (!attach || typeof attach.putBlob !== "function") return false;
      return !!(await attach.putBlob(id, blob));
    } catch (error) {
      return false;
    }
  }

  function appendImage(meta: PcImageMeta, ctx: unknown): boolean {
    try {
      const append: unknown = deps.hostAppendImage();
      if (!isCallable(append)) return false;
      return !!Reflect.apply(append, undefined, [meta, ctx]);
    } catch (error) {
      return false;
    }
  }

  function showBubble(blob: unknown, meta: PcImageMeta, ctx: unknown): boolean {
    let url = "";
    let shown = false;
    try {
      url = deps.createObjectURL(blob);
    } catch (error) {
      return false;
    }
    try {
      const bubble: unknown = deps.hostBubble();
      if (isCallable(bubble)) {
        Reflect.apply(bubble, undefined, [url, { source: meta.source, kind: "screenshot" }, ctx]);
        shown = true;
        deps.setTimeout(function () {
          try {
            deps.revokeObjectURL(url);
          } catch (error) {
            /* already revoked */
          }
        }, BUBBLE_TTL_MS);
      }
    } catch (error) {
      shown = false;
    }
    if (!shown) {
      try {
        deps.revokeObjectURL(url);
      } catch (error) {
        /* never created */
      }
    }
    return shown;
  }

  function pushImage(dataUrl: string, size: { w: unknown; h: unknown }, ctx: unknown): boolean {
    try {
      const push: unknown = deps.hostPushImage();
      if (!isCallable(push)) return false;
      return !!Reflect.apply(push, undefined, [dataUrl, { w: size.w, h: size.h }, ctx]);
    } catch (error) {
      return false;
    }
  }

  return { visionOn, readDataUrl, putBlob, appendImage, showBubble, pushImage };
}
