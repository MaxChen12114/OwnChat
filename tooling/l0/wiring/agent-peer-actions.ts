// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The orchestration lives in services/agent/peer-actions.ts.
// `app.js` still owns the page — rows, session, persistence, memory core — and hands all of it in as
// ports, so this file only binds the frozen name and guards a double install. Nothing to resolve
// here: unlike `peer-calls`, no port needs a window global of its own.
(function () {
  var existing = window.hostApi.get("peerActions");
  if (existing && existing.v === 1) return;

  window.hostApi.provide("peerActions", {
    v: 1,
    create: function (host) {
      return createPeerActions(host || {});
    },
  });
})();

import type * as AgentPeerActions from "../../../services/agent/peer-actions.ts";
declare const createPeerActions: typeof AgentPeerActions.createPeerActions;
export type {};
