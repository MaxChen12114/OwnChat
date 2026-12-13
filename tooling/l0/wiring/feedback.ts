// ── Browser wiring (injected by tooling/l0/emit.mjs): binds the service to the frozen window contract name ──
// The implementation moved to services/ui/feedback.ts. Ports are the document, requestAnimationFrame
// and the two native fallbacks used only when the DOM path throws. `document` is captured once —
// its identity is stable for the page's life, and the old code read the same object every call.
(function () {
  if (window.hostApi.service("feedbackSvc")) return;
  window.feedbackSvc = createFeedback({
    doc: window.document,
    raf: function (fn) { return window.requestAnimationFrame(fn); },
    tCopy: function (copy) {
      try {
        var api = window.hostApi && window.hostApi.get ? window.hostApi.get("i18n") : null;
        return api && typeof api.tCopy === "function" ? api.tCopy(copy) : (copy && copy.key ? copy.key : "");
      } catch (e) {
        return "";
      }
    },
    prompt: function (message, value) { return window.prompt(message, value); },
    confirm: function (message) { return window.confirm(message); },
  });
})();


declare const createFeedback: (ports: unknown) => ReturnType<typeof import("../../../services/ui/feedback.ts")["createFeedback"]>;
export type {};
