/**
 * The settings panel: page-level storage keys and read rules, plus the assembly of its typed card
 * modules into one product.
 *
 * Why this file is both: the rules are the page's public contract — eight services read the same
 * `cfw_*` keys through these normalizers, and `SYNCED_CONTROLS` is the one list of controls an
 * external settings change re-reads. The assembly belongs here for the same reason `createSync`
 * lives in services/data/sync.ts: `tooling/l0/emit.mjs` stitches this host together with the card
 * modules (services/ui/settings/*.ts, SOURCE_PARTS) into the same IIFE the old wiring fragments
 * produced, so the export surface and the frozen globals stay identical while the pieces are typed.
 *
 * The card modules receive one {@link SettingsDeps} object (services/ui/settings/deps.ts) and read
 * no global themselves; this file is assembly only — no business logic lives here beyond the rules.
 * @module services/ui/settings
 */
import type { ByoModel, SettingsDeps } from "./settings/deps";
import { normalizeFontSize as normalizeFontSizeRule } from "./chat-appearance-rules";
import { createAgentSettings } from "./settings/agent";
import { createAppearanceSettings } from "./settings/appearance";
import { createBaseSettings } from "./settings/base";
import { createChatSettings } from "./settings/chat";
import { createImagesSettings } from "./settings/images";
import { createModelsSettings } from "./settings/models";
import { createPageSettings } from "./settings/page";
import { createSyncSettings } from "./settings/sync";

/** Page-level keys; changing one is changing what a saved browser profile sees. */
export const SETTINGS_PAGE_KEYS: Readonly<Record<string, string>> = {
  history: "cfw_history_enabled",
  prompt: "cfw_prompt_enabled",
  customPrompt: "cfw_custom_prompt_v1",
  personalize: "cfw_agent_personalize_v1",
  fontSize: "cfw_chat_font_size_v1",
  fontFamily: "cfw_chat_font_family_v1",
  textFx: "cfw_chat_text_fx_v1",
  chatSession: "cfw_chat_session_v1",
  autoplay: "cfw_tts_autoplay_v1",
  mode: "cfw_mode",
  agentWorkMode: "cfw_agent_work_mode_v1",
  agentTools: "cfw_agent_tools_v1",
  agentMaxRounds: "cfw_agent_max_rounds_v1",
};

/** `[element id, storage key]` pairs re-read after an external-settings broadcast. */
export const SYNCED_CONTROLS: ReadonlyArray<readonly [string, string]> = [
  ["historyKeep", SETTINGS_PAGE_KEYS.history],
  ["promptKeep", SETTINGS_PAGE_KEYS.prompt],
  // Owned by the persona service; kept literal because that product loads beside this one.
  ["useBuiltinToggle", "cfw_use_builtin"],
  ["appFxRichToggle", "cfw_app_fx_rich_v1"],
  ["appMemIdleToggle", "cfw_mem_idle_release_v1"],
  ["maDelegate", "cfw_ma_delegate_v1"],
  ["maMeeting", "cfw_ma_meeting_v1"],
  ["maInvite", "cfw_ma_invite_v1"],
  ["agentMaxRounds", SETTINGS_PAGE_KEYS.agentMaxRounds],
  // Compaction parameters (owned by the context service; the card mirrors them).
  ["ctxCompactEnabled", "cfw_summary_enabled"],
  ["ctxTrigger", "cfw_summary_trigger"],
  ["ctxKeep", "cfw_summary_keep"],
  ["ctxRatio", "cfw_summary_ratio_v1"],
];

/** History switch: only the literal `"1"` enables sending history. */
export function normalizeHistoryKeep(raw: unknown): boolean {
  return raw === "1";
}

/** Custom-prompt switch: missing means ON; any other value must be the literal `"1"`. */
export function normalizePromptKeep(raw: unknown): boolean {
  return raw == null ? true : raw === "1";
}

/**
 * Chat font size: stored value clamped to the slider range, anything invalid falls back to the
 * default. 2026-12-06: the range and the fallback live in chat-appearance-rules.ts — this file used
 * to hardcode `12..22 → 13` while the head script allowed 12–28 and the slider offered 12–22, so a
 * stored 28 rendered at 28px and was then quietly rewritten to 13. Re-exported under the original
 * name so the frozen global and every caller keep working.
 */
export function normalizeFontSize(raw: unknown): number {
  return normalizeFontSizeRule(raw);
}

/** Top-level mode mirror: only the literal `fast` selects fast; everything else is free. */
export function normalizeMode(raw: unknown): string {
  return raw === "fast" ? "fast" : "free";
}

/** Local TTS auto-read: only the literal `"1"` enables it. */
export function normalizeAutoplay(raw: unknown): boolean {
  return raw === "1";
}

/** Re-read rule for the synced checkbox table: missing means ON, otherwise only `"1"` is on. */
export function syncedCheckboxChecked(raw: unknown): boolean {
  return raw == null ? true : raw === "1";
}

