// Browser wiring (injected by tooling/l0/emit.mjs): storage only.
// The claim engine is pure logic; this file gives it one localStorage key and republishes nothing
// else. Every read goes to the store, so two tabs cannot disagree about who holds a scope for more
// than one call.
(function () {
  var KEY = "cfw_conv_claims_v1";
  var existing = window.hostApi.get("convClaims");
  if (existing && typeof existing === "object" && ("v" in existing) && existing.v === 1) return;

  function readRaw() {
    try {
      var raw = window.localStorage.getItem(KEY);
      return raw ? JSON.parse(raw) : {};
    } catch (e) {
      return {};
    }
  }

  function writeRaw(map) {
    try {
      window.localStorage.setItem(KEY, JSON.stringify(map));
    } catch (e) {
      /* quota: the caller still gets the in-memory result of this call */
    }
  }

  window.hostApi.provide("convClaims", {
    v: 1,
    KEY: KEY,
    create: function () {
      return createConvClaims({
        read: readRaw,
        write: writeRaw,
        now: function () { return Date.now(); },
      });
    },
  });
})();

declare const createConvClaims: typeof import("../../../services/agent/conv-claims.ts")["createConvClaims"];
export type {};
