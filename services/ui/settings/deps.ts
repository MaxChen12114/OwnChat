/**
 * The settings slice's dependency surface: every platform-shaped thing the settings panel touches,
 * plus the one function in this slice allowed to read a `window.<service>` global.
 *
 * Why this file exists: the panel used to be eight classic-script fragments in
 * tooling/l0/wiring/settings/ that reached for `window.syncSvc`, `window.providersSvc`,
 * `window.cardShell` and about forty other globals at the point of use, and for `document` /
 * `localStorage` / `window` directly. Nothing named a dependency, so every card could invent a new
 * one silently. The fragments are now typed factory modules under this directory; each receives one
 * {@link SettingsDeps} object and touches nothing else. {@link resolveSettingsDeps} — called by
 * tooling/l0/wiring/settings.js, which is the adapter — is the seam.
 *
 * Three choices are load-bearing:
 *  - The service map is getter-based. `settings.js` loads at boot row 126 while tts-text and the
 *    image services load at 160/181-184, and `syncSvc` only appears when the sync runtime plugin
 *    starts. A map of values captured at boot would be permanently empty for those; a getter is
 *    read at the click that needs it, which is the late binding the old code had by construction.
 *  - {@link El} adds only optional members on top of `HTMLElement`; `dom.of` is the one place that
 *    narrows an unknown handle to it. Event targets are wider on purpose: an inline SVG icon is an
 *    `Element`, not an `HTMLElement`, so {@link DomEvent.target} is the real `Element` and delegated
 *    handlers keep the node they were given (form handlers narrow through `dom.of`).
 *  - `localStorage` stays a platform global the modules call directly, exactly as the fragments did;
 *    it is not a service and wrapping it would rewrite every storage line for no shape gain.
 * @module services/ui/settings/deps
 */
import type { CompactConfig } from "../../chat/context";
import type { HostApiNameReader } from "../../../core/host-api";
import type { ByoModel } from "../../model-router/byo-provider";
import type { ModelEntry } from "../../model-router/providers";
import type { EndpointName, EndpointsApi } from "../../platform/endpoints";
import type { SlotRegistryRuntime } from "../../../core/slot-registry";
import type { BindApi } from "../bind";
import type { ChatAppearanceApi } from "../chat-appearance";
import type { CloudTtsConfig } from "../../media/cloud-tts";
import type { MEMORY_CONFIG_LIMITS, MemoryConfig } from "../../memory/config";
import type { FeedbackApi } from "../feedback";
import type { CardShellApi } from "../settings-card";
import type { AgentToolsApi } from "../settings-agent-tools";
import type { AutonameApi } from "../settings-autoname";
import type { createBackground } from "../settings-background";
import type { BaseIdApi } from "../settings-base-id";
import type { PricingApi } from "../settings-custom-pricing";
import type { DeepSeekKitApi } from "../settings-deepseek-kit";
import type { SettingsDevToolsApi } from "../settings-dev-tools";
import type { GenParamsApi } from "../settings-gen-params";
import type { MultiAgentApi } from "../settings-multi-agent";
import type { PersonalizeApi } from "../settings-personalize";
import type { PersonaApi } from "../settings-persona";
import type { ReplyStyleApi } from "../settings-reply-style";
import type { SettingsTogglesApi } from "../settings-toggles";
import type { SettingsVoiceInputApi } from "../settings-voice-input";
import type { SettingsWebSearchApi } from "../settings-web-search";
import type { PanelServiceLike, ToolCatalogLike } from "../settings-panel-tools";
import type { ToolModeCardApi } from "../tool-mode-card";
import type { EscapeApi } from "../../../lib/escape";
import type { I18nApi } from "../../../lib/i18n";

/* ── DOM port ──────────────────────────────────────────────────────────────────────────────── */

/**
 * One DOM handle as the settings cards use it: `HTMLElement` plus the handful of members that only
 * exist on specific controls (value / checked / options / files / open / …).
 *
 * Every addition is optional so a plain `HTMLElement` satisfies the type — that is what lets
 * {@link DomPort.of} narrow an `unknown` handle with `instanceof` and no assertion.
 */
export interface El extends HTMLElement {
  /** Input / select / textarea value. */
  value?: string;
  /** Checkbox / radio state. */
  checked?: boolean;
  /** Disabled state of buttons and form controls. */
  disabled?: boolean;
  /** `<details>` disclosure state. */
  open?: boolean;
  /** Input placeholder text. */
  placeholder?: string;
  /** `<input type>` discriminator (the synced-controls pass reads it). */
  type?: string;
  /** `<select>` options. */
  options?: HTMLCollectionOf<HTMLOptionElement>;
  /** `<input type=file>` selection. */
  files?: FileList | null;
  /** Card-local expando the settings host calls back on panel open (agentPersonalizeCard). */
  __agentPersonalizeReset?: () => void;
}

