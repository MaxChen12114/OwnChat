/**
 * The per-character base-image table: the picture every later selfie and edit is anchored to.
 *
 * The table itself (parse / set / drop, the `default` slot) is pure and lives in
 * `services/image/common.ts`. What lives here is why it is not just a map write:
 *
 *  - Generated links expire, and an expired base image breaks both selfies and edits, so a remote
 *    URL is localised to inline bytes before it is stored. A failed fetch keeps the URL, which is
 *    still better than nothing.
 *  - An inline photo can exceed the localStorage quota, and the write used to fail silently while
 *    the UI still said "saved". Anything over the budget is shrunk to a bounded edge first; any
 *    failure along the way keeps the original, so a bad canvas never loses the picture.
 * @module services/image/common/base-image
 */
import type { ImageCommonDeps } from "./deps";
import type { ImageTransport } from "./transport";
import {
  SHRINK_EDGE,
  SHRINK_QUALITY,
  baseEntry,
  baseId,
  dropBaseEntry,
  isInline,
  needsShrink,
  parseBaseMap,
  preferSmaller,
  setBaseEntry,
} from "../common";

/** Storage key of the base-image table; the old pipeline exported it under `LS_KEY`. */
export const LS_BASE = "cfw_chat_base_v1";

/** The base-image surface the facade publishes (four members, exactly like the old object). */
export interface BaseImageTable {
  get(characterId: unknown): string | null;
  set(characterId: unknown, imageUrl: string): Promise<string | null>;
  clear(characterId: unknown): string;
  readonly LS_KEY: string;
}

/**
 * Shrink an oversized data URL to a bounded edge before it ever gets near storage.
 *
 * Every failure path resolves with the original string: a canvas that refuses to load is not a
 * reason to lose the user's picture. The compressed candidate is kept only when it actually got
 * smaller.
 * @param deps - the resolved dependency object (Image + canvas).
 * @param dataUrl - the inline source.
 * @param maxEdge - longest-edge budget.
 * @param quality - JPEG quality, 0.85 when unset.
 * @returns The smaller of the re-encode and the original.
 */
function shrinkDataUrl(deps: ImageCommonDeps, dataUrl: string, maxEdge: number, quality: number): Promise<string> {
  return new Promise<string>(function (resolve) {
    try {
      const img = deps.canvas.image();
      img.onload = function () {
        try {
          const w = img.naturalWidth || img.width;
          const h = img.naturalHeight || img.height;
          const scale = Math.min(1, maxEdge / Math.max(w, h));
          const cv = deps.canvas.canvas();
          cv.width = Math.max(1, Math.round(w * scale));
          cv.height = Math.max(1, Math.round(h * scale));
          const ctx = cv.getContext("2d");
          if (!ctx) throw new Error("2d context unavailable");
          ctx.drawImage(img, 0, 0, cv.width, cv.height);
          resolve(preferSmaller(cv.toDataURL("image/jpeg", quality || 0.85), dataUrl));
        } catch (e) {
          resolve(dataUrl);
        }
      };
      img.onerror = function () {
        resolve(dataUrl);
      };
      img.src = dataUrl;
    } catch (e) {
      resolve(dataUrl);
    }
  });
}

/**
 * @param deps - the resolved dependency object (storage + blob reader + canvas).
 * @param transport - the download wrapper used to localise remote links.
 * @returns The table the facade publishes under `baseImage`.
 */
export function createBaseImage(deps: ImageCommonDeps, transport: ImageTransport): BaseImageTable {
  function readBaseMap(): Record<string, unknown> {
    return parseBaseMap(deps.storage.read(LS_BASE));
  }

  function writeBaseMap(map: Record<string, unknown>): void {
    deps.storage.write(LS_BASE, JSON.stringify(map));
  }

  function get(characterId: unknown): string | null {
    const v = baseEntry(readBaseMap(), characterId);
    return v || null;
  }

  async function set(characterId: unknown, imageUrl: string): Promise<string | null> {
    if (!imageUrl) return null;
    let src = imageUrl;
    if (needsShrink(src)) src = await shrinkDataUrl(deps, src, SHRINK_EDGE, SHRINK_QUALITY);
    if (!isInline(src)) {
      try {
        const b = await (await transport.dlFetch(src, {})).blob();
        const d = await deps.readDataUrl(b);
        if (isInline(d)) src = needsShrink(d) ? await shrinkDataUrl(deps, d, SHRINK_EDGE, SHRINK_QUALITY) : d;
      } catch (e) { swallow("image.common.base-image", e); }
    }
    writeBaseMap(setBaseEntry(readBaseMap(), characterId, src));
    return src;
  }

  function clear(characterId: unknown): string {
    const id = baseId(characterId);
    const m = readBaseMap();
    if (m[id] != null) writeBaseMap(dropBaseEntry(m, characterId));
    return id;
  }

  return { get: get, set: set, clear: clear, LS_KEY: LS_BASE };
}
