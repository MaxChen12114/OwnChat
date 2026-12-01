/**
 * The shared image pipeline's dependency surface: the four platform-shaped things a call may touch
 * (storage, fetch, the abort controller, the blob reader) plus the three sibling services the old
 * wiring looked up at the point of use.
 *
 * Why this file exists: the pipeline used to be a 335-line classic script that read
 * `window.imageChannelsSvc`, `window.authSvc`, `window.portraitSvc`, `window.fetch`,
 * `window.localStorage`, `FileReader`, `Image` and `document.createElement` wherever it needed one.
 * Nothing named the seam, so every new request shape could invent another global silently. The
 * request rules, the credential policy, the transport wrappers and the base-image table are now
 * typed modules under this directory; each receives the {@link ImageCommonDeps} object and touches
 * nothing else. {@link resolveCommonDeps} — called by tooling/l0/wiring/image-common.js, which is
 * the adapter — is that seam.
 *
 * Two choices are load-bearing:
 *  - The three services are getters, not snapshots. `test/image-common.test.mjs` swaps
 *    `window.imageChannelsSvc` after boot and expects the next call to see it, which is exactly the
 *    late binding the old `window.<name>` lookups had; a captured value would freeze whatever was
 *    mounted at resolve time.
 *  - `fetch` goes through a port as well. The host provider installs a routing wrapper on
 *    `window.fetch`, and a captured reference would bypass it for every request after boot.
 * @module services/image/common/deps
 */
import type { Channels } from "../channels";

/** localStorage as the pipeline uses it; both calls are guarded here, once. */
export interface CommonStorage {
  read(key: string): string | null;
  write(key: string, value: string): void;
}

/**
 * The two canvas constructions the shrink step needs. They live behind a port because
 * `document.createElement` is not allowed in the factory modules — the gate enforces that.
 */
export interface CommonCanvas {
  image(): HTMLImageElement;
  canvas(): HTMLCanvasElement;
}

/** The signed-in token source (`services/auth/token.ts`); a missing module means "no token". */
export interface CommonAuth {
  getToken?(): string;
}

/** The portrait module's style-tag source; absent means "no art style set". */
export interface CommonPortrait {
  /** Overlap with the declared PortraitFacade so the global assigns without a cast. */
  getStyle?(): string;
  getStyleTags?(): string;
}

/** Sibling services; every property is a live read, never a captured value. */
export interface CommonServices {
  readonly imageChannels: Channels | null;
  readonly auth: CommonAuth | null;
  readonly portrait: CommonPortrait | null;
}

/** Everything one pipeline call may use. */
export interface ImageCommonDeps {
  readonly storage: CommonStorage;
  /** `window.fetch` at call time, so the host provider's router stays in the chain. */
  fetch(url: string, init?: RequestInit): Promise<Response>;
  /** A fresh abort controller (cancellation and the per-fetch timeout). */
  abort(): AbortController;
  /** FileReader → data URL; rejects with the reader error (or the old fallback message). */
  readDataUrl(blob: Blob): Promise<string>;
  readonly canvas: CommonCanvas;
  readonly services: CommonServices;
}

/**
 * Resolve the pipeline dependency object from the browser globals.
 *
 * The adapter calls this once at boot. Nothing here decides anything: the missing-service cases are
 * handled where the old script handled them (a null channel falls back to the legacy key, a missing
 * portrait module means no style suffix).
 * @returns The dependency object the pipeline factories receive.
 */
export function resolveCommonDeps(): ImageCommonDeps {
  return {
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
        } catch (e) { swallow("image.common.deps", e); }
      },
    },
    fetch(url: string, init?: RequestInit): Promise<Response> {
      return window.fetch(url, init);
    },
    abort(): AbortController {
      return new AbortController();
    },
    readDataUrl(blob: Blob): Promise<string> {
      return new Promise<string>(function (resolve, reject) {
        const fr = new FileReader();
        fr.onload = function () {
          resolve(String(fr.result || ""));
        };
        fr.onerror = function () {
          reject(fr.error || new Error("图片读取失败"));
        };
        fr.readAsDataURL(blob);
      });
    },
    canvas: {
      image(): HTMLImageElement {
        return new Image();
      },
      canvas(): HTMLCanvasElement {
        return document.createElement("canvas");
      },
    },
    services: {
      get imageChannels() {
        return window.hostApi.service("imageChannelsSvc") || null;
      },
      get auth() {
        return window.hostApi.service("authSvc") || null;
      },
      get portrait() {
        return window.hostApi.service("portraitSvc") || null;
      },
    },
  };
}
