/**
 * The animated bot avatar service: one original blob, one ticker, one painter shared by every
 * place that creates `.avatar.bot`.
 *
 * The module half (markup / spring rules / platform resolver / product) lives one directory down;
 * this file is assembly only. The wiring publishes the object as `botAvatar` through hostApi, so
 * the message-list, pacing and image bubbles all reach the same instance instead of importing a
 * second copy of the spring engine.
 *
 * Failure posture: painting is additive. A host without IntersectionObserver, MutationObserver or
 * requestAnimationFrame still gets the static blob; the emoji `.bot-face` remains for a host with
 * no JS at all.
 * @module services/ui/bot-avatar
 */
import { resolveBotAvatarDeps } from "./bot-avatar/deps";
import { createBotAvatar } from "./bot-avatar/product";
import type { BotAvatarApi } from "./bot-avatar/product";

export type { BotAvatarApi } from "./bot-avatar/product";
export type { BotAvatarInstance } from "./bot-avatar/product";

/**
 * Build the product against the real window.
 * @returns The service instance the wiring publishes as `botAvatar`.
 */
export function initBotAvatar(): BotAvatarApi {
  return createBotAvatar(resolveBotAvatarDeps(window));
}
