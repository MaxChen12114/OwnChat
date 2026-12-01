// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/ui/chat-ux.ts (turn spans, sidx
// parsing, resend give-up rules, follow distances, the gesture-suppression window) plus the typed
// factories under services/ui/chat-ux/: welcome.ts (session-only dismissal), buttons.ts (copy /
// retry / delete / stop) and scroll.ts (auto-follow). deps.ts is the one file that reads the
// document, the clipboard and the frozen hostApi contracts.
//
// Interface with app.js (frozen window contracts, now read through hostApi.get / provide):
//   abortCurrent(discardPartial?)   retry/delete pass true to drop partialStream
//   sessionTruncateTo(n)            truncate session to n messages
//   sessionDeleteAt(start, count)   delete a span of session messages
//   resetSending()                  force-unlock isSending and the Send button
//   stopCurrent()                   full stop semantics (release gate + abort + unlock)
//   scrollTouchUntil                the shared gesture deadline (read + provide)
// The AI row's .row.ai carries dataset.streaming === "1" while a stream is active.
(function () {
  initChatUx();
})();


declare const initChatUx: () => void;
export type {};
