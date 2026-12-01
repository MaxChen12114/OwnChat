// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation lives in services/agent/peer-calls.ts,
// so every window access lives here — localStorage reads, the fetch exit, the AbortSignal
// constructor, and the five page globals (card library, cards on stage, kernel, tool bundle, memory
// and panel). Each global is resolved per call, never snapshotted: the kernel is an ESM module that
// loads after this file, and services hold these as ports.
(function () {
  var existing = window.hostApi.get("peerCalls");
  if (existing && existing.v === 1) return;

  function browserCaps(host) {
    var caps: Record<string, unknown> = {};
    if (host) {
      for (var k in host) {
        if (Object.prototype.hasOwnProperty.call(host, k)) caps[k] = host[k];
      }
    }
    caps.setting = function (key) {
      try {
        return window.localStorage.getItem(key);
      } catch (e) {
        return null;
      }
    };
    caps.signalCtor = function () {
      return typeof AbortSignal !== "undefined" ? AbortSignal : undefined;
    };
    caps.fetch = function (url, init) {
      return window.fetch(url, init);
    };
    caps.env = {
      sceneCards: function () {
        var multi = window.hostApi.service("multiSvc");
        return multi && multi.getSceneCards ? multi.getSceneCards() : null;
      },
      allCards: function () {
        var character = window.hostApi.service("characterSvc");
        return character && character.listAllCards ? character.listAllCards() : null;
      },
      byo: function () {
        var byo = window.hostApi.service("byoProviderSvc");
        return byo && byo.get ? byo.get() : undefined;
      },
      kernel: function () {
        return window.hostApi.service("AgentKernel");
      },
      tools: function () {
        return window.hostApi.service("OwnChatTools");
      },
      toolGroup: function (name) {
        return window[name];
      },
      memCore: function () {
        return window.hostApi.get("memCore");
      },
      charMemory: function () {
        return window.hostApi.get("charMemory");
      },
      panel: function () {
        return window.hostApi.service("panelSvc");
      },
    };
    return caps;
  }

  window.hostApi.provide("peerCalls", {
    v: 1,
    create: function (host) {
      return createPeerCalls(browserCaps(host));
    },
  });
})();


declare const createPeerCalls: (caps: unknown) => ReturnType<typeof import("../../../services/agent/peer-calls.ts")["createPeerCalls"]>;
export type {};