/**
 * The event shape the cards' listeners read; `target` is the real event target `Element` (HTML or
 * inline SVG), never narrowed to {@link El} — narrowing here is what made an SVG icon click look
 * like the bound element and close the settings mask.
 */
export interface DomEvent {
  readonly target: Element;
  readonly key: string;
  readonly detail?: { readonly style?: string } | null;
  preventDefault(): void;
}

/** DOM access; the adapter binds these to the real document, each call guarded. */
export interface DomPort {
  /** The document node itself — `dom.doc.querySelector`, `dispatchEvent`. */
  readonly doc: Document;
  /** `<html>` — class flips and style custom properties land here. */
  root(): El;
  /** `<body>` — the drawer-open class flip on panel open. */
  body(): El | null;
  byId(id: string): El | null;
  make(tag: string): El;
  /** Narrow an `unknown` handle (slot node, shell card, shell q hit) to {@link El}. */
  of(value: unknown): El | null;
  /** `root.querySelector` with the hit narrowed to {@link El}. */
  q(root: El | Document, selector: string): El | null;
  /** `root.querySelectorAll` as an array of {@link El} (`forEach`/`length` as the old code used). */
  all(root: El | Document, selector: string): El[];
  /** `node.closest(selector)` from any node that supports `closest` (SVG included), hit narrowed to HTML. */
  closest(node: unknown, selector: string): El | null;
  parent(el: El): El | null;
  first(el: El): El | null;
  next(el: El): El | null;
  /** `el.addEventListener(type, listener)` with `target` resolved as the real target element. */
  on(el: El, type: string, listener: (event: DomEvent) => void): void;
  dispatchDoc(event: Event): void;
  /** Run once the document is parsed (immediately when it already is). */
  whenReady(run: () => void): void;
}

/** Window-level platform calls: the event bus, cross-module dispatch and the hard reload. */export interface WinPort {
  on(type: string, listener: (event: DomEvent) => void): void;
  dispatch(event: Event): void;
  reload(): void;
  /** `window.open(url, "_blank", "noopener")`; false when the browser refused the popup. */
  open(url: string): boolean;
}

/* ── UI port ──────────────────────────────────────────────────────────────────────────────── */

/** Dialog options the cards pass; shaped like services/ui/feedback's dialog options. */
export interface DialogOptions {
  title?: string;
  okText?: string;
  danger?: boolean;
}

/**
 * Theme dialog with the native fallbacks the old `uiAlert`/`uiConfirm` wrappers had: feedbackSvc
 * when present, `window.alert`/`window.confirm` otherwise. `toast` degrades to a no-op.
 */
export interface UiPort {
  alert(message: string, options?: DialogOptions): Promise<void>;
  confirm(message: string, options?: DialogOptions): Promise<boolean>;
  toast(message: string, ms?: number): void;
}

/* ── Service shapes ───────────────────────────────────────────────────────────────────────── */

/** `services/ui/settings-cat-nav.ts` planner as the wiring publishes it. */
export interface SettingsCatNav {
  plan(items: ReadonlyArray<{ cat: string; devOnly: boolean }>): { active: string; hidden: string[] };
  save(cat: string): void;
}

/** `services/ui/settings-deploy.ts`'s card half (settings-deploy.js publishes it). */
export interface SettingsDeployFacade {
  mountCard?(): void;
}

/** `services/ui/settings-background.ts` factory result: the bg shape rules the card calls. */
export type BackgroundApi = ReturnType<typeof createBackground>;

/** One channel row of the provider registry; `detail` is preset metadata or a custom provider. */
export interface ProviderChannel {
  key: string;
  kind: string;
  id?: string;
  name?: string;
  sub?: string;
  models?: ModelEntry[];
  detail?: Record<string, unknown>;
}

/** One model row of the provider registry. */
export interface ProviderModel {
  id: string;
  label?: string;
  enabled?: boolean;
  recommended?: boolean;
}

/**
 * `services/model-router/providers.ts` as the model card consumes it.
 *
 * The module's own `channels(): object[]` / `modelsAll(): object[]` declarations are private-shape
 * placeholders (the registry keeps rows loosely typed on purpose), so the card's view is declared
 * here with the fields it reads. Same reason as the classic-service interfaces below.
 */
