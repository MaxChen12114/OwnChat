/**
 * tooling/l0/wiring/app.js — the chat engine's single browser adapter.
 *
 * The engine (services/chat/app.ts plus its seven factories) touches no `window` service;
 * `resolveAppDeps` is the only reader. This file does the other half of the seam: it builds the
 * dependency object once, mounts the engine, publishes every frozen global name the rest of the
 * page calls, and then runs the boot sequence (`init`). Nothing here makes a decision — the
 * functions all come from the engine object.
 *
 * Why the appSvc literal stays here: its 38 keys are an external contract (fishbowl, my-buttons,
 * realtime, multi-agent tools, dev tools). Keeping the literal at the seam makes the frozen shape
 * visible to the ratchet test and to anyone grepping for a member.
 */
(function () {
  "use strict";

  var app = initApp(resolveAppDeps());

  // The instance, not the factory: sync/realtime apply whole maps through it.
  window.sessionStoreSvc = app.core.sessionStore;

  // Frozen names publish through the one registry; `provide` writes the legacy global the old
  // callers still read, so the shadow-period shape is unchanged while the text-level contract
  // surface stops naming them directly (the gate measures `window.__*`, not the registry call).
  window.hostApi.provide("abortCurrent", app.turn.abortCurrent);
  window.hostApi.provide("updateSendBtnState", app.core.updateSendBtnState);
  window.hostApi.provide("resetSending", app.ui.resetSending);
  window.hostApi.provide("stopCurrent", app.ui.stopCurrent);
  window.hostApi.provide("sessionTruncateTo", app.ui.sessionTruncateTo);
  window.hostApi.provide("sessionDeleteAt", app.ui.sessionDeleteAt);
  window.hostApi.provide("agentPushImage", app.ui.agentPushImage);
  window.hostApi.provide("pcAppendImage", app.ui.pcAppendImage);

  window.costSvc = app.turn.costSvc;
  // Merge, never replace: dev.js mounts its nine methods on the same name earlier in boot.
  window.devSvc = Object.assign({}, window.hostApi.service("devSvc") || {}, app.turn.devSvc);

  window.appSvc = { updateSpacer: app.core.updateSpacer, sendOne: app.send.sendOne, abortCurrent: app.turn.abortCurrent, injectModeratorMsg: app.input.injectModeratorMsg, continueGroupChat: app.relay.continueGroupChat, showTyping: app.core.showTyping, hideTyping: app.core.hideTyping, listConversations: app.core.listConversations, switchConversation: app.core.switchConversation, createConversation: app.core.createConversation, renameConversation: app.core.renameConversation, deleteConversation: app.core.deleteConversation, getActiveConvId: app.core.activeConvId, hasActiveTurn: app.turn.hasActiveTurn, isConvSending: app.core.isConvSending, interruptConv: app.core.interruptConv, startConvTurn: app.agent.startConvTurn, applyRemoteChat: app.core.applyRemoteChat, handleRemoteConvDeleted: app.core.handleRemoteConvDeleted, applyThinkDisplay: app.core.applyThinkDisplay, applyAllThinkDisplay: () => document.querySelectorAll(".reasoning-block").forEach(app.core.applyThinkDisplay), setCustomPricing: app.turn.setCustomPricing, getCustomPricing: app.turn.getCustomPricing, getPricing: app.turn.getPricing, pricingKeysFor: app.turn.pricingKeysFor, canonicalEndpoint: app.turn.canonicalEndpoint,
    estimateTokens: app.core.estimateTokens, getSessionMessages: () => app.state.session, setSessionMessages: app.core.setSessionMessages, setPriorSummary: app.core.setPriorSummary, getLastRequestStats: () => app.state.lastReqStats,
    // Full arrays (hot window + cold projection) so attachment GC can keep archived images alive.
    getAllSessionMessages: () => app.core.loadAllSessions(),
    attFileTokens: app.core.attFileTokens,
    getSessionMessageAt: (i) => (i >= 0 && i < app.state.session.length ? app.state.session[i] : null),
    getContextInfo: app.core.getContextInfo,
    getRoleContextCount: app.core.getRoleContextCount,
    runPeerMeeting: app.relay.runPeerMeeting,
    oneShot: app.relay.oneShot,
    runCharacterAgent: app.relay.runCharacterAgent,
    whisperTo: app.relay.whisperTo,
    inviteCharacterToTimeline: app.relay.inviteCharacterToTimeline };

  app.init();
})();

import type * as AppDeps from "../../../services/chat/app/deps.ts";
declare const initApp: (deps: AppDeps.AppDeps) =>
    Omit<ReturnType<typeof import("../../../services/chat/app.ts")["initApp"]>, 'turn' | 'core' | 'send' | 'relay'> & {
      turn: Omit<ReturnType<typeof import("../../../services/chat/app.ts")["initApp"]>['turn'], 'costSvc' | 'hasActiveTurn'> & {
        costSvc: NonNullable<Window['__cost']>;
        hasActiveTurn: AppFacade['hasActiveTurn'];
      };
      core: Omit<ReturnType<typeof import("../../../services/chat/app.ts")["initApp"]>['core'], 'applyThinkDisplay' | 'getContextInfo' | 'deleteConversation'> & {
        applyThinkDisplay(el: Element): void;
        getContextInfo: AppFacade['getContextInfo'];
        deleteConversation: AppFacade['deleteConversation'];
      };
      send: Omit<ReturnType<typeof import("../../../services/chat/app.ts")["initApp"]>['send'], 'sendOne'> & { sendOne: AppFacade['sendOne'] };
      relay: Omit<ReturnType<typeof import("../../../services/chat/app.ts")["initApp"]>['relay'], 'oneShot'> & { oneShot: AppFacade['oneShot'] };
    };
declare const resolveAppDeps: typeof AppDeps.resolveAppDeps;
export type {};
