// Browser wiring (injected by tooling/l0/emit.mjs): storage only.
// The queue engine is pure logic; this file gives it one localStorage key. Every operation is
// read → pure → write, so two tabs cannot hold divergent queues for more than one call.
(function () {
  var KEY = "cfw_conv_queue_v1";
  var existing = window.hostApi.get("convQueue");
  if (existing && typeof existing === "object" && ("v" in existing) && existing.v === 1) return;

  var seq = 0;
  function nextId() {
    seq += 1;
    return Date.now().toString(36) + "-" + seq.toString(36);
  }

  window.hostApi.provide("convQueue", {
    v: 1,
    KEY: KEY,
    create: function () {
      return createConvQueue({
        read: function () {
          try {
            var raw = window.localStorage.getItem(KEY);
            return raw ? JSON.parse(raw) : {};
          } catch (e) {
            return {};
          }
        },
        write: function (map) {
          try {
            window.localStorage.setItem(KEY, JSON.stringify(map));
          } catch (e) {
            /* quota: the in-memory result of this call still stands */
          }
        },
        now: function () { return Date.now(); },
        nextId: nextId,
      });
    },
  });
})();

declare const createConvQueue: typeof import("../../../services/agent/conv-queue.ts")["createConvQueue"];
export type {};
