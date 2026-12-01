/**
 * The fishbowl product assembly: the engine settings, the run loop and the five lifecycle entry
 * points, shaped exactly like the global `fishbowlSvc` multi-agent.js consumes.
 *
 * The old wiring exposed these eighteen members in one object literal; the order is preserved
 * because `test/fishbowl.test.mjs` reads several of them off the global by name and the panel
 * destructures. `start`/`resume` still `await runLoop()` — that promise is what a caller can hold to
 * know the run actually ended.
 * @module services/agent/fishbowl/product
 */
import { FISHBOWL_MAX_PARTICIPANTS, FISHBOWL_MAX_ROUNDS_HARD, parseTags } from "../fishbowl";
import type { FishbowlTags } from "../fishbowl";
import type { FishbowlDeps } from "./deps";
import { createFishbowlLoop } from "./loop";
import { createFishbowlSettings } from "./settings";
import { createFishbowlState } from "./state";
import type { FishbowlSnapshot, FishbowlTickHandler } from "./state";

/** A subscriber is any callable; `onTick` keeps the old `typeof fn === "function"` gate. */
function isTickHandler(value: unknown): value is FishbowlTickHandler {
  return typeof value === "function";
}

/** The published facade: the eighteen members multi-agent.js calls. */
export interface FishbowlFacade {
  getMode(): string;
  setMode(mode: unknown): void;
  getTopic(): string;
  setTopic(topic: unknown): void;
  getMaxRounds(): number;
  setMaxRounds(rounds: unknown): void;
  getStrategy(): string;
  setStrategy(strategy: unknown): void;
  start(): Promise<void>;
  pause(): void;
  resume(): Promise<void>;
  stop(): void;
  resetEnded(): void;
  getState(): FishbowlSnapshot;
  onTick(fn: unknown): () => void;
  parseTags(text: unknown): FishbowlTags;
  readonly MAX_PARTICIPANTS: number;
  readonly MAX_ROUNDS_HARD: number;
}

/** What the wiring adapter publishes. */
export interface FishbowlProduct {
  readonly facade: FishbowlFacade;
}

/**
 * Build the fishbowl product over one dependency object.
 * @param deps - platform and facade ports resolved by the adapter.
 * @returns The facade the adapter assigns to `window.fishbowlSvc`.
 */
export function createFishbowlProduct(deps: FishbowlDeps): FishbowlProduct {
  const state = createFishbowlState();
  const settings = createFishbowlSettings(deps, function () {
    loop.emit();
  });
  const loop = createFishbowlLoop(deps, state, settings);
  const { getMode, setMode, getTopic, getMaxRounds } = settings;

  async function start(): Promise<void> {
    const mode = getMode();
    if (mode === "orchestrate") return; // orchestrate needs no engine driver
    const parts = loop.getParticipants();
    if (parts.length < 2) {
      deps.alert("场上至少需要 2 个角色才能开始群聊。\n请先在 🎭 角色面板里把多张卡加到场景。");
      return;
    }
    if (mode === "discuss" && !getTopic()) {
      deps.alert("讨论模式需要先设定议题。");
      return;
    }
    if (state.state === "running") return;
    // Restarting from ended: drop the old end card.
    if (state.state === "ended") {
      state.endStats = null;
    }
    state.state = "running";
    state.abortFlag = false;
    state.currentRound = 0;
    state.speakerIndex = 0;
    state.lastNextHint = null;
    state.relayStreak = 0;
    state.startedAt = deps.now();
    loop.emit();
    await loop.runLoop();
  }

  function pause(): void {
    if (state.state !== "running") return;
    state.state = "paused";
    state.abortFlag = true;
    const app = deps.app();
    if (app && app.abortCurrent) app.abortCurrent();
    loop.emit();
  }

  async function resume(): Promise<void> {
    if (state.state !== "paused") return;
    state.state = "running";
    state.abortFlag = false;
    loop.emit();
    await loop.runLoop();
  }

  function stop(): void {
    // Manual stop goes straight to idle, no ended card.
    state.abortFlag = true;
    state.state = "idle";
    state.endStats = null;
    const app = deps.app();
    if (app && app.abortCurrent) app.abortCurrent();
    setMode("relay");
    loop.emit();
  }

  // Clear the ended card and return to idle (the "new round" / close buttons in multi-agent).
  function resetEnded(): void {
    if (state.state !== "ended") return;
    state.state = "idle";
    state.endStats = null;
    state.currentRound = 0;
    state.speakerIndex = 0;
    state.lastSpeaker = null;
    state.lastNextHint = null;
    state.relayStreak = 0;
    loop.emit();
  }

  function getState(): FishbowlSnapshot {
    return {
      state: state.state,
      mode: getMode(),
      round: state.currentRound,
      max: getMaxRounds(),
      topic: getTopic(),
      strategy: settings.getStrategy(),
      speakerName: state.lastSpeaker,
      endStats: state.endStats,
    };
  }

  function onTick(fn: unknown): () => void {
    if (isTickHandler(fn)) state.listeners.push(fn);
    return () => {
      state.listeners = state.listeners.filter((x) => x !== fn);
    };
  }

  return {
    facade: {
      getMode,
      setMode,
      getTopic,
      setTopic: settings.setTopic,
      getMaxRounds,
      setMaxRounds: settings.setMaxRounds,
      getStrategy: settings.getStrategy,
      setStrategy: settings.setStrategy,
      start,
      pause,
      resume,
      stop,
      resetEnded,
      getState,
      onTick,
      parseTags,
      MAX_PARTICIPANTS: FISHBOWL_MAX_PARTICIPANTS,
      MAX_ROUNDS_HARD: FISHBOWL_MAX_ROUNDS_HARD,
    },
  };
}
