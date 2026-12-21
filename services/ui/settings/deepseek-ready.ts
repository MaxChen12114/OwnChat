/**
 * DeepSeek preset readiness: whether the service-side DeepSeek channel is configured.
 *
 * Why one helper: three surfaces depend on the same server-side fact — the cloud voice card (TTS is
 * proxied through /api/tts and needs the Worker's DEEPSEEK_API_KEY), the DeepSeek kit card's TTS /
 * read_url / safety_check rows (only the official DeepSeek channel receives those tools) and the
 * boot-time preset refresh. Each used to scan `providersSvc.channels()` for `preset:deepseek` on its
 * own; a drift there either hides a working feature or lights a switch that answers 503.
 *
 * The answer is read from the registry snapshot (channels() merges presetsMeta), so a late
 * `providersSvc.refreshPresets()` is observed through the registry's change event and the caller
 * repaints — this helper itself holds no state.
 * @module services/ui/settings/deepseek-ready
 */
import type { ProvidersFacade } from "./deps";

/** The preset key every server-side DeepSeek capability rides on. */
export const DEEPSEEK_PRESET_KEY = "preset:deepseek";

/**
 * True only when the DeepSeek preset reports `configured === true`. A missing registry, a channel
 * list without the preset, or a throwing registry all answer false: "not ready" is the safe side
 * (the cards disable the dependent controls and show a warning instead of a fake activation).
 * @param providers - the model registry facade (services.providersSvc).
 * @returns Whether the server-side DeepSeek channel has a key.
 */
export function deepseekPresetReady(providers: ProvidersFacade | null | undefined): boolean {
  try {
    if (!providers || typeof providers.channels !== "function") return false;
    const channels = providers.channels();
    for (let i = 0; i < channels.length; i++) {
      const channel = channels[i];
      if (channel && channel.kind === "preset" && channel.key === DEEPSEEK_PRESET_KEY) {
        const detail: Record<string, unknown> = channel.detail || {};
        return detail.configured === true;
      }
    }
  } catch (e) { swallow("ui.settings.deepseek-ready", e); }
  return false;
}
