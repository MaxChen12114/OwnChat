/**
 * The pipeline product: the twelve members `window.imageCommonSvc` has always exposed, assembled
 * from the credential, transport, generator and base-image factories.
 *
 * This file keeps no logic of its own except the style suffix (one guarded lookup, and a trim). The
 * member set and the `baseImage` sub-object are frozen contracts: `test/image-common.test.mjs`
 * asserts the exact key count, image-quickgen / image-embed / image-portrait / image-chat read them
 * by name.
 * @module services/image/common/facade
 */
import type { ImageCommonDeps } from "./deps";
import type { EditOutcome, ImageRequestOptions, PollOptions } from "./generate";
import type { BaseImageTable } from "./base-image";
import { ENDPOINTS } from "../common";
import { createImageCredentials } from "./credentials";
import { createImageTransport } from "./transport";
import { createImageGenerator } from "./generate";
import { createBaseImage } from "./base-image";

/** The public surface of the pipeline; the adapter publishes exactly these names. */
export interface ImageCommonProduct {
  readonly ENDPOINTS: typeof ENDPOINTS;
  getKey(): string;
  getChannel(): ReturnType<ReturnType<typeof createImageCredentials>["getChannel"]>;
  authHeaders(extra?: Record<string, string>): Record<string, string>;
  syncToken(): string;
  syncHeaders(extra?: Record<string, string>): Record<string, string>;
  dlFetch(url: string, opts?: { signal?: AbortSignal | null }): Promise<Response>;
  genImage(opts?: ImageRequestOptions): Promise<string[]>;
  /** ComfyUI returns its raw `string[]`, exactly like the old wiring; every other path returns an outcome. */
  genEdit(opts?: ImageRequestOptions): Promise<EditOutcome | string[]>;
  pollTask(taskId: string, o?: PollOptions): Promise<string>;
  /** Raw style tags only: each chain concatenates them differently, so this module does not join. */
  styleSuffix(): string;
  readonly baseImage: BaseImageTable;
}

/**
 * @param deps - the dependency object resolved by tooling/l0/wiring/image-common.js.
 * @returns The product the adapter assigns to `window.imageCommonSvc`.
 */
export function createImageCommon(deps: ImageCommonDeps): ImageCommonProduct {
  const credentials = createImageCredentials(deps);
  const transport = createImageTransport(deps, credentials);
  const generator = createImageGenerator(deps, credentials, transport);
  const base = createBaseImage(deps, transport);

  function styleSuffix(): string {
    try {
      const portrait = deps.services.portrait;
      const tags = portrait && portrait.getStyleTags && portrait.getStyleTags();
      return (tags || "").trim();
    } catch (e) {
      return "";
    }
  }

  return {
    ENDPOINTS: ENDPOINTS,
    getKey: credentials.getKey,
    getChannel: credentials.getChannel,
    authHeaders: credentials.authHeaders,
    syncToken: credentials.syncToken,
    syncHeaders: credentials.syncHeaders,
    dlFetch: transport.dlFetch,
    genImage: generator.genImage,
    genEdit: generator.genEdit,
    pollTask: generator.pollTask,
    styleSuffix: styleSuffix,
    baseImage: base,
  };
}
