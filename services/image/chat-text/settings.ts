/**
 * The chat-image settings: the switch, cooldown, cap, NSFW level, the per-character counters and
 * the base-image map, plus the two prompt expansions and the one provider call.
 *
 * Every number is read through the host file's pure parsers (`parseCooldown`, `parseCap`,
 * `nsfwLevelOf`, `countOf`, `bumpCount`, `resetCount`), so the clamping rules stay in one place.
 * The capability paragraph is appended to the system prompt as its own segment and is empty when
 * the feature is off — the persona prompt is never edited.
 * @module services/image/chat-text/settings
 */
import type { ChatTextDeps } from "./deps";
import { DEFAULT_CAP, DEFAULT_COOLDOWN, LS_BASE, LS_CAP, LS_COUNT, LS_COOLDOWN, LS_ENABLED, NSFW_KEY, bumpCount, countOf, injectionFor, localExpand, localExpandScene, mockImage, nsfwLevelOf, parseCap, parseCooldown, resetCount } from "../chat-text";
import type { PhotoKind } from "../chat-text";

/** A label for the settings card's base-image line. */
export const NO_CHARACTER = "__none__";

/** The settings port the send path and the card share. */
export interface ChatTextSettings {
  isEnabled(): boolean;
  cooldownSec(): number;
  capPerChat(): number;
  nsfwLevel(): number;
  /** The character id the counters and the base-image map are keyed by. */
  slotKey(): string;
  getCounts(): Record<string, unknown>;
  chatCount(): number;
  bumpChatCount(): void;
  resetChatCount(): void;
  getInjection(): string;
  getBaseImage(characterId: string): Promise<unknown>;
  setBaseImage(characterId: string, imageUrl: unknown): Promise<unknown>;
  /** The prompt: a scene is text-to-image, a selfie is built from the card. */
  expandScene(scene: string, card: unknown, kind: PhotoKind): Promise<string>;
  /** The provider call; a page without the image module answers a mock after 1.5s. The result is
   * `unknown` on purpose — the send path narrows `imageUrl` with the old truthiness test. */
  callSendPhoto(characterId: string, scenePrompt: unknown, baseImageUrl: unknown, kind: PhotoKind): Promise<unknown>;
  /** The mock generator, exposed on the facade as `_mock`. */
  mock(scenePrompt: unknown): string;
}

/**
 * Build the settings port over the resolved dependencies.
 * @param deps - the slice's platform surface.
 * @returns The settings/counter/base-image port.
 */
export function createChatTextSettings(deps: ChatTextDeps): ChatTextSettings {
  function lsGet(key: string, fallback: string): string {
    const value = deps.storageGet(key);
    return value == null ? fallback : value;
  }

  function lsSet(key: string, value: string): void {
    deps.storageSet(key, value);
  }

  function isEnabled(): boolean {
    return lsGet(LS_ENABLED, "1") === "1";
  }

  function cooldownSec(): number {
    return parseCooldown(lsGet(LS_COOLDOWN, String(DEFAULT_COOLDOWN)));
  }

  function capPerChat(): number {
    return parseCap(lsGet(LS_CAP, String(DEFAULT_CAP)));
  }

  function nsfwLevel(): number {
    return nsfwLevelOf(lsGet(NSFW_KEY, "0"));
  }

  function slotKey(): string {
    try {
      const card = deps.activeCard();
      const id = card && typeof card === "object" && "id" in card ? card.id : null;
      return id ? String(id) : NO_CHARACTER;
    } catch (e) {
      return NO_CHARACTER;
    }
  }

  function getCounts(): Record<string, unknown> {
    try {
      const parsed: unknown = JSON.parse(lsGet(LS_COUNT, "{}"));
      const out: Record<string, unknown> = {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) out[k] = v;
      }
      return out;
    } catch (e) {
      return {};
    }
  }

  function chatCount(): number {
    return countOf(getCounts(), slotKey());
  }

  // The service exports bumpCount/resetCount as pure transforms; these two are the write actions,
  // so they carry a different name instead of shadowing them.
  function bumpChatCount(): void {
    lsSet(LS_COUNT, JSON.stringify(bumpCount(getCounts(), slotKey())));
  }

  function resetChatCount(): void {
    lsSet(LS_COUNT, JSON.stringify(resetCount(getCounts(), slotKey())));
  }

  // The capability paragraph is appended to the system prompt as its own segment.
  function getInjection(): string {
    if (!isEnabled()) return "";
    return injectionFor(nsfwLevel());
  }

  // Base image: the image module wins; the local map is the fallback for a page without it.
  function getBaseImage(characterId: string): Promise<unknown> {
    const svc = deps.chatImage();
    if (svc && typeof svc.getBaseImage === "function") {
      try {
        return Promise.resolve(svc.getBaseImage({ characterId: characterId }));
      } catch (e) { swallow("image.chat-text.settings", e); }
    }
    try {
      const parsed: unknown = JSON.parse(lsGet(LS_BASE, "{}"));
      const map: Record<string, unknown> = {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) map[k] = v;
      }
      return Promise.resolve(map[characterId] || null);
    } catch (e) {
      return Promise.resolve(null);
    }
  }

  function setBaseImage(characterId: string, imageUrl: unknown): Promise<unknown> {
    const svc = deps.chatImage();
    if (svc && typeof svc.setBaseImage === "function") {
      try {
        return Promise.resolve(svc.setBaseImage({ characterId: characterId, imageUrl: imageUrl }));
      } catch (e) { swallow("image.chat-text.settings", e); }
    }
    try {
      const parsed: unknown = JSON.parse(lsGet(LS_BASE, "{}"));
      const map: Record<string, unknown> = {};
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [k, v] of Object.entries(parsed)) map[k] = v;
      }
      map[characterId] = imageUrl;
      lsSet(LS_BASE, JSON.stringify(map));
    } catch (e) { swallow("image.chat-text.settings", e); }
    return Promise.resolve();
  }

  function expandScene(scene: string, card: unknown, kind: PhotoKind): Promise<string> {
    return Promise.resolve(kind === "scene" ? localExpandScene(scene) : localExpand(scene, card, nsfwLevel()));
  }

  function callSendPhoto(
    characterId: string,
    scenePrompt: unknown,
    baseImageUrl: unknown,
    kind: PhotoKind,
  ): Promise<unknown> {
    const svc = deps.chatImage();
    if (svc && typeof svc.sendPhoto === "function") {
      return Promise.resolve(svc.sendPhoto({ characterId: characterId, scenePrompt: scenePrompt, baseImageUrl: baseImageUrl, kind: kind }));
    }
    return new Promise((resolve) => {
      deps.setTimeout(() => {
        resolve({ imageUrl: mockImage(scenePrompt), taskId: "mock-" + deps.now() });
      }, 1500);
    });
  }

  return {
    isEnabled: isEnabled,
    cooldownSec: cooldownSec,
    capPerChat: capPerChat,
    nsfwLevel: nsfwLevel,
    slotKey: slotKey,
    getCounts: getCounts,
    chatCount: chatCount,
    bumpChatCount: bumpChatCount,
    resetChatCount: resetChatCount,
    getInjection: getInjection,
    getBaseImage: getBaseImage,
    setBaseImage: setBaseImage,
    expandScene: expandScene,
    callSendPhoto: callSendPhoto,
    mock: mockImage,
  };
}
