/**
 * The fishbowl settings: the four storage keys, their defaults, the round clamp, the humanized pacing
 * inputs and the developer round-cap switch.
 *
 * Every accessor is the old `tooling/l0/wiring/fishbowl.js` body verbatim — same keys, same
 * `|| "relay"` / `|| "round-robin"` defaults, same `?? "1"` on the pacing switch (a stored `"0"` is
 * off, a missing value is on). Writes notify through the injected `emit`, so the panel re-renders
 * exactly as before; an invalid mode/strategy writes nothing and does not notify.
 * @module services/agent/fishbowl/settings
 */
import { FISHBOWL_LS_MAX, FISHBOWL_LS_MODE, FISHBOWL_LS_STRATEGY, FISHBOWL_LS_TOPIC, clampMaxRounds, normalizeMode, storedMaxRounds, validMode, validStrategy } from "../fishbowl";
import type { FishbowlDeps } from "./deps";

/** Keys the pacing/jitter inputs live under (shared with the reply-pacing card, not fishbowl-owned). */
const PACING_ON_KEY = "cfw_reply_pacing_v1";
const PACING_DELAY_KEY = "cfw_reply_pacing_delay_v1";
/** Developer mode removes the round cap: run until [end] or a manual stop (experimental). */
const DEV_MODE_KEY = "cfw_dev_mode_v1";

export interface FishbowlSettings {
  getMode(): string;
  setMode(mode: unknown): void;
  getTopic(): string;
  setTopic(topic: unknown): void;
  getMaxRounds(): number;
  setMaxRounds(rounds: unknown): void;
  getStrategy(): string;
  setStrategy(strategy: unknown): void;
  /** Whether the humanized typing pause is on (default on). */
  pacingOn(): boolean;
  /** The pacing base delay in ms: 0–15000, parsed default 2200. */
  pacingBaseMs(): number;
  /** Dev mode removes the round cap entirely. */
  devNoRoundCap(): boolean;
}

/**
 * Build the settings accessors over one storage port.
 * @param deps The slice's dependency object (only `storage` is used here).
 * @param emit Called after every accepted write, exactly like the old `setX` functions.
 * @returns The eight settings members plus the two pacing probes.
 */
export function createFishbowlSettings(deps: FishbowlDeps, emit: () => void): FishbowlSettings {
  const storage = deps.storage;

  // Default is relay: a group chat should talk by itself; orchestrate waits to be named.
  function getMode(): string {
    return normalizeMode(storage.get(FISHBOWL_LS_MODE)) || "relay";
  }

  function setMode(mode: unknown): void {
    const m = normalizeMode(mode);
    if (!validMode(m)) return;
    storage.set(FISHBOWL_LS_MODE, m);
    emit();
  }

  function getTopic(): string {
    return (storage.get(FISHBOWL_LS_TOPIC) || "").trim();
  }

  function setTopic(topic: unknown): void {
    storage.set(FISHBOWL_LS_TOPIC, typeof topic === "string" ? topic : "");
    emit();
  }

  function getMaxRounds(): number {
    return storedMaxRounds(storage.get(FISHBOWL_LS_MAX));
  }

  function setMaxRounds(rounds: unknown): void {
    storage.set(FISHBOWL_LS_MAX, String(clampMaxRounds(rounds)));
    emit();
  }

  function getStrategy(): string {
    return storage.get(FISHBOWL_LS_STRATEGY) || "round-robin";
  }

  function setStrategy(strategy: unknown): void {
    if (!validStrategy(strategy)) return;
    storage.set(FISHBOWL_LS_STRATEGY, String(strategy));
    emit();
  }

  function pacingOn(): boolean {
    return (storage.get(PACING_ON_KEY) ?? "1") === "1";
  }

  function pacingBaseMs(): number {
    const n = parseInt(storage.get(PACING_DELAY_KEY) || "2200", 10);
    return isNaN(n) ? 2200 : Math.max(0, Math.min(15000, n));
  }

  function devNoRoundCap(): boolean {
    return storage.get(DEV_MODE_KEY) === "1";
  }

  return {
    getMode,
    setMode,
    getTopic,
    setTopic,
    getMaxRounds,
    setMaxRounds,
    getStrategy,
    setStrategy,
    pacingOn,
    pacingBaseMs,
    devNoRoundCap,
  };
}
