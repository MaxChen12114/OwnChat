// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name.
// The implementation lives in services/chat/retry.ts; this file only binds the name and guards
// against a second install.
(function () {
  var existing = window.hostApi.get("retry");
  if (existing && existing.v === 1) return;
  window.hostApi.provide("retry", {
    v: 1,
    cfg: cfg,
    tag: tag,
    classify: classify,
    isRetryable: isRetryable,
    budget: budget,
    delay: delay,
    whyText: whyText,
    finalError: finalError,
  });
})();

import type * as ChatRetry from "../../../services/chat/retry.ts";
declare const budget: typeof ChatRetry.budget;
declare const cfg: typeof ChatRetry.cfg;
declare const classify: typeof ChatRetry.classify;
declare const delay: typeof ChatRetry.delay;
declare const finalError: typeof ChatRetry.finalError;
declare const isRetryable: typeof ChatRetry.isRetryable;
declare const tag: typeof ChatRetry.tag;
declare const whyText: typeof ChatRetry.whyText;
export type {};
