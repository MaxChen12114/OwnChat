// Browser adapter for services/model-router/byo-provider.ts: publish the active custom-provider
// facade under the frozen `byoProviderSvc` name.
//
// Why this is its own boot row next to providers.js instead of a member of settings.js: the chat send
// path and the runtime port resolver read it before the settings panel is ever opened (see the module
// doc). The facade is a pure read — registry first (`providersSvc.byoSnapshot`), then the legacy v2
// localStorage key — so it costs one small script in the critical layer and lets the whole settings
// product be deferred.
(function (g) {
  "use strict";
  if (g.hostApi.service("byoProviderSvc")) return;
  g.byoProviderSvc = createByoProviderFacade({
    providers: function () { return g.hostApi.service("providersSvc"); },
    read: function (key) {
      try {
        return g.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    },
    swallow: function (tag, e) {
      try {
        if (typeof swallow === "function") swallow(tag, e);
      } catch (ignored) {
        /* the sink itself must never break a send */
      }
    },
  });
})(typeof window !== "undefined" ? window : globalThis);

import type * as ByoProvider from "../../../services/model-router/byo-provider.ts";
declare const createByoProviderFacade: typeof ByoProvider.createByoProviderFacade;
declare const swallow: (tag: string, e: unknown) => void;
export type {};