export interface ProvidersFacade {
  read(): { activeId: string | null };
  channels(): ProviderChannel[];
  effectiveKey(mode: string): string;
  modelsAll(key: string): ProviderModel[];
  enabledModels(key: string): ProviderModel[];
  modelsStale(key: string): boolean;
  newCustom(): string;
  saveCustom(id: string | undefined, input: Record<string, unknown>): unknown;
  deleteCustom(id: string | undefined): void;
  setActive(key: string): void;
  toggleModel(key: string, modelId: string | null, on: boolean): unknown;
  setAllModels(key: string, on: boolean, opts: { onlyRecommended: boolean }): number;
  fetchModels(
    key: string,
    opts?: { endpoint?: string; apiKey?: string },
  ): Promise<{ ok?: boolean; count?: number; title?: string; error?: string }>;
  refreshPresets(): Promise<unknown>;
  byoSnapshot(): ByoModel | null;
  on(listener: () => void): void;
}

/**
 * The `get()` snapshot of the frozen `byoProviderSvc` global. The facade now lives in
 * services/model-router/byo-provider.ts (the chat send path reads it before settings is opened);
 * this slice only re-exports the type so the card code keeps one import site.
 */
export type { ByoModel } from "../../model-router/byo-provider";

/** Frozen `window.byoProviderSvc` shape: the active custom provider as one endpoint+model pair. */
export interface ByoProviderFacade {
  get(): ByoModel | null;
}

/** `services/ui/theme.ts` + the theme wiring's audio surface, as the theme/ambient cards read it. */
export interface ThemeFacade {
  get(): { style?: string } | null;
  set(patch: { style?: string }): unknown;
  subscribe(fn: () => void): void;
  wireAmbientCard(): void;
}

/** `services/data/character.ts` facade slice the settings cards read. */
export interface CharacterFacade {
  getActiveCard(): { id?: string; name?: string; icon?: string } | null;
  listAllCards(): Array<{ id: string; name?: string; icon?: string }>;
}

/** `services/image/chat.ts` facade slice: the per-character base image. */
export interface ChatImageFacade {
  getBaseImage(request: { characterId: string }): Promise<string | null>;
  clearBaseImage(request: { characterId: string }): Promise<unknown>;
}

/** `services/image/album.ts` facade slice. */
export interface ImageAlbumFacade {
  list(): Promise<unknown[]>;
  open(): void;
  clear(): void;
}

/** `services/image/portrait.ts` facade slice. */
export interface PortraitFacade {
  styles(): Array<{ key: string; label: string }>;
  getStyle(): string;
  setStyle(value: string): string;
  generateForActive(): Promise<{ url: string; name?: string }>;
  setAsBase(): Promise<unknown>;
}

/** `services/image/quota.ts` facade slice (`__imageQuota`). */
export interface ImageQuotaFacade {
  add(n: number): unknown;
  setLimit(raw: unknown): unknown;
  reset(): unknown;
  renderCard(): void;
}

/** `services/image/cache.ts` facade slice (`__imageCache`). */
export interface ImageCacheFacade {
  isEnabled(): boolean;
  setEnabled(on: boolean): void;
  stats(): { count: number; saved: number };
  clear(): void;
}

/**
 * `services/chat/reasoning.ts` facade slice (`__reasoning`). The think-display trio is optional
 * because the older engine builds only exposed `extractThinkText` (globals.d.ts declares that
 * narrower contract; this file reopens it with the rest).
 */
export interface ReasoningFacade {
  THINK_DISPLAY_MODES?: ReadonlyArray<{ readonly value: string; readonly label: string }>;
  getThinkDisplay?(): string;
  setThinkDisplay?(mode: string): void;
}

/** `services/chat/context.ts` facade slice (`__context`): a config-only instance. */
export interface ContextFactoryFacade {
  create(host: Record<string, unknown>): {
    compactConfig(): CompactConfig;
    setCompactConfig(patch: Record<string, unknown>): CompactConfig;
  };
}

/**
 * `services/memory/config.ts` facade slice (`__memCore`).
 *
 * `write` takes a loose patch because the card hands raw input strings over and the service
 * normalizes each field; the module's own `Partial<MemoryConfig>` signature would reject the exact
 * values the card has always passed.
 */
export interface MemCoreFacade {
  config: {
    read(): MemoryConfig;
    write(patch: Record<string, unknown>): MemoryConfig;
    limits: typeof MEMORY_CONFIG_LIMITS;
  };
}

/** What `local_env_info` answers (fields the workdir rows read). */
export interface LocalEnvInfo {
  platform?: string;
  workdir?: string;
  entries?: number;
  node?: { ready?: boolean; source?: string; version?: string };
}

/** `services/platform/tauri.ts` slice: the invoke bridge, null on the plain web.
 *  The published shape (tooling/l0/wiring/tauri.js's "Public API" line) is wider than the two
 *  members settings reads; `available` and `invoke` are declared here because the fourth round's
 *  registry made this interface the one `Window.tauriSvc` shape every slice sees. */
