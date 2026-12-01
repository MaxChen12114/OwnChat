/**
 * The two closed enums and the affection scale the character layer hands to the prompt builder.
 *
 * Why they are one module: the relations gate free-text input, the emotions name what the prompt
 * builder knows, and the stage table must stay in step with the worker's own table — otherwise the
 * bar and the prompt disagree. Nothing here reads storage or the DOM; the host's two pure rules use
 * the same tables, so they live beside them rather than in the engine.
 * @module services/data/character/affection
 */
import type { AffectionStage } from "./types";

/** The only relation values the worker accepts; free text is mapped onto these. */
export const RELATIONS = ["default", "friendly", "loving", "hostile", "fearful", "dom", "sub"];

/** The only emotions the prompt builder names; free text is stored as-is elsewhere. */
export const EMOTIONS = ["neutral", "happy", "angry", "sad", "surprised"];

/** Must stay in step with the worker's own stage table, otherwise the bar and the prompt disagree. */
export const AFFECTION_STAGES: AffectionStage[] = [
  { max: 15, label: "陌生人" },
  { max: 35, label: "熟人" },
  { max: 60, label: "好友" },
  { max: 80, label: "暧昧" },
  { max: 100, label: "灵魂伴侣" },
];

/** Every card starts here, and a reset returns here rather than to 0. */
export const AFFECTION_INIT = 30;
