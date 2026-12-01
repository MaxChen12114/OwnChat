// Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the existing window contract.
// Line for line the old pipeline.js: the bridge functions are captured once at the top of the IIFE
// and handed to the service, not re-read on every trace — so `stripFns` still holds the original
// function references and reference equality survives.
// Every bridge is spelled out with the `window.` prefix: an alias drops the contract count to zero.
(function () {
  if (window.hostApi.service("pipelineSvc")) return;

  var ports = {
    textFormat: {
      stripThinkBlocks: window.hostApi.service("textFormatSvc").stripThinkBlocks,
      splitJailbreakPrefix: window.hostApi.service("textFormatSvc").splitJailbreakPrefix,
      stripResidualMarkup: window.hostApi.service("textFormatSvc").stripResidualMarkup,
      stripVoiceTags: window.hostApi.service("textFormatSvc").stripVoiceTags,
      stripChoiceSignals: window.hostApi.service("textFormatSvc").stripChoiceSignals,
      stripWechatActions: window.hostApi.service("textFormatSvc").stripWechatActions,
      autoSplitWechat: window.hostApi.service("textFormatSvc").autoSplitWechat,
      diffPrefixSuffix: window.hostApi.service("textFormatSvc").diffPrefixSuffix,
    },
    reasoning: {
      extractThinkText: window.hostApi.get("reasoning").extractThinkText,
    },
  };

  var pipeline = createPipeline(ports);
  window.pipelineSvc = {
    stripFns: pipeline.stripFns,
    trace: pipeline.trace,
  };
})();

import type * as ChatPipeline from "../../../services/chat/pipeline.ts";
declare const createPipeline: typeof ChatPipeline.createPipeline;
export type {};
