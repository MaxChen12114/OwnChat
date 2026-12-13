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
    // Caller-provided env wins per key; the browser globals fill the rest. Hard-overwriting used to
    // make the whole env un-injectable, so a test (or a future host) could not supply its own.
    var callerEnv = caps.env && typeof caps.env === "object" ? caps.env : {};
    var merged = {};
    for (var ck in callerEnv) {
      if (Object.prototype.hasOwnProperty.call(callerEnv, ck)) merged[ck] = callerEnv[ck];
    }
    caps.env = merged;
    var browserEnv = {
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
      // Role-play capability groups: the declaration is shared with the settings card, and the
      // widening flag is the same localStorage the checkbox writes. Resolved per call like every
      // other global here, so a settings change lands on the next character-agent run.
      rpCapGroups: function () {
        var at = window.hostApi.service("settingsAgentTools");
        return at && Array.isArray(at.RP_CAP_GROUPS) ? at.RP_CAP_GROUPS : [];
      },
      // Role-play model binding: the character->model side map. Read per call so a settings change
      // lands on her next line without a reload.
      charModel: function (cid) {
        var at = window.hostApi.service("settingsAgentTools");
        try {
          return at && typeof at.readCharModel === "function" ? at.readCharModel(cid) : "";
        } catch (e) {
          return "";
        }
      },
      rpCapWidened: function (key) {
        // Ask the settings instance rather than rebuilding the key here: one authority for the
        // literal names (the cfw_* registry scans those literals, so a second copy would drift).
        var at = window.hostApi.service("settingsAgentTools");
        try {
          return !!(at && typeof at.readRpCap === "function" && at.readRpCap(key));
        } catch (e) {
          return false;
        }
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
    for (var bk in browserEnv) {
      if (Object.prototype.hasOwnProperty.call(browserEnv, bk) && !Object.prototype.hasOwnProperty.call(merged, bk)) {
        merged[bk] = browserEnv[bk];
      }
    }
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