/** The settings product's public surface; the adapter publishes the frozen names from it. */
export interface SettingsProduct {
  /** Mount every static card, wire the nav/panel/controls and the sync/auth panel. */
  init(): void;
  /** Open the panel on one category (frozen openSettingsCat global). */
  openCat(cat: string): void;
  /** Frozen byoProviderSvc global. */
  byoProvider: { get(): ByoModel | null };
  /** Frozen settingsRefreshAuth global. */
  refreshAuth(): void;
  /** Frozen settingsRefreshSync global. */
  refreshSync(): void;
  /** Re-read the synced controls (bound to `cfw:external-settings` by the adapter). */
  syncControlsFromLS(): void;
}

/**
 * Build the settings product from resolved dependencies.
 *
 * The static mount table is assembly, exactly like the old single IIFE's mapping table: the frozen
 * mount order in services/ui/settings-card-order.ts is walked and each name is looked up here. A
 * card that exists in the order but not in this table is skipped, which is how the order file stays
 * reviewable without being a second source of function names.
 * @param deps - platform and service ports resolved by the adapter.
 * @returns The product's public surface.
 */
function createSettings(deps: SettingsDeps): SettingsProduct {
  const appearance = createAppearanceSettings(deps);
  const base = createBaseSettings(deps);
  const chat = createChatSettings(deps);
  const agent = createAgentSettings(deps);
  const models = createModelsSettings(deps);
  const sync = createSyncSettings(deps);
  const images = createImagesSettings(deps);

  const MOUNTS: Record<string, () => void> = {
    mountConvAutonameCard: appearance.mountConvAutonameCard,
    mountContextCard: chat.mountContextCard,
    mountMemoryCard: chat.mountMemoryCard,
    mountAuthCard: chat.mountAuthCard,
    mountLocalHistoryCard: chat.mountLocalHistoryCard,
    mountSyncCard: chat.mountSyncCard,
    mountTopbarCostCard: appearance.mountTopbarCostCard,
    mountDeployCard: chat.mountDeployCard,
    mountThemeCard: appearance.mountThemeCard,
    mountAmbientCard: appearance.mountAmbientCard,
    mountBackgroundCard: appearance.mountBackgroundCard,
    mountDisplayCard: chat.mountDisplayCard,
    mountAppFxCard: appearance.mountAppFxCard,
    mountI18nCard: appearance.mountI18nCard,
    mountPanelToolsCard: appearance.mountPanelToolsCard,
    mountNeutralCard: base.mountNeutralCard,
    mountStateLayerCard: chat.mountStateLayerCard,
    mountWebSearchCard: base.mountWebSearchCard,
    mountBaseIdCard: base.mountBaseIdCard,
    mountBaseRegistryCard: base.mountBaseRegistryCard,
    mountChatModeCard: chat.mountChatModeCard,
    mountAutopilotCard: chat.mountAutopilotCard,
    mountAgentToolsCard: agent.mountAgentToolsCard,
    mountMultiAgentCard: agent.mountMultiAgentCard,
    mountDevToolsCard: agent.mountDevToolsCard,
    mountPersonaCard: base.mountPersonaCard,
    mountPersonalizeCard: chat.mountPersonalizeCard,
    mountByoCard: models.mountByoCard,
    mountDeepSeekKitCard: models.mountDeepSeekKitCard,
    mountCustomPricingCard: models.mountCustomPricingCard,
    mountGenParamsCard: agent.mountGenParamsCard,
    mountDataBackupCard: chat.mountDataBackupCard,
  };

  /** Walk the frozen order and call the mounts present in the table. */
  function mountStaticSettingsCards(): void {
    const plan = deps.constants.planCardMounts(Object.keys(MOUNTS));
    for (let i = 0; i < plan.length; i++) {
      const fn = MOUNTS[plan[i]];
      if (typeof fn === "function") fn();
    }
  }

  const page = createPageSettings(deps, {
    mountImageCards: images.mountImageCards,
    mountVoiceCards: images.mountVoiceCards,
    mountStaticSettingsCards: mountStaticSettingsCards,
    refreshAuth: sync.refreshAuthUI,
    refreshSync: sync.refreshSyncUI,
    initSyncChatToggle: sync.initSyncChatToggle,
    initSyncWipeBtn: sync.initSyncWipeBtn,
    initCloudExcludeSection: sync.initCloudExcludeSection,
    setupSyncAuthUI: sync.setupSyncAuthUI,
    setupThinkDisplaySetting: sync.setupThinkDisplaySetting,
    syncSettingsControlsFromLS: sync.syncSettingsControlsFromLS,
  });

  return {
    init: page.init,
    openCat: page.openCat,
    byoProvider: models.byoProvider,
    refreshAuth: sync.refreshAuthUI,
    refreshSync: sync.refreshSyncUI,
    syncControlsFromLS: sync.syncSettingsControlsFromLS,
  };
}

/**
 * Build and start the settings panel. The adapter calls this once at boot; the returned product is
 * what it publishes under the frozen global names.
 * @param deps - platform and service ports resolved by the adapter.
 * @returns The product's public surface.
 */
function initSettings(deps: SettingsDeps): SettingsProduct {
  const product = createSettings(deps);
  deps.dom.whenReady(product.init);
  return product;
}
