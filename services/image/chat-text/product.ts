/**
 * The chat-image product: one settings port, one bubble port, one send path and the settings card.
 *
 * The facade key set and order are the old literal's, and `test/image-chat-text.test.mjs` pins the
 * count at ten — so this file returns exactly those members and nothing else. `extractSignal` and
 * `stripSignalForDisplay` are the host file's own exports, not wrappers: the text formatter reads
 * them through `chatImageTextSvc` per call, and a wrapper would only add a frame.
 * @module services/image/chat-text/product
 */
import type { ChatTextDeps } from "./deps";
import { createChatTextSettings } from "./settings";
import type { ChatTextSettings } from "./settings";
import { createPhotoBubble } from "./bubble";
import { createSendPort } from "./send";
import type { SignalOpts } from "./send";
import { createChatTextCard } from "./card";
import { extractSignal, stripSignalForDisplay } from "../chat-text";

/** The `window.chatImageTextSvc` member face (ten keys, in the old order). */
export interface ChatImageTextApi {
  getInjection(): string;
  extractSignal(text: unknown): unknown;
  stripSignalForDisplay(text: unknown): string;
  handleSignal(opts: SignalOpts): void;
  requestManual(sceneText: unknown): void;
  getBaseImage(characterId: string): Promise<unknown>;
  setBaseImage(characterId: string, imageUrl: unknown): Promise<unknown>;
  isEnabled(): boolean;
  resetChatCount(): void;
  _mock(scenePrompt: unknown): string;
}

/**
 * Build the chat-image product and mount the settings card.
 * @param deps - the platform surface resolved by the adapter.
 * @returns The facade the page reads as `window.chatImageTextSvc`.
 */
export function createChatImageText(deps: ChatTextDeps): ChatImageTextApi {
  const settings: ChatTextSettings = createChatTextSettings(deps);
  const bubble = createPhotoBubble(deps);
  const send = createSendPort(deps, settings, bubble);
  const card = createChatTextCard(deps, settings, send.requestManual);

  const api: ChatImageTextApi = {
    getInjection: settings.getInjection,
    extractSignal: extractSignal,
    stripSignalForDisplay: stripSignalForDisplay,
    handleSignal: send.handleSignal,
    requestManual: send.requestManual,
    getBaseImage: settings.getBaseImage,
    setBaseImage: settings.setBaseImage,
    isEnabled: settings.isEnabled,
    resetChatCount: settings.resetChatCount,
    _mock: settings.mock,
  };

  if (deps.readyState() === "loading") deps.onWin("DOMContentLoaded", () => card.mountCard());
  else card.mountCard();
  return api;
}
