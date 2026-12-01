/**
 * The workshop's media bridge: the channel key, the download proxy and turning a URL into a blob
 * with an object URL for the `<img>` and the download link.
 *
 * All of it delegates to image-common on purpose — authentication, the `/img/dl` proxy that also
 * handles `data:` and same-origin URLs, and the wording of the key prompt live there, so the
 * workshop keeps showing exactly the message users already know.
 * @module services/image/embed/media
 */
import type { DownloadResponse, EmbedDeps } from "./deps";

/** The download half of image-common, as the runs use it. */
export interface StudioMedia {
  getKey(): string;
  dlFetch(url: string, opts?: RequestInit): Promise<DownloadResponse>;
  /** Fetch a finished picture and wrap it as `{ blob, objUrl }`; throws with status + body excerpt. */
  fetchAsBlob(url: string): Promise<{ blob: Blob; objUrl: string }>;
}

/**
 * @param deps - the resolved dependency object.
 * @returns The bridge the runs call.
 */
export function createStudioMedia(deps: EmbedDeps): StudioMedia {
  const IC = deps.services.imageCommon;

  // The key check stays inside image-common, so the message users see is the one it already has.
  function getKey(): string {
    return IC.getKey();
  }

  // Downloads go through image-common's /img/dl proxy, which also handles data: and same-origin URLs.
  function dlFetch(url: string, opts?: RequestInit): Promise<DownloadResponse> {
    return IC.dlFetch(url, opts);
  }

  async function readJsonSafely(res: DownloadResponse): Promise<unknown> {
    const t = await res.text();
    try {
      return JSON.parse(t);
    } catch (e) {
      return { _text: t };
    }
  }

  async function fetchAsBlob(url: string): Promise<{ blob: Blob; objUrl: string }> {
    const r = await dlFetch(url);
    if (!r.ok) {
      const j = await readJsonSafely(r);
      throw new Error("下载失败 (" + r.status + "): " + JSON.stringify(j).slice(0, 200));
    }
    const blob = await r.blob();
    return { blob: blob, objUrl: URL.createObjectURL(blob) };
  }

  return { getKey: getKey, dlFetch: dlFetch, fetchAsBlob: fetchAsBlob };
}
