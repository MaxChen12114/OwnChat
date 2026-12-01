/**
 * The album's capture wrapper: every successful image response is archived without any caller
 * remembering to do it.
 *
 * Two response shapes are captured, and only those: a synchronous generation (its `data[]` entries)
 * and a task poll that finally carries a file URL. The async submit endpoint is skipped on purpose —
 * it answers with a job handle, not an image.
 *
 * The decision of *what* a request is lives in `services/image/album.ts` (`captureKind`, the response
 * unwrappers, the prompt cap); this module only installs the wrapper and forwards the captures.
 * @module services/image/album/capture
 */
import type { AlbumDeps, AlbumFetchInput, AlbumNextFetch } from "./deps";
import type { AlbumAdd } from "../album";
import { captureKind, generationItems, promptOf, taskItem } from "../album";

/** The URL of a fetch argument: a string as-is, a Request by its `.url` (a URL object has none). */
function urlOf(input: AlbumFetchInput): string {
  try {
    if (typeof input === "string") return input;
    if (input && typeof input === "object" && "url" in input) return String(input.url || "");
    return "";
  } catch (e) {
    return "";
  }
}

/** The method a fetch call carries; `init` wins, then a Request's own method, then GET. */
function methodOf(input: AlbumFetchInput, init?: RequestInit): string {
  if (init && init.method) return init.method;
  if (input && typeof input === "object" && "method" in input) return String(input.method);
  return "GET";
}

/**
 * Install the capture wrapper on `window.fetch`.
 * @param deps - the resolved dependency object (the captured original fetch).
 * @param add - the store's add, called fire-and-forget exactly like the old code.
 */
export function installAlbumCapture(deps: AlbumDeps, add: (opts?: AlbumAdd) => Promise<void>): void {
  deps.fetchPort.install(function (input: AlbumFetchInput, init: RequestInit | undefined, next: AlbumNextFetch): Promise<Response> {
    const p = next(input, init);
    try {
      const url = urlOf(input);
      const method = methodOf(input, init);
      const kind = captureKind(url, method);
      if (kind === "generation") {
        const prompt = promptOf(init && init.body);
        p.then(function (res) {
          if (!res || !res.ok) return;
          res.clone().json().then(function (j) {
            generationItems(j, prompt).forEach(function (it) {
              add(it);
            });
          }).catch(function () {});
        }).catch(function () {});
      } else if (kind === "task") {
        p.then(function (res) {
          if (!res || !res.ok) return;
          res.clone().json().then(function (j) {
            const it = taskItem(j);
            if (it) add(it);
          }).catch(function () {});
        }).catch(function () {});
      }
    } catch (e) { swallow("image.album.capture", e); }
    return p;
  });
}
