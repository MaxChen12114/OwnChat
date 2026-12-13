/**
 * The bot avatar service's page global, declared once so `hostApi.service("botAvatar")` resolves
 * to a typed object instead of `unknown`.
 * @module services/ui/bot-avatar/window
 */
import type { BotAvatarApi } from "../bot-avatar";

declare global {
  interface Window {
    /** tooling/l0/wiring/bot-avatar.ts → hostApi.provideService("botAvatar", …). */
    botAvatar?: BotAvatarApi;
  }
}

export {};
