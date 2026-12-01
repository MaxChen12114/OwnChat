/**
 * The fishbowl run loop: the tick event, participant collection, speaker selection, the humanized
 * typing pause and the per-round send.
 *
 * This is the old wiring's loop with its platform reads routed through {@link FishbowlDeps}. Kept
 * verbatim because the ordering *is* the behaviour: pick a speaker → sync the UI card → emit → hold
 * the typing pause → send → parse tags → advance the round → emit → breather. The two comments that
 * explain why a step exists (the removed interjection queue, the reaction pause before generation)
 * moved with their code.
 *
 * Driver exclusivity note: `[next:X]` is honoured in relay and discuss modes (requiring ai-pick was
 * the "calling someone never worked" bug); the engine's streak cap is what keeps two participants
 * from hogging the floor.
 * @module services/agent/fishbowl/loop
 */
import { FISHBOWL_MAX_PARTICIPANTS, FISHBOWL_TICK_SLEEP_MS, parseTags, pickSpeaker, reactionDelayMs, sideFor } from "../fishbowl";
import type { FishbowlTags } from "../fishbowl";
import type { FishbowlAppPort, FishbowlCard, FishbowlDeps } from "./deps";
import type { FishbowlSettings } from "./settings";
import type { FishbowlSnapshot, FishbowlState } from "./state";

/** One tick handler list lives on the state; this is the shape the loop publishes. */
export interface FishbowlLoop {
  emit(): void;
  getParticipants(): FishbowlCard[];
  pickNext(parts: readonly FishbowlCard[]): FishbowlCard | null;
  reactionPause(speaker: FishbowlCard | null): Promise<void>;
  runLoop(): Promise<void>;
}

/** A discovered record is a card; everything the loop reads off it is optional. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Build the loop over one dependency object and one settings surface.
 * @param deps Platform and facade ports.
 * @param state The mutable run state (round counter, abort flag, subscriber list).
 * @param settings The storage-backed settings accessors.
 * @returns The five loop members the product's start/pause/resume call.
 */
