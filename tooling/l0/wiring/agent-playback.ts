// Browser wiring (injected by tooling/l0/emit.mjs): none yet.
//
// services/agent/playback.ts is the pure time-ordered playback: due times,
// catch-up, the unplayed set and stop. It owns no clock or timer; a host passes
// `now`/`setTimer`/`clearTimer`. Loaded from the boot manifest;
// no window.__* contract because the Work/History panel that will consume it is
// still unbuilt (see docs/pending-wiring.md).
