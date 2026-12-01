// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/conv/app-mode.ts; this file only carries
// the frozen global surface (create plus the two pure helpers the tests and callers import).
(function (global) {
  "use strict";
  if (global.hostApi.has("appMode")) return;

  global.hostApi.provide("appMode", {
    create: function (host) { return createAppMode(host || {}); },
    decidePayload: decidePayload,
    norm: normMode,
    WORK: MODE_WORK,
    RP: MODE_RP,
    LS_MODE: APP_MODE_LS_KEY,
  });
})(typeof globalThis !== "undefined" ? globalThis : this);

import type * as ConvAppMode from "../../../services/conv/app-mode.ts";
declare const APP_MODE_LS_KEY: typeof ConvAppMode.APP_MODE_LS_KEY;
declare const MODE_RP: typeof ConvAppMode.MODE_RP;
declare const MODE_WORK: typeof ConvAppMode.MODE_WORK;
declare const createAppMode: typeof ConvAppMode.createAppMode;
declare const decidePayload: typeof ConvAppMode.decidePayload;
declare const normMode: typeof ConvAppMode.normMode;
export type {};