export interface TauriFacade {
  has(): boolean;
  /** Whether a bound invoke exists (the shell can run commands), not just presence. */
  available(): boolean;
  invokeOrNull(): ((command: string, args?: Record<string, unknown>) => Promise<LocalEnvInfo>) | null;
  /** Command call that rejects with a plain error when the shell is absent. */
  invoke(command: string, args?: Record<string, unknown>): Promise<unknown>;
}

/** `tooling/l0/wiring/tts.js`'s frozen `omniTtsSvc` slice: config, native pickers, synthesis. */
export interface OmniTtsFacade {
  cfg(): {
    port: number;
    refAudioPath: string;
    promptText: string;
    promptLang: string;
    textLang: string;
    autoplay: boolean;
    enabled: boolean;
    auxRefs: string[];
    serviceRunning?: boolean;
    ttsDir?: string;
  };
  probeService?(): Promise<boolean>;
  pickFile?(): Promise<string | null>;
  pickFiles?(): Promise<string[] | null>;
  refreshNativeCfg(): Promise<unknown>;
  stop(): void;
  synthWith(input: { text: string }): Promise<Blob | null>;
  enqueuePlay(blob: Blob): Promise<unknown>;
  getAuxRefs?(): string[];
  setAuxRefs(list: string[]): void;
  getCurrentWeights?(): { sovits: string; gpt: string };
  listInstalledModels?(): Promise<{ sovits?: string[]; gpt?: string[]; error?: string }>;
  switchWeights(input: { sovits: string; gpt: string }): Promise<{ ok?: boolean; reason?: string }>;
}

/** `services/media/cloud-tts.ts` facade slice. */
export interface CloudTtsFacade {
  cfg(): CloudTtsConfig;
  setEnabled(on: boolean): void;
  setVoice(voice: string): void;
  speak(text: string): unknown;
  stop(): void;
  isPlaying(): boolean;
  lastError(): string;
}

/** `services/auth/token.ts` facade slice. */
export interface AuthFacade {
  getToken(): string;
  setToken(token: string): void;
  clearToken(): void;
  promptForPassword(opts: { title?: string; hint?: string }): Promise<string | null>;
}

/** `services/data/chat-realtime.ts` facade slice. */
export interface ChatRealtimeFacade {
  enabled(): boolean;
  setEnabled(on: boolean): void;
  start(): void;
  stop(): void;
  status(): { state?: string; error?: string } | null;
}

/** The status snapshot the sync card paints; `services/data/sync.ts` returns a looser Json. */
export interface SyncStatusView {
  enabled?: boolean;
  hasToken?: boolean;
  lastPush?: number;
}

/** The one-off result of a chat push/pull the sync card reports on. */
export interface SyncChatResult {
  skipped?: string;
  error?: string;
  slots?: number;
}

/**
 * `services/data/sync.ts` as the sync/auth cards consume it.
 *
 * `getStatus()` is declared as `Json` in the engine (the panel is one of several readers of a
 * cross-channel snapshot), so the panel's view is spelled out here instead of threading
 * `Record<string, unknown>` through every status line.
 */
export interface SettingsSyncFacade {
  getStatus?(): SyncStatusView | null;
  onStatus(listener: (status: string, detail?: { reason?: string; size?: number; message?: string; count?: number } | null) => void): unknown;
  getExcluded?(): { roles: string[]; sessions: string[] };
  wipeCloud?(): Promise<unknown>;
  wipeCloudEntity?(kind: string, id: string): Promise<unknown>;
  restoreCloudEntity?(kind: string, id: string): Promise<unknown>;
  setSyncEnabled(on: boolean): void;
  pullOnStartup(): Promise<unknown>;
  pushNow(): Promise<unknown>;
  pushChatNow?(): Promise<SyncChatResult | null>;
  pullChatNow?(opts?: { full?: boolean }): Promise<SyncChatResult | null>;
  exportJSON?(): Promise<unknown>;
  importJSON?(file: unknown): Promise<unknown>;
}

/** `services/agent/autopilot.ts` config slice (`autopilotCfg`). */
export interface AutopilotCfgFacade {
  LS: { mode: string; auto: string; address: string; choices: string; maxSeg: string; gateTts: string };
  needsModeMigration(raw: unknown): boolean;
  modeOf(raw: unknown): string;
  autoOf(raw: unknown): string;
  addressOf(raw: unknown): string;
  choicesOf(raw: unknown): string;
  maxSegments(raw: unknown): number;
  gateTts(raw: unknown): boolean;
}

/** `services/agent/autopilot.ts` runtime slice (`autopilotSvc`). */
export interface AutopilotFacade {
  start(opts: { mode: string }): { ok?: boolean; reason?: string };
  stop(reason: string): void;
  onTick(fn: (state: { state: string; seg: number }) => void): void;
}

