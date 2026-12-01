// Browser wiring for services/chat/turn-events.ts: the five formal turn events and the recorder.
//
// `create({sink})` builds a recorder; the sink is the session event service, resolved per call so a
// page whose DB port is not ready yet still records the trace locally. `feed`/`end` are fail-soft by
// contract — a broken log must never break a turn — so this wiring has no error policy of its own.
(function () {
  if (window.hostApi.service("turnEventsSvc") && window.hostApi.service("turnEventsSvc").v === 1) return;
  window.turnEventsSvc = {
    v: 1,
    create: createTurnRecorder,
    validateTraceEvent: validateTraceEvent,
    traceEventOf: traceEventOf,
    sessionInputOf: sessionInputOf,
    TRACE_TYPES: TRACE_TYPES,
  };
})();

import type * as ChatTurnEvents from "../../../services/chat/turn-events.ts";
declare const TRACE_TYPES: typeof ChatTurnEvents.TRACE_TYPES;
declare const createTurnRecorder: typeof ChatTurnEvents.createTurnRecorder;
declare const sessionInputOf: typeof ChatTurnEvents.sessionInputOf;
declare const traceEventOf: typeof ChatTurnEvents.traceEventOf;
declare const validateTraceEvent: typeof ChatTurnEvents.validateTraceEvent;
export type {};
