// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/album.ts (the capture
// policy) plus the typed store/capture/panel modules under services/image/album/; this file owns the
// frozen global name and the one install pass.
//
// Load order matters twice: this wrapper must be installed after image-cache (so a cache hit never
// reaches it) and it must sit outside it, because a replayed generation should not re-enter the
// album. The product is assigned before anything else can run, like the old script's tail.
(function () {
  if (window.hostApi.service("imageAlbumSvc")) return;

  var deps = resolveAlbumDeps();
  var album = initAlbum(deps);
  window.imageAlbumSvc = album.product;
})();

import type * as AlbumDeps from "../../../services/image/album/deps.ts";
declare const initAlbum: (deps: AlbumDeps.AlbumDeps) => { product: NonNullable<Window["imageAlbumSvc"]> };
declare const resolveAlbumDeps: typeof AlbumDeps.resolveAlbumDeps;
export type {};
