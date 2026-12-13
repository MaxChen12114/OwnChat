// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation lives in services/agent/cross-conv-tools.ts; every window access lives here.
// Each port is resolved per call, never snapshotted: the app facade is assembled after this file, so
// a snapshot taken at boot would keep the tools dead for the whole session.
//
// Naming note: `convStore` / `sessionStore` / `agentTurn` are contract globals reached through
// `hostApi.get`, and they are FACTORIES (`{ create(host) }`), not instances. The assembled instances
// hang off the app facade, which is what this file reads.
(function () {
  var existing = window.hostApi.get("crossConvTools");
  // `get` returns `unknown`; read the version field through an object check, no cast.
  if (existing && typeof existing === "object" && ("v" in existing) && (existing as { v?: number }).v === 2) return;

  /** The assembled app facade, or null while boot is still wiring it. */
  function app() {
    try {
      return window.hostApi.service("appSvc") || null;
    } catch (e) {
      return null;
    }
  }

  function listConversations() {
    var a = app();
    try {
      return a && typeof a.listConversations === "function" ? a.listConversations() : [];
    } catch (e) {
      return [];
    }
  }

  /** Every conversation's messages, keyed by conv id. CoreApi owns this view. */
  function loadAllSessions() {
    var a = app();
    try {
      return a && typeof a.getAllSessionMessages === "function" ? a.getAllSessionMessages() : {};
    } catch (e) {
      return {};
    }
  }

  function isSending(convId) {
    var a = app();
    try {
      return !!(a && typeof a.isConvSending === "function" && a.isConvSending(convId));
    } catch (e) {
      return false;
    }
  }

  /** This conversation's own id. The tools must know who is speaking to attribute a delivery. */
  function selfConvId() {
    var a = app();
    try {
      return a && typeof a.getActiveConvId === "function" ? String(a.getActiveConvId() || "") : "";
    } catch (e) {
      return "";
    }
  }

  /**
   * The running turn's hop count, so a delivery chain is counted rather than guessed. Nothing
   * publishes this yet: a user-started conversation is 0, and a conversation woken by a delivery
   * will publish its own value once the delivery drain lands.
   */
  function selfHops() {
    try {
      var t = window.hostApi.get("crossConvHop");
      if (!t || typeof t !== "object") return 0;
      if (!("hops" in t)) return 0;
      var n = t.hops;
      return typeof n === "number" && isFinite(n) && n > 0 ? Math.floor(n) : 0;
    } catch (e) {
      return 0;
    }
  }

  /** Resolve a published FACTORY (`{ create() }`) into its product, or null. */
  function createOf(key) {
    try {
      var held = window.hostApi.get(key);
      if (!held || typeof held !== "object") return null;
      if (!("create" in held) || typeof held.create !== "function") return null;
      return held.create();
    } catch (e) {
      return null;
    }
  }

  function deliver(req) {
    var q = createOf("convQueue");
    if (!q || typeof q.deliver !== "function") return { ok: false, error: "投递通道没装好" };
    return q.deliver(req);
  }

  function pendingCount(convId) {
    var q = createOf("convQueue");
    try {
      if (!q || typeof q.pending !== "function") return 0;
      var rows = q.pending(convId);
      return Array.isArray(rows) ? rows.length : 0;
    } catch (e) {
      return 0;
    }
  }

  function interrupt(convId) {
    var a = app();
    try {
      return a && typeof a.interruptConv === "function" ? a.interruptConv(convId) : { ok: false, interrupted: false };
    } catch (e) {
      return { ok: false, interrupted: false };
    }
  }

  function claims() {
    return createOf("convClaims");
  }

  /**
   * Whether one conversation is a director. Asked of Settings → Agent rather than read from
   * localStorage here: that module owns the key, and two readers of one key is how the card and the
   * tool end up disagreeing.
   */
  function isDirector(convId) {
    try {
      var at = window.hostApi.service("settingsAgentTools");
      return !!(at && typeof at.isDirectorConv === "function" && at.isDirectorConv(convId));
    } catch (e) {
      return false;
    }
  }

  /**
   * Take this conversation's queued mail and start a turn with it.
   *
   * The plan/commit/rollback split matters: the queue is only consumed after the turn actually
   * begins, so a failed start puts the mail back instead of losing it. `commit` happens before the
   * turn runs — otherwise the drain would see the same mail twice — and `rollback` covers the case
   * where the start silently refused.
   */
  function drainIncoming(convId) {
    var q = createOf("convQueue");
    if (!q || typeof q.nextPlan !== "function") return Promise.resolve({ ok: false, error: "队列没装好" });
    var plan = q.nextPlan({ isRunning: isSending });
    if (!plan || !plan.convId) return Promise.resolve({ ok: true, drained: 0, note: "没有待处理的消息" });
    if (plan.convId !== convId) {
      // Someone else's mail is ahead in the queue; do not consume another conversation's work.
      return Promise.resolve({ ok: true, drained: 0, note: "排在最前的是另一个会话的邮件，不是你的" });
    }
    q.commit(plan);
    var a = app();
    // The background runner. When it is absent the mail goes back rather than being swallowed:
    // a silent "ok" here would look like the work started when nothing did.
    var start = a && typeof a.startConvTurn === "function" ? a.startConvTurn : null;
    if (!start) {
      try { q.rollback(plan); } catch (e2) { /* worst case the batch is consumed but nothing ran */ }
      return Promise.resolve({
        ok: false,
        drained: 0,
        pending: pendingCount(convId),
        error: "这台设备上没有后台执行器，邮件已放回队列",
      });
    }
    var started = false;
    try {
      started = !!start.call(a, convId, plan.text);
    } catch (e) {
      started = false;
    }
    if (!started) {
      try { q.rollback(plan); } catch (e2) { /* the mail stays consumed; the turn never ran */ }
      return Promise.resolve({ ok: false, error: "没能起这一轮（会话可能在忙或设备不支持），邮件已放回队列" });
    }
    return Promise.resolve({ ok: true, drained: plan.messages.length, hops: plan.hops, note: "已开始处理转交来的活" });
  }

  window.hostApi.provide("crossConvTools", {
    v: 2,
    create: function () {
      return createCrossConvTools({
        listConversations: listConversations,
        loadAllSessions: loadAllSessions,
        isSending: isSending,
        sleep: function (ms) {
          return new Promise(function (resolve) { setTimeout(resolve, ms); });
        },
        now: function () {
          return Date.now();
        },
        selfConvId: selfConvId,
        selfAgentKey: function () { return ""; },
        selfHops: selfHops,
        deliver: deliver,
        pendingCount: pendingCount,
        interrupt: interrupt,
        claims: claims,
        isDirector: isDirector,
        drainIncoming: drainIncoming,
      });
    },
  });
})();

declare const createCrossConvTools: (ports: unknown) => ReturnType<typeof import("../../../services/agent/cross-conv-tools.ts")["createCrossConvTools"]>;
export type {};
