// tooling/l0/wiring/dsh-client-mount.ts — publish the client mount module as a page global.
//
// Like every wiring in this directory: the body is a thin publisher, the real logic lives in
// services/. dsh-client-boot.ts reads `window.dshClientMount` instead of importing a path, which is
// the convention that keeps wiring-to-wiring load order out of the module graph.
(function (g) {
  "use strict";
  if (g.dshClientMount) return;
  Reflect.set(g, "dshClientMount", {
    v: 1,
    mountDshClientPlugin: mountDshClientPlugin,
    mountRegistered: mountRegistered,
  });
})(window);

import type * as Mount from "../../../services/plugin/dsh-client-mount.ts";
declare const mountDshClientPlugin: typeof Mount.mountDshClientPlugin;
declare const mountRegistered: typeof Mount.mountRegistered;
export type {};
