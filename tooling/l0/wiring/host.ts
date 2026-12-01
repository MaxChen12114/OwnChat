// Browser wiring, appended by tooling/l0/emit.mjs. Engine: services/platform/host.ts (the host provider
// registry: transport/key seams through the runtime context, the db adapter through the DbPort facade).
// The browser half — shell probe, pre-router fetch capture, token read, URL router, `/config.js` boot
// gate, saved-base handshake and the two shell event subscriptions — lives in the typed factories
// under services/platform/host/ (deps / gate / router / base / product); deps.ts is the one platform
// reader.
//
// Public API: window.hostSvc = { v, ready, status, explain, refresh, setBase, route, transport, key,
// decision, base, rawFetch, dispose }. Non-`__` name: this is a port, not a frozen contract.
//
// The router must be installed HERE, before services/auth/token.js, so auth's wrapper sends the token
// to the rewritten URL and no other wrapper has to know about hosts. `rawFetch` (captured before the
// router) is the escape hatch for probes and password checks, which must not inherit a stale
// Authorization header.
(function (g) {
  "use strict";
  if (g.hostApi.service("hostSvc")) return;
  const product = initHostProvider();
  if (!product) return; // no DbPort facade: the old wiring published nothing either
  g.hostSvc = product.facade;
})(window);


declare const initHostProvider: () => { facade: Window['hostSvc'] } | null;
export type {};