/** The backup card's mount entry (tooling/l0/wiring/backup.js publishes `window.backupCard`). */
export interface BackupCardFacade {
  mount?(): void;
}

/** `services/sandbox/views.ts` facade slice. */
export interface SandboxViewsFacade {
  readonly baseKey: string;
}

/** `services/ui/settings-appearance.ts` as its wiring publishes it (polarity helpers + keys). */
export interface SettingsAppearanceFacade {
  APP_FX_KEY: string;
  MEM_IDLE_KEY: string;
  UI_LANG_KEY: string;
  appFxOn(saved: string | null): boolean;
  memIdleOn(saved: string | null): boolean;
  langIsEn(saved: string | null): boolean;
  flagValue(on: boolean): "1" | "0";
  langValue(en: boolean): "zh" | "en";
}

/** `services/ui/tool-mode-card.ts` plus the `attach(card)` row injector its wiring adds. */
export interface SettingsToolModeFacade extends ToolModeCardApi {
  attach(card: El): void;
}

/** Everything the cards read off a `window.<service>` global, named exactly as that global. */
export interface SettingsServices {
  readonly slotRegistry: SlotRegistryRuntime;
  readonly cardShell: CardShellApi;
  readonly bindEl: BindApi;
  readonly escapeSvc: EscapeApi;
  readonly feedbackSvc: FeedbackApi;
  readonly syncSvc: SettingsSyncFacade;
  readonly authSvc: AuthFacade;
  readonly chatRealtimeSvc: ChatRealtimeFacade;
  readonly characterSvc: CharacterFacade;
  readonly chatImageSvc: ChatImageFacade;
  readonly imageAlbumSvc: ImageAlbumFacade;
  readonly portraitSvc: PortraitFacade;
  readonly providersSvc: ProvidersFacade;
  readonly byoProviderSvc: ByoProviderFacade;
  readonly themeSvc: ThemeFacade;
  readonly tauriSvc: TauriFacade;
  readonly omniTtsSvc: OmniTtsFacade;
  readonly cloudTtsSvc: CloudTtsFacade;
  readonly autopilotCfg: AutopilotCfgFacade;
  readonly autopilotSvc: AutopilotFacade;
  readonly backupCard: BackupCardFacade;
  readonly settingsCatNav: SettingsCatNav;
  readonly settingsToggles: SettingsTogglesApi;
  readonly settingsGenParams: GenParamsApi;
  /** The wiring adds the four key constants to the factory result; the cards read them there. */
  readonly settingsBaseId: BaseIdApi & { BASE_ID_KEY: string; NEUTRAL_ID_KEY: string; CUSTOM_ID_KEY: string; BASE_REGISTRY_KEY: string };
  readonly settingsAutoname: AutonameApi;
  readonly settingsBackground: BackgroundApi;
  readonly settingsAppearance: SettingsAppearanceFacade;
  readonly settingsWebSearch: SettingsWebSearchApi;
  /** The voice-input (ASR) switch shared by the kit card, the cloud-voice card and the composer. */
  readonly settingsVoiceInput: SettingsVoiceInputApi;
  readonly settingsPersona: PersonaApi;
  readonly settingsMultiAgent: MultiAgentApi;
  readonly settingsDevTools: SettingsDevToolsApi;
  readonly settingsAgentTools: AgentToolsApi;
  // The three per-session reads that used to sit here — `modelPool`, `appFacade`, `claimList` —
  // moved to services/ui/agent-control/deps.ts with the console (2026-12-10). `appFacade` was the
  // debt: the settings service map declared it but no wiring ever published that name, so the two
  // studio cards always showed an empty conversation list. The console reads the real `appSvc`
  // through the same registry; nothing in Settings needs a chat-engine port any more.
  readonly settingsPersonalize: PersonalizeApi;
  readonly settingsDeploy: SettingsDeployFacade;
  readonly settingsCustomPricing: PricingApi;
  /** The wiring adds `KEYS` to the factory result (one place for the two storage keys). */
  readonly settingsDeepSeekKit: DeepSeekKitApi & { KEYS: Readonly<Record<"readUrl" | "safety", string>> };
  readonly settingsReplyStyle: ReplyStyleApi;
  readonly settingsToolMode: SettingsToolModeFacade;
  readonly chatAppearance: ChatAppearanceApi;
  readonly i18n: I18nApi;
  readonly reasoning: ReasoningFacade;
  readonly context: ContextFactoryFacade;
  readonly memCore: MemCoreFacade;
  readonly hostApi: { app?: { applyAllThinkDisplay?(): void; applyThinkDisplay?(el: unknown): void } };
  readonly imageQuota: ImageQuotaFacade;
  readonly imageCache: ImageCacheFacade;
  readonly sandboxViews: SandboxViewsFacade;
  /** The single tool-directory parse (`window.toolCatalog`) the content-panel card lists from. */
  readonly toolCatalog: ToolCatalogLike;
  /** The right-column panel service; absent until its kernel plugin mounts. */
  readonly panelSvc: PanelServiceLike;
  /** Getter: the local endpoint table (card placeholders and guide copy read its defaults). */
  readonly endpoints: EndpointsApi;
}

