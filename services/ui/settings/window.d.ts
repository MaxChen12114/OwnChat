/**
 * The `Window` members the settings slice reads, declared once so
 * `services/ui/settings/deps.ts`'s resolver can name them without an assertion.
 *
 * These are runtime contracts, not declarations of intent: each entry names where the global is
 * assigned. The resolver in deps.ts is the only reader; the factories under this directory receive
 * the resolved {@link SettingsDeps} object instead.
 */
import type {
  AutopilotCfgFacade,
  AutopilotFacade,
  AuthFacade,
  BackupCardFacade,
  BackgroundApi,
  ByoProviderFacade,
  ChatImageFacade,
  ChatRealtimeFacade,
  CloudTtsFacade,
  ContextFactoryFacade,
  ImageAlbumFacade,
  ImageCacheFacade,
  ImageQuotaFacade,
  OmniTtsFacade,
  PortraitFacade,
  ProvidersFacade,
  SettingsAppearanceFacade,
  SettingsCatNav,
  SettingsDeployFacade,
  SettingsSyncFacade,
  SettingsToolModeFacade,
  TauriFacade,
  ThemeFacade,
} from "./deps";
import type { ChatAppearanceApi } from "../chat-appearance";
import type { I18nApi } from "../../../lib/i18n";

declare global {
  interface Window {
    /** services/ui/settings.ts's adapter publishes it; read by app.js / request adapters. */
    /** tooling/l0/wiring/providers.js → services/model-router/providers.ts. */
    /** tooling/l0/wiring/slot-registry.js → core/slot-registry.ts. */
    slotRegistry?: import("../../../core/slot-registry").SlotRegistryRuntime;
    /** tooling/l0/wiring/settings-card.js → services/ui/settings-card.ts. */
    cardShell?: import("../settings-card").CardShellApi;
    /** tooling/l0/wiring/bind.js → services/ui/bind.ts. */
    bindEl?: import("../bind").BindApi;
    /** tooling/l0/wiring/feedback.js → services/ui/feedback.ts. */
    /** tooling/l0/wiring/escape.js → lib/escape.ts. */
    escapeSvc?: import("../../../lib/escape").EscapeApi;
    /** tooling/l0/wiring/theme.js → services/ui/theme.ts plus the ambient mixer. */
    /** tooling/l0/wiring/sync.js → services/data/sync.ts (runtime plugin; appears after boot). */
    /** tooling/l0/wiring/auth.js → services/auth/token.ts. */
    /** tooling/l0/wiring/auth.js → services/auth/token.ts. */
    authSvc?: AuthFacade;
    /** tooling/l0/wiring/chat-realtime.js → services/data/chat-realtime.ts. */
    /** tooling/l0/wiring/character.js → services/data/character.ts. */
    /** tooling/l0/wiring/image-chat.js → services/image/chat.ts. */
    /** tooling/l0/wiring/image-album.js → services/image/album.ts. */
    imageAlbumSvc?: ImageAlbumFacade;
    /** tooling/l0/wiring/image-portrait.js → services/image/portrait.ts. The published object is the
     *  portrait product's prompt/style face plus the two query helpers the cards call. */
    portraitSvc?: PortraitFacade & {
      buildPrompt(card?: unknown): string;
      getStyleTags(): string;
      getLastImage(): unknown;
    };
    /** tooling/l0/wiring/tauri.js → services/platform/tauri.ts (desktop shell only). The raw invoke
     *  and the presence probe are on the same page object and read by version-painter /
     *  settings-cat-nav / welcome-greeting. */
    tauriSvc?: TauriFacade & {
      raw(): unknown;
      presence(): import("../../../services/platform/tauri").ShellPresence;
      listen(event: string, cb: (payload: unknown) => void): unknown;
    };
    /** tooling/l0/wiring/tts.js: the local GPT-SoVITS engine (desktop shell). */
    /** tooling/l0/wiring/cloud-tts.js → services/media/cloud-tts.ts. */
    cloudTtsSvc?: CloudTtsFacade;
    /** tooling/l0/wiring/autopilot.js: the six-key config table. */
    autopilotCfg?: AutopilotCfgFacade;
    /** tooling/l0/wiring/autopilot.js: the narrative runtime. */
    autopilotSvc?: AutopilotFacade;
    /** tooling/l0/wiring/backup.js: the backup card's mount entry. */
    backupCard?: BackupCardFacade;
    /** tooling/l0/wiring/settings-cat-nav.js → services/ui/settings-cat-nav.ts. */
    settingsCatNav?: SettingsCatNav;
    /** tooling/l0/wiring/settings-toggles.js → services/ui/settings-toggles.ts. */
    settingsToggles?: import("../settings-toggles").SettingsTogglesApi;
    /** tooling/l0/wiring/settings-gen-params.js → services/ui/settings-gen-params.ts. */
    settingsGenParams?: import("../settings-gen-params").GenParamsApi;
    /** tooling/l0/wiring/settings-base-id.js → services/ui/settings-base-id.ts (+ key constants). */
    settingsBaseId?: import("../settings-base-id").BaseIdApi & {
      BASE_ID_KEY: string;
      NEUTRAL_ID_KEY: string;
      CUSTOM_ID_KEY: string;
      BASE_REGISTRY_KEY: string;
    };
    /** tooling/l0/wiring/settings-autoname.js → services/ui/settings-autoname.ts. */
    settingsAutoname?: import("../settings-autoname").AutonameApi;
    /** tooling/l0/wiring/settings-background.js → services/ui/settings-background.ts. */
    settingsBackground?: BackgroundApi;
    /** tooling/l0/wiring/settings-appearance.js → services/ui/settings-appearance.ts. */
    settingsAppearance?: SettingsAppearanceFacade;
    /** tooling/l0/wiring/settings-web-search.js → services/ui/settings-web-search.ts. */
    settingsWebSearch?: import("../settings-web-search").SettingsWebSearchApi;
    /** tooling/l0/wiring/settings-voice-input.js → services/ui/settings-voice-input.ts. */
    settingsVoiceInput?: import("../settings-voice-input").SettingsVoiceInputApi;
    /** tooling/l0/wiring/settings-persona.js → services/ui/settings-persona.ts plus the storage
     *  key the adapter attaches to the published object. */
    settingsPersona?: import("../settings-persona").PersonaApi & { KEY: string };
    /** tooling/l0/wiring/settings-multi-agent.js → services/ui/settings-multi-agent.ts. */
    settingsMultiAgent?: import("../settings-multi-agent").MultiAgentApi;
    /** tooling/l0/wiring/settings-dev-tools.js → services/ui/settings-dev-tools.ts. */
    settingsDevTools?: import("../settings-dev-tools").SettingsDevToolsApi;
    /** tooling/l0/wiring/settings-agent-tools.js → services/ui/settings-agent-tools.ts. */
    settingsAgentTools?: import("../settings-agent-tools").AgentToolsApi;
    /** tooling/l0/wiring/settings-personalize.js → services/ui/settings-personalize.ts. */
    /** tooling/l0/wiring/settings-deploy.js: card, pack loader and the three-way notice; the
     *  adapter publishes the pack catalogue and the two first-connect entry points beside the
     *  facade's mountCard. */
    settingsDeploy?: SettingsDeployFacade & {
      keys: unknown;
      catalog: unknown;
      checkFirstConnect: unknown;
      preview: unknown;
      applyFirstConnect: unknown;
    };
    /** tooling/l0/wiring/settings-custom-pricing.js → services/ui/settings-custom-pricing.ts. */
    settingsCustomPricing?: import("../settings-custom-pricing").PricingApi;
    /** tooling/l0/wiring/settings-deepseek-kit.js → services/ui/settings-deepseek-kit.ts (+ KEYS). */
    settingsDeepSeekKit?: import("../settings-deepseek-kit").DeepSeekKitApi & {
      KEYS: Readonly<Record<"readUrl" | "safety", string>>;
    };
    /** tooling/l0/wiring/settings-reply-style.js → services/ui/settings-reply-style.ts. */
    settingsReplyStyle?: import("../settings-reply-style").ReplyStyleApi;
    /** tooling/l0/wiring/tool-mode-card.js → services/ui/tool-mode-card.ts plus attach(). */
    settingsToolMode?: SettingsToolModeFacade;
    /** tooling/l0/wiring/chat-appearance.js → services/ui/chat-appearance.ts. */
    __chatAppearance?: ChatAppearanceApi;
    /** tooling/l0/wiring/i18n.js → lib/i18n.ts. */
    __i18n?: I18nApi;
    /** tooling/l0/wiring/context.js → services/chat/context.ts (config-only instance). */
    /** tooling/l0/wiring/image-quota.js → services/image/quota.ts. */
    __imageQuota?: ImageQuotaFacade;
    /** tooling/l0/wiring/image-cache.js → services/image/cache.ts. */
    __imageCache?: ImageCacheFacade;
    /** `/config.js` catalogue lists (worker-side discovery output). */
    APP_BASE_IDS?: string[];
    APP_NEUTRAL_IDS?: string[];
    APP_CUSTOM_IDS?: string[];
    /** Public builds install this switch after /config.js; private builds leave it unset. */
    __baseSwitchMode?: boolean;
    /** services/ui/settings-card-order.ts' plan, bridged to globalThis by emit's export bridge. */
    planCardMounts?: (available: readonly string[]) => string[];
    /** services/sandbox/views.ts' URL rule, bridged to globalThis by emit's export bridge. */
    normalizeSandboxBase?: (input: unknown) => {
      ok: boolean;
      base: string;
      origin: string;
      loopback: boolean;
      reason: string;
    };
  }

  /**
   * The reasoning contract is declared in tooling/typecheck/globals.d.ts with the one member the
   * cleanup pipeline needed. The think-display trio is published by the same wiring
   * (tooling/l0/wiring/reasoning.js) and read by the display-setting row, so it is added here.
   */
  interface ReasoningFacade {
    THINK_DISPLAY_MODES?: ReadonlyArray<{ readonly value: string; readonly label: string }>;
    getThinkDisplay?(): string;
    setThinkDisplay?(mode: string): void;
  }
}

export {};
