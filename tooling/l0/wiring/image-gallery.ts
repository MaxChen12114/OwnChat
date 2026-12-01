// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/gallery.ts (the metadata
// rules) plus the typed store/view/product modules under services/image/gallery/; this file owns
// the frozen `gallery` contract and the boot pass.
//
// The cloud gallery routes this module used to call are gone, so "favourite" is local-only. The
// hooking is deliberately not a MutationObserver: the workshop modal is created on demand, and
// watching the whole document during a streaming chat cost a getElementById per DOM mutation.
(function () {
  if (window.hostApi.has("gallery")) return;

  var deps = resolveGalleryDeps();
  var gallery = initGallery(deps);
  window.hostApi.provide("gallery", gallery.product);

  deps.dom.whenReady(function () {
    gallery.watch();
    gallery.product.pull();
  });
})();

import type * as GalleryDeps from "../../../services/image/gallery/deps.ts";
import type * as GalleryFacade from "../../../services/image/gallery/facade.ts";
declare const initGallery: (deps: GalleryDeps.GalleryDeps) => GalleryFacade.GalleryRuntime;
declare const resolveGalleryDeps: typeof GalleryDeps.resolveGalleryDeps;
export type {};