/**
 * The three endpoint strings a settings card prints or binds: an input placeholder, the origin
 * inside a guide tip, and the storage key a per-device field writes to. A card never needs the
 * rest of {@link EndpointsApi}.
 */
export interface EndpointText {
  defaultBase(name: EndpointName): string;
  origin(name: EndpointName): string;
  key(name: EndpointName): string;
}

/**
 * Resolve the endpoint table to the two printed forms, degrading to empty strings when the
 * `endpointsSvc` wiring has not published it.
 *
 * Why one helper instead of a try/catch per card: the table is one optional boot row
 * (`/services/platform/endpoints.js`), and every card only uses it for cosmetics (placeholder /
 * tip). An absent table must leave those blank and keep the card's real controls working — it must
 * never fail the card build the way `services.endpoints.defaultBase(...)` did in panelToolsCard.
 * @param services - the settings service map.
 * @returns Both forms, or an all-empty facade while the service is missing.
 */
export function endpointText(services: SettingsServices): EndpointText {
  const api: EndpointsApi | null = services.endpoints;
  if (!api) {
    return {
      defaultBase: function () { return ""; },
      origin: function () { return ""; },
      key: function () { return ""; },
    };
  }
  return {
    defaultBase: function (name: EndpointName) { return api.defaultBase(name); },
    origin: function (name: EndpointName) { return api.origin(name); },
    key: function (name: EndpointName) { return api.key(name); },
  };
}

/** Read-only globals that are not services but are shared facts (config lists and switches). */
export interface SettingsConstants {
  /** Public builds carry the second prompt catalogue; private builds do not. */
  readonly baseSwitchMode: boolean;
  readonly baseIds: string[];
  readonly neutralIds: string[];
  readonly customIds: string[];
  /** services/ui/settings-card-order.ts' frozen mount order (bridged to globalThis by emit). */
  planCardMounts(available: readonly string[]): string[];
  /** services/sandbox/views.ts' URL rule (bridged to globalThis by emit); null on an old build. */
  normalizeSandboxBase(input: unknown): { ok: boolean; base: string; origin: string; loopback: boolean; reason: string } | null;
}

/** One dependency object per settings slice run; see the module comment for the getter choice. */
export interface SettingsDeps {
  readonly dom: DomPort;
  readonly win: WinPort;
  readonly ui: UiPort;
  readonly services: SettingsServices;
  readonly constants: SettingsConstants;
  /** Catalog lookup (`__i18n.t`); a missing engine or key falls back to the key itself. */
  readonly t: (key: string, params?: Record<string, unknown>) => string;
  /** Run once the active catalog is ready; runs immediately when there is no engine. */
  readonly copyReady: (fn: () => void) => void;
}

/* ── The one window read ─────────────────────────────────────────────────────────────────── */

/** A handle is an element when it is an HTML element; this is the query/control narrowing. */
function elOf(value: unknown): El | null {
  if (typeof HTMLElement === "undefined") return null;
  return value instanceof HTMLElement ? value : null;
}

/**
 * True for any element node (HTML or SVG), without requiring DOM constructors.
 *
 * The settings slice is exercised under `node:vm` where `Element` / `HTMLElement` may not exist;
 * the `typeof` guard keeps the `instanceof` branch from throwing there, and `nodeType === 1` is the
 * cross-realm fallback the old `instanceof HTMLElement` test had dropped SVG nodes on.
 */
function isElementNode(value: unknown): value is Element {
  if (value === null || typeof value !== "object") return false;
  if (typeof Element !== "undefined" && value instanceof Element) return true;
  return "nodeType" in value && value.nodeType === 1;
}

/** The element an event resolves from: its target element, or a text node's parent element. */
function eventTargetOf(event: unknown): Element | null {
  if (event === null || typeof event !== "object" || !("target" in event)) return null;
  const target: unknown = event.target;
  if (isElementNode(target)) return target;
  if (target !== null && typeof target === "object" && "parentElement" in target) {
    const parent: unknown = target.parentElement;
    if (isElementNode(parent)) return parent;
  }
  return null;
}

