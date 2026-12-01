// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the providerMerge contract.
// Written against `globalThis`, verbatim as the old file was: the provider-merge and sync vm tests
// run with the global context directly, where `window` need not exist. In a browser
// `globalThis === window`, so behaviour is identical.
(function (g) {
  if (g.hostApi.has("providerMerge")) return;
  g.hostApi.provide("providerMerge", {
    version: 1,
    mergeProviders: mergeProviders,
    mergeImageChannels: mergeImageChannels,
    // Exposed for the unit tests
    _score: _score,
    _pickNewer: _pickNewer,
  });
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as ModelRouterProviderMerge from "../../../services/model-router/provider-merge.ts";
declare const _pickNewer: typeof ModelRouterProviderMerge._pickNewer;
declare const _score: typeof ModelRouterProviderMerge._score;
declare const mergeImageChannels: typeof ModelRouterProviderMerge.mergeImageChannels;
declare const mergeProviders: typeof ModelRouterProviderMerge.mergeProviders;
export type {};
