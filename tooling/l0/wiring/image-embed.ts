// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/embed.ts (the request
// rules) plus the typed shell/form/run modules under services/image/embed/; this file owns the
// frozen global name and the boot gate.
//
// Self-mounting, like the prompt editor: the engine injects its own markup and CSS, publishes
// `window.imageStudioSvc`, and closes on ESC, mask click or the close button. The workshop reuses
// the left rail's image button and enables it at runtime, so the main HTML needs no extra line.
//
// Two modes, both driven by the channel select at the top (channels are data, never a vendor):
//   text-to-image -> imageCommon.genImage (site proxy / custom OpenAI-compatible / local ComfyUI)
//   edit          -> imageCommon.genEdit (needs a channel with the site proxy, e.g. the preset)
//
// Load order: after image-common and the channel registry. A build without image-common is not an
// error to crash on: the engine reports it once and this adapter publishes nothing.
(function () {
  "use strict";
  if (window.hostApi.service("imageStudioSvc")) return;

  var deps = resolveEmbedDeps();
  if (!deps) return;

  var studio = initImageStudio(deps);
  window.imageStudioSvc = { open: studio.open, close: studio.close, switchMode: studio.switchMode, generate: studio.generate, abort: studio.abort, mount: studio.mount };
})();

import type * as EmbedDeps from "../../../services/image/embed/deps.ts";
import type * as ImageEmbed from "../../../services/image/embed.ts";
declare const initImageStudio: (deps: EmbedDeps.EmbedDeps) => ImageEmbed.ImageStudioProduct;
declare const resolveEmbedDeps: typeof EmbedDeps.resolveEmbedDeps;
export type {};