/** Anything that can run `closest`: real elements and the vm test stand-ins share the method. */
function hasClosest(value: unknown): value is { closest(selector: string): unknown } {
  return value !== null && typeof value === "object" && "closest" in value && typeof value.closest === "function";
}

/**
 * Run `closest` from a node without requiring it to be an `HTMLElement`: SVG elements support
 * `closest` and can reach the enclosing HTML button. A text node starts from its parent element;
 * the matched node is narrowed back to {@link El} because every delegated handler expects HTML.
 */
function closestEl(node: unknown, selector: string): El | null {
  let start: unknown = node;
  if (!hasClosest(start) && start !== null && typeof start === "object" && "parentElement" in start) {
    start = start.parentElement;
  }
  if (!hasClosest(start)) return null;
  return elOf(start.closest(selector));
}

/** Narrow each node of a NodeList held by a possibly-detached root. */
function allOf(root: El | Document, selector: string): El[] {
  const out: El[] = [];
  const nodes = root.querySelectorAll(selector);
  for (let i = 0; i < nodes.length; i++) {
    const el = elOf(nodes[i]);
    if (el) out.push(el);
  }
  return out;
}

/** The event detail as the cards' handlers expect it (theme-change events carry `{style}`). */
function detailOf(event: Event): { style?: string } | null {
  const detail: unknown = typeof CustomEvent !== "undefined" && event instanceof CustomEvent ? event.detail : null;
  if (detail === null || typeof detail !== "object") return null;
  if (!("style" in detail)) return null;
  const style: unknown = detail.style;
  return { style: typeof style === "string" ? style : undefined };
}

/** A `/config.js` id list, read once and guarded: a missing or non-array global reads as empty. */
function idListOf(value: string[] | undefined): string[] {
  return Array.isArray(value) ? value : [];
}

/**
 * Resolve the settings dependency object from the browser globals.
 *
 * The service map is one object of getters so a service that finishes loading after this row
 * (tts, the image services, the sync runtime plugin) is visible when a card first reads it; a
 * snapshot of values taken here would freeze those to `undefined` forever.
 * @returns The dependency object the wiring hands to `createSettings`.
 */