export function createFishbowlLoop(deps: FishbowlDeps, state: FishbowlState, settings: FishbowlSettings): FishbowlLoop {
  const { getMode, getTopic, getMaxRounds, getStrategy, pacingOn, pacingBaseMs, devNoRoundCap } = settings;

  function snapshot(): FishbowlSnapshot {
    return {
      state: state.state,
      mode: getMode(),
      round: state.currentRound,
      max: getMaxRounds(),
      topic: getTopic(),
      strategy: getStrategy(),
      speakerName: state.lastSpeaker,
      endStats: state.endStats,
    };
  }

  function emit(): void {
    const detail = snapshot();
    deps.dispatch("fishbowl:tick", detail);
    state.listeners.forEach(function (fn) {
      try {
        fn(detail);
      } catch (e) {
        /* one observer must not stop the others */
      }
    });
  }

  // ── participants (cap 6) ──
  function getParticipants(): FishbowlCard[] {
    const scene = deps.scene();
    if (!scene || !scene.getSceneCards) return [];
    return scene.getSceneCards().slice(0, FISHBOWL_MAX_PARTICIPANTS);
  }

  // ── speaker strategy ──
  // AI-named relay works in both discuss and relay modes: requiring strategy === "ai-pick" was the
  // "calling someone never worked" bug — that strategy has no UI, so [next:X] was always ignored.
  function pickNext(parts: readonly FishbowlCard[]): FishbowlCard | null {
    if (!parts.length) return null;
    // The engine compares names with the previous speaker; the old wiring could hand it `undefined`
    // for a nameless card, and null behaves identically in that comparison.
    const previous = typeof state.lastSpeaker === "string" ? state.lastSpeaker : null;
    const result = pickSpeaker(getMode(), parts, state.lastNextHint, previous, {
      speakerIndex: state.speakerIndex,
      relayStreak: state.relayStreak,
    });
    if (result.hintUsed) state.lastNextHint = null; // a hint is consumed exactly once, hit or miss
    state.speakerIndex = result.speakerIndex;
    state.relayStreak = result.relayStreak;
    return isRecord(result.speaker) ? result.speaker : null;
  }

  // Humanized rhythm: after picking a speaker, hold a "typing" pause for a humanized duration (the
  // app's pacing setting plus jitter) before generating — no machine-gun hand-offs.
  async function reactionPause(speaker: FishbowlCard | null): Promise<void> {
    if (!pacingOn()) return;
    const delay = reactionDelayMs(pacingBaseMs(), deps.rand()); // 0.7x-1.5x, like people differing
    let shown = false;
    const app = deps.app();
    try {
      if (app && app.showTyping) {
        app.showTyping(speaker && speaker.name);
        shown = true;
      }
    } catch (e) {
      /* a missing typing indicator is not a reason to skip the pause */
    }
    await deps.sleep(delay);
    if (shown) {
      try {
        const live = deps.app();
        if (live && live.hideTyping) live.hideTyping();
      } catch (e) {
        /* same */
      }
    }
  }

  /** The send exit; `hostApi.app.sendOne` is the frozen contract, never a direct global. */
  function sendOne(): FishbowlAppPort | null {
    const app = deps.app();
    return app && app.sendOne ? app : null;
  }

  // ── the main loop, shared by start / resume ──
  async function runLoop(): Promise<void> {
    try {
      while (state.state === "running" && (devNoRoundCap() || state.currentRound < getMaxRounds()) && !state.abortFlag) {
        // The user interjection queue was removed (its producer was never wired, the queue stayed
        // empty); restore a flush call here if roast input ever lands.
        // 2. pick a speaker
        const speaker = pickNext(getParticipants());
        if (!speaker) break;
        state.lastSpeaker = speaker.name;
        // 3. sync the UI active card
        const character = deps.character();
        if (character && character.setActiveId) {
          character.setActiveId(String(speaker.id));
        }
        emit();
        // 4.58: hold the typing pause before generating — machine-gun hand-offs read as fake and tangle.
        await reactionPause(speaker);
        if (state.abortFlag || state.state !== "running") break;
        // 4. trigger the AI reply (empty user message + fishbowl marker + the roaster's left/right split:
        // odd scene index sits right).
        let side: string | null = null;
        try {
          const scene = deps.scene();
          const sceneIds = (scene && scene.getSceneIds && scene.getSceneIds()) || [];
          side = sideFor(sceneIds, speaker.id);
        } catch (e) {
          /* a scene that cannot answer keeps the speaker on the left */
        }
        let reply: unknown = "";
        const api = sendOne();
        try {
          if (!api || !api.sendOne) throw new Error("window.hostApi.app.sendOne 不可用");
          reply = await api.sendOne({
            allowEmptyText: true,
            fishbowlMode: getMode(),
            topic: getMode() === "discuss" ? getTopic() : "",
            asCard: speaker, // pass the card explicitly; setActiveId races otherwise
            side: side,
            asAgentId: speaker.id,
          });
        } catch (e) {
          deps.warn("[fishbowl] sendOne failed:", e);
          break;
        }
        // 5. parse tags. The summon tag brings an off-scene character in and hands them the floor; it
        // wins over the next tag.
        const tags: FishbowlTags = parseTags(reply || "");
        const scene = deps.scene();
        if ((getMode() === "discuss" || getMode() === "relay") && tags.summon && scene && scene.summonByName) {
          try {
            const summoned = scene.summonByName(tags.summon);
            if (summoned) state.lastNextHint = summoned.name;
          } catch (e) {
            /* summoning is best-effort: the round still belongs to the picked speaker */
          }
        } else if ((getMode() === "discuss" || getMode() === "relay") && tags.next) {
          // relay/discuss both record [next:X] and hand it to pickNext.
          state.lastNextHint = tags.next;
        }
        if (tags.end) {
          deps.log("[fishbowl] [end] tag detected, stopping early.");
          state.endReason = "end-tag";
          break;
        }
        state.currentRound++;
        emit();
        // 6. throttle: a breather so the user can follow who is speaking. The reaction pause already
        // handled pacing at the top of the round; this base pause only applies when pacing is off
        // (the wechat 200ms interleave experiment was reverted).
        if (state.state === "running" && (devNoRoundCap() || state.currentRound < getMaxRounds())) {
          await deps.sleep(pacingOn() ? 0 : FISHBOWL_TICK_SLEEP_MS);
        }
      }
    } finally {
      if (state.state === "running") {
        // v3 keeps the ended card (no forced reset); stop() already set idle, so this branch is
        // natural-end only.
        state.state = "ended";
        state.endStats = {
          totalRounds: state.currentRound,
          endReason: state.endReason || (state.currentRound >= getMaxRounds() ? "max" : "error"),
          endedAt: deps.now(),
          durationSec: Math.max(1, Math.round((deps.now() - state.startedAt) / 1000)),
          topic: getTopic(),
          mode: getMode(),
        };
        state.endReason = null;
      }
      state.abortFlag = false;
      emit();
    }
  }

  return { emit, getParticipants, pickNext, reactionPause, runLoop };
}
