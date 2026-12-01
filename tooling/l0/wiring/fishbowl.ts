// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/agent/fishbowl.ts (tag parsing,
// name matching, speaker selection, round limits, reaction delay). The run loop, the storage
// accessors, the tick event and the hostApi calls live in the typed factories under
// services/agent/fishbowl/ (deps / state / settings / loop / product); deps.ts is the one platform
// reader.
//
// A standalone runtime state machine, deliberately separate from multi-agent.js (the UI layer). Three
// modes: orchestrate (the user picks speakers, the engine does not drive), relay (round-robin with no
// topic), discuss (topic-driven, N rounds).
//
// Public API: window.fishbowlSvc = { getMode, setMode, getTopic, setTopic, getMaxRounds,
// setMaxRounds, getStrategy, setStrategy, start, pause, resume, stop, resetEnded, getState, onTick,
// parseTags, MAX_PARTICIPANTS, MAX_ROUNDS_HARD } -- multi-agent.js is the main consumer.
// Event: window `fishbowl:tick`, detail = { state, mode, round, max, topic, strategy, speakerName,
// endStats }.
//
// Red line: modelled on the pond-discussion format without reusing its code; no RAG / spatial stacks.
(function () {
"use strict";
window.fishbowlSvc = initFishbowl().facade;
})();

import type * as FishbowlProduct from "../../../services/agent/fishbowl/product.ts";
declare const initFishbowl: () => FishbowlProduct.FishbowlProduct;
export type {};