export function resolveSettingsDeps(): SettingsDeps {
  const dom: DomPort = {
    get doc() {
      return document;
    },
    root() {
      return document.documentElement;
    },
    body() {
      return document.body || null;
    },
    byId(id: string) {
      try {
        return document.getElementById(id);
      } catch (e) {
        return null;
      }
    },
    make(tag: string) {
      return document.createElement(tag);
    },
    of(value: unknown) {
      return elOf(value);
    },
    q(root: El | Document, selector: string) {
      try {
        return elOf(root.querySelector(selector));
      } catch (e) {
        return null;
      }
    },
    all(root: El | Document, selector: string) {
      try {
        return allOf(root, selector);
      } catch (e) {
        return [];
      }
    },
    closest(node: unknown, selector: string) {
      try {
        return closestEl(node, selector);
      } catch (e) {
        return null;
      }
    },
    parent(el: El) {
      return elOf(el.parentNode);
    },
    first(el: El) {
      return elOf(el.firstChild);
    },
    next(el: El) {
      return elOf(el.nextSibling);
    },
    on(el: El, type: string, listener: (event: DomEvent) => void) {
      el.addEventListener(type, function (event: Event) {
        listener({
          target: eventTargetOf(event) || el,
          key: typeof KeyboardEvent !== "undefined" && event instanceof KeyboardEvent ? event.key : "",
          detail: detailOf(event),
          preventDefault: function () {
            event.preventDefault();
          },
        });
      });
    },
    dispatchDoc(event: Event) {
      try {
        document.dispatchEvent(event);
      } catch (e) {
        /* a detached document only loses the notification */
      }
    },
    whenReady(run: () => void) {
      if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", function () { run(); });
      else run();
    },
  };

  const win: WinPort = {
    on(type: string, listener: (event: DomEvent) => void) {
      window.addEventListener(type, function (event: Event) {
        listener({
          target: eventTargetOf(event) || dom.root(),
          key: typeof KeyboardEvent !== "undefined" && event instanceof KeyboardEvent ? event.key : "",
          detail: detailOf(event),
          preventDefault: function () {
            event.preventDefault();
          },
        });
      });
    },
    dispatch(event: Event) {
      window.dispatchEvent(event);
    },
    reload() {
      location.reload();
    },
    open(url: string) {
      try {
        return !!window.open(url, "_blank", "noopener");
      } catch (e) {
        return false;
      }
    },
  };

  const ui: UiPort = {
    alert(message: string, options?: DialogOptions) {
      const feedback = window.hostApi.service("feedbackSvc");
      try {
        if (feedback && feedback.alert) return feedback.alert(Object.assign({ message: String(message) }, options || {}));
      } catch (e) {
        /* fall through to the native dialog */
      }
      return Promise.resolve(window.alert(String(message)));
    },
    confirm(message: string, options?: DialogOptions) {
      const feedback = window.hostApi.service("feedbackSvc");
      try {
        if (feedback && feedback.confirm) return feedback.confirm(Object.assign({ message: String(message) }, options || {}));
      } catch (e) {
        /* fall through to the native dialog */
      }
      return Promise.resolve(window.confirm(String(message)));
    },
    toast(message: string, ms?: number) {
      try {
        const feedback = window.hostApi.service("feedbackSvc");
        if (feedback && feedback.toast) {
          feedback.toast(message, ms === undefined ? undefined : { ms: ms });
        }
      } catch (e) {
        /* a missing toast must not break the save path */
      }
    },
  };

  // 2026-12-08：两个 trap 拿到的是转发来的属性名（string），而 HostApi 的注册表方法按字面量
  // 联合键声明。HostApiNameReader 是同一对象的字符串查表面：运行期本来就是两张字符串表
  // （compat 内部用 isHostServiceName / isHostContractName 守卫，未知名字答 false / undefined）。
  // 这一行是唯一的名字收窄点，下面只调用字符串签名，不再散落断言。
  const registry: HostApiNameReader = window.hostApi;
  // The settings slice's one dependency-name exception: cards read `services.endpoints`, the
  // registry publishes the table as `endpointsSvc` (tooling/l0/wiring/endpoints.ts). Map it in the
  // traps so the generic lookup below can stay a pure same-name table; without this the proxy
  // answers undefined and panelToolsCard dies on `.defaultBase` while building (2026-12-09).
  const serviceKeyOf = function (name: string): string {
    return name === "endpoints" ? "endpointsSvc" : name;
  };
  // 目标对象是空的 null 原型壳：每次读写都由 trap 回答。它没有类型断言，同时保证
  // Object.prototype 的成员不会从 target 漏出来。
  const services: SettingsServices = new Proxy<SettingsServices>(Object.create(null), {
  // 2026-12-07：54 个手写 getter（get slotRegistry() { return window.hostApi.service("slotRegistry") }）
  // 换成按需查表的代理。getter 名与注册 key 一字不差（全仓仅 endpoints 一处例外，
  // 由注册表里的 endpointsSvc 承载，见上面的 serviceKeyOf），所以那张表是纯样板。
  //
  // 产物已于 2026-12-07 起分批迁到 ESM（见 emit.mjs 的 MODULE_ARTIFACTS），值 import 已合法；
  // 但本表仍用 Proxy 查注册表：一是 66 个带 SOURCE_PARTS 的产物仍是 classic，二是 Proxy 让
  // 「加服务零维护」（新服务自动可用，不必改这张表）。
  //
  // 安全：只对两张注册表里真实存在的名字返回值；then / toJSON / Symbol 这类框架访问一律
  // undefined，否则 await services 或 JSON.stringify(services) 会炸。
  get(_target, name: string | symbol): unknown {
    if (typeof name !== "string") return undefined;
    const serviceName = serviceKeyOf(name);
    if (registry.hasService(serviceName)) return registry.service(serviceName);
    if (registry.has(name)) return registry.get(name);
    return undefined;
  },
  has(_target, name: string | symbol): boolean {
    if (typeof name !== "string") return false;
    return registry.hasService(serviceKeyOf(name)) || registry.has(name);
  },
});

  const constants: SettingsConstants = {
    get baseSwitchMode() { return !!window.hostApi.get("baseSwitchMode"); },
    get baseIds() { return idListOf(window.hostApi.service("APP_BASE_IDS")); },
    get neutralIds() { return idListOf(window.hostApi.service("APP_NEUTRAL_IDS")); },
    get customIds() { return idListOf(window.hostApi.service("APP_CUSTOM_IDS")); },
    planCardMounts(available: readonly string[]) {
      return window.hostApi.service("planCardMounts")(available);
    },
    normalizeSandboxBase(input: unknown) {
      const fn = window.hostApi.service("normalizeSandboxBase");
      return typeof fn === "function" ? fn(input) : null;
    },
  };

  const t = function (key: string, params?: Record<string, unknown>): string {
    try {
      return services.i18n.t(key, params);
    } catch (e) {
      return key;
    }
  };

  const copyReady = function (fn: () => void): void {
    try {
      if (services.i18n && typeof services.i18n.whenReady === "function") {
        services.i18n.whenReady(fn);
        return;
      }
    } catch (e) {
      /* engine absent: paint with whatever exists */
    }
    fn();
  };

  return { dom: dom, win: win, ui: ui, services: services, constants: constants, t: t, copyReady: copyReady };
}
