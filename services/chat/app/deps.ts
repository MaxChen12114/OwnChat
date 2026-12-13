/**
 * The chat engine's explicit dependency surface.
 *
 * Everything the engine used to reach through `window.<service>` is resolved here once: the DOM
 * handles captured at load, the two browser dialogs, the sibling services (read through getters, so
 * a module that mounts later still answers), and the few frozen `window.__*` mirrors the engine
 * writes while a turn runs. The seven factories under this directory receive this object and never
 * read `window` themselves — `test/app-deps-gate.test.mjs` enforces that rule.
 *
 * Why getters instead of a snapshot: boot order is not the dependency order. `ambient-tools`,
 * `fishbowl`, `agent-steps` and the gallery mount after this script, and several services are
 * replaced when a runtime plugin remounts. A snapshot taken at load would freeze `undefined` into
 * the engine; the getter keeps the old "look it up when needed" semantics byte for byte.
 *
 * @module services/chat/app/deps
 */
import type { ChatMessage } from "../context";
import type { CharacterApi } from "../../data/character";
import type { WorkMode } from "../../agent/registry";
import type { PluginToolsPort } from "../../plugin/plugin-tools";

type TextFormatModule = ReturnType<typeof import("../text-format").createTextFormat>;
type MarkdownRenderer = ReturnType<typeof import("../markdown").createMarkdown>;
type ReasoningApi = ReturnType<typeof import("../reasoning").createReasoning>;
type ContextFactory = ReturnType<typeof import("../context").createContextFactory>;
type TurnRuntimeModule = { v?: number; create(host?: Record<string, unknown>): import("../../agent/turn-runtime").TurnRuntimeApi };
type TurnPlanModule = typeof import("../turn-plan");
type TurnEventsModule = typeof import("../turn-events");
type SystemPromptsModule = typeof import("../system-prompts");

export interface SystemPromptsSvc {
  PROMPT_PRESETS_KEY: string;
  AGENT_MODE_KEY: string;
  buildExtra(raw: unknown, mode: unknown, presetIds: unknown): string;
  agentModeOn(raw: unknown, kernelReady: boolean): boolean;
}

export interface CharacterSvc extends CharacterApi {
  decorateAiRow?(rowEl: unknown, card: unknown): void;
}
type ChatStreamModule = typeof import("../../data/chat-stream");
type GroupChatModule = typeof import("../../conv/group-chat");
type AutoRelayModule = typeof import("../../conv/auto-relay");
type ChatEventsModule = typeof import("../../sync/chat-events");
type RetryModule = typeof import("../retry");
type UsageStatsModule = typeof import("../../usage/stats");

type SessionStore = ReturnType<typeof import("../../session/store").createSessionStore>;
type ConvStore = ReturnType<typeof import("../../conv/store").createConvStore>;
type ConversationLifecycle = ReturnType<typeof import("../../conv/lifecycle").createLifecycle>;
type ModelCatalog = ReturnType<typeof import("../../model-router/model-catalog").createModelCatalog>;
type PromptProfile = ReturnType<typeof import("../../data/prompt-profile").createPromptProfile>;
type AppMode = ReturnType<typeof import("../../conv/app-mode").createAppMode>;
type CostLedger = ReturnType<typeof import("../../cost/ledger").createLedger>;
type Compactor = ReturnType<typeof import("../compact").createCompactor>;
type PeerCalls = ReturnType<typeof import("../../agent/peer-calls").createPeerCalls>;
type PeerActions = ReturnType<typeof import("../../agent/peer-actions").createPeerActions>;
type AgentRegistry = ReturnType<typeof import("../../agent/registry").createAgentRegistry>;
type SessionEvents = ReturnType<typeof import("../../session/events").createSessionEvents>;
type ConvSummary = ReturnType<typeof import("../../conv/summary").createSummaryStore>;
type ChatRealtime = ReturnType<typeof import("../../data/chat-realtime").createRealtime>;
type Feedback = ReturnType<typeof import("../../ui/feedback").createFeedback>;
type Personalize = ReturnType<typeof import("../../ui/settings-personalize").createPersonalize>;
type Lorebook = ReturnType<typeof import("../../data/lorebook").createLorebook>;
type Providers = ReturnType<typeof import("../../model-router/providers").createProvidersRegistry>;
type Scene = ReturnType<typeof import("../../scene/multi-agent").createScene>;
type MemCoreBase = ReturnType<typeof import("../../memory/core").createMemCore>;
export type MemCore = MemCoreBase & { autoWriteTurn?(text: unknown, card: unknown, convId: unknown): boolean };
type CharMemory = ReturnType<typeof import("../../memory/char-memory").createCharMemory>;
type Autoname = ReturnType<typeof import("../../conv/autoname").createAutoname>;
type Workspace = ReturnType<typeof import("../../data/agent-workspace").createWorkspace>;
type TurnRecorder = ReturnType<typeof import("../turn-events").createTurnRecorder>;

/** One rendered chat row; the message-list service owns the markup, the engine reads the handles. */
export interface AppRow {
  rowEl: HTMLElement;
  bubble: HTMLElement;
  stats: HTMLElement;
  reasoning: HTMLDetailsElement;
}

export interface MessageListSvc {
  updateSpacer(): void;
  isNearBottom(): boolean;
  scrollToBottom(): void;
  makeRow(role: string, opts?: Record<string, unknown>): AppRow;
  clearUIRows(): void;
  renderSession(list: unknown[]): void;
}

export interface ComposerSvc {
  updateSendBtnState(): void;
  /** Report an accepted send whose box has just been cleared (collapses the phone card). */
  noteSendCommitted(): void;
  wireInput(): void;
  setupWindowResize(): void;
  setupResizeObserver(): void;
  setupViewportListener(): void;
  wireMention(): void;
  mentionKeydown(e: KeyboardEvent): boolean;
}

export interface PacingSvc {
  pacingEnabled(): boolean;
  pacingBaseDelay(): number;
  groupOnlineMode(): string;
  showTyping(label: string): void;
  hideTyping(): void;
  queueSend(): unknown;
  fireReply(targets: unknown): unknown;
}

export interface MobileShellSvc {
  setupScrollHide(): void;
  setupTopbarOverflow(): void;
}

export interface ThinkControlSvc {
  thinkRequestPayload(): Record<string, unknown>;
  updateThinkToggleUI(): void;
  bind(): void;
}

export interface ChannelModeSvc {
  applyMode(mode: string): void;
  bind(): void;
}

export interface AgentStepsSvc {
  mountLive(bubble: HTMLElement): import("../../agent/turn-runtime").TurnStepsUi | null;
  replay(ui: unknown, rounds: unknown): unknown;
}

export interface AmbientTagsSvc {
  directorPrompt(): string;
  apply(text: string): { clean?: string } | null;
}

export interface AgentConsoleSvc {
  ensurePermission?(name: string, args: unknown): Promise<boolean>;
  cancelPending?(reason: string): void;
  note?(text: string): void;
}

export interface ChoicesSvc {
  clearChoices(): void;
}

export interface FishbowlSvc {
  getMode(): string;
  parseTags(reply: string): { next?: string } | null;
}

export interface ThemeSvc {
  is(style: string): boolean;
}

export interface TopbarCostSvc {
  refresh?(): void;
}

export interface ProvidersSvc {
  read(): Record<string, unknown>;
  setSelectedModel?(activeId: string, model: string): void;
}

export interface ByoProviderSvc {
  get(): { model?: string; endpoint?: string } | null;
}

/**
 * The sliver of Settings → Agent that the work path needs: the conversation→agent model side map.
 * Declared narrow on purpose — the send path must not depend on the whole settings API surface.
 */
export interface AgentToolsSvc {
  readConvAgentModel(convId: unknown, agentKey: unknown): string;
}

export interface AttachSvc {
  takePending(): { files?: unknown; images?: unknown; _memImages?: unknown[] };
  count(): number;
  clear(): void;
  attHasAny(att: unknown): boolean;
  attMeta(att: unknown): Record<string, unknown>;
  attMaxChars(): number;
  attFileTokens(att: unknown, estimate: (text: string) => number): number;
  renderAttachmentsInto(bubble: HTMLElement, att: unknown): void;
  applyUserFold(bubble: HTMLElement): void;
  expandAttachmentMessages(msgs: unknown[]): Promise<ChatMessage[]>;
}

export interface MultiSvc {
  isMulti(): boolean;
  getSceneCards(): Array<Record<string, unknown>>;
  getSceneOtherNames(): string[];
  getSummonableNames(cardId: string): string[];
  summonByName(name: string): Record<string, unknown> | null;
}

export interface SyncSvc {
  getChatSlotMeta?(): Record<string, unknown>;
  pushChatNow?(): void;
}

export interface ChatRealtimeSvc {
  recordConv?(convId: string, patch: unknown, kind?: string): void;
  recordLocal?(convId: string, prev: unknown, next: unknown): void;
  applyPending?(): Promise<unknown>;
}

export interface ConvSummarySvc {
  migrate(convId: string): void;
  load(convId: string): string;
  save(convId: string, text: string): void;
  remove(convId: string): void;
  hydrate(): Promise<{ merged?: boolean }>;
  clear(): void;
}

export interface ImageChatTextSvc {
  getInjection?(): string;
  handleSignal?(input: Record<string, unknown>): void;
}

export interface GallerySvc {
  favorite(url: string, meta: Record<string, unknown>): void;
}

export interface WorkspaceSvc {
  removeByConv(convId: string): void;
  clearAll(): void;
}

export interface SkillsSvc {
  buildCatalogPrompt(names: unknown): string;
}

export interface ToolModeSvc {
  readToolMode(raw: string): "full" | "directory";
}

export interface ChatStreamSvc {
  /** Resolves with the number of data frames delivered: 0 = the 200 body was not Chat SSE. */
  readSse(res: Response, onEvent: (json: string, isTail?: boolean) => void): Promise<number>;
}

export interface HostApi {
  tools?: { manifest?: unknown };
}

export interface DbSvc {
  context?: unknown;
}

export interface AgentKernelSvc {
  isRunning?(): boolean;
}

/** The factory globals the engine still consumes; each is a thin `create` bridge in its wiring. */
export interface SessionStoreFactory {
  create(host?: Record<string, unknown>): SessionStore;
}
export interface ConvStoreFactory {
  create(host?: Record<string, unknown>): ConvStore;
}
export interface ConvLifecycleFactory {
  create(ports: Record<string, unknown>): ConversationLifecycle;
}
export interface ModelCatalogFactory {
  v?: number;
  groupModelsForSelect(models: unknown): Array<{ vendor: string; models: unknown[] }>;
  create(host?: Record<string, unknown>): ModelCatalog;
}
export interface PromptProfileFactory {
  create(host: Record<string, unknown>): PromptProfile;
}
export interface AppModeFactory {
  create(host: Record<string, unknown>): AppMode;
}
export interface CostLedgerFactory {
  v?: number;
  create(host?: Record<string, unknown>): CostLedger;
  formatTurnStats(o?: Record<string, unknown>): { statsText: string; lastReqStats: unknown };
  formatAgentRoundStats(o?: Record<string, unknown>): string;
}
export interface RequestSvc {
  agentBody(snapshot: Record<string, unknown>): Record<string, unknown>;
}
export interface AgentTurnSvc {
  create(args: Record<string, unknown>): { run(): Promise<{ finalText?: unknown }> };
}

export interface AppWindowPort {
  addEventListener(type: string, fn: (event: Event) => void): void;
  dispatchEvent(event: Event): void;
  matchMedia(query: string): MediaQueryList;
  open(url: string, target: string): void;
  reload(): void;
  /** `window.pluginTools` — the DSH plugin tool bridge. Optional: its boot artifact may be absent. */
  readonly pluginTools?: PluginToolsPort;
}

export interface AppUiPort {
  alert(message: string): void;
  confirm(message: string): boolean;
}

/** The frozen globals the engine writes while a turn runs (read by pc-tools / agent-turn). */
export interface AppContractPort {
  setAgentVisionOn(on: boolean): void;
  setAgentImageBubble(fn: ((url: unknown, meta: Record<string, unknown>, ctx: unknown) => void) | null): void;
  setPcAppendImageError(text: string): void;
  /**
   * Publish the model pool the top bar just built, so Settings → Agent's pickers offer exactly
   * what the page can run. A port, not a `window.hostApi` call: this slice reads no global.
   */
  publishModelPool(mode: string, ids: string[]): void;
}

export interface AppDom {
  historyWrap: HTMLElement;
  chatEl: HTMLElement;
  inputEl: HTMLTextAreaElement;
  composerEl: HTMLElement;
  spacerEl: HTMLElement;
  modelSel: HTMLSelectElement;
  personaToggle: HTMLElement;
  modeToggle: HTMLElement;
  settingsBtn: HTMLElement;
  sendBtn: HTMLButtonElement;
  settingsMask: HTMLElement;
  costDisplayEl: HTMLElement;
  sendBtnIconHtml: string;
  stopBtnIconHtml: string;
}

/** Sibling services; every property is a live read, never a captured value. */
export interface AppServices {
  readonly textFormat: TextFormatModule;
  readonly markdown: MarkdownRenderer;
  readonly reasoning: ReasoningApi;
  readonly context: ContextFactory;
  readonly convLifecycle: ConvLifecycleFactory;
  readonly sessionStore: SessionStoreFactory;
  readonly convStore: ConvStoreFactory;
  readonly mobileShell: { create(host: Record<string, unknown>): MobileShellSvc };
  readonly pacing: { create(host: Record<string, unknown>): PacingSvc };
  readonly composer: { create(host: Record<string, unknown>): ComposerSvc };
  readonly messageList: { create(host: Record<string, unknown>): MessageListSvc };
  readonly attach: AttachSvc;
  readonly modelCatalog: ModelCatalogFactory;
  readonly promptProfile: PromptProfileFactory;
  readonly appMode: AppModeFactory;
  readonly thinkControl: { create(host: Record<string, unknown>): ThinkControlSvc };
  readonly channelMode: { create(host: Record<string, unknown>): ChannelModeSvc };
  readonly agentRegistry: AgentRegistry;
  readonly systemPrompts: SystemPromptsSvc;
  readonly modelCaps: typeof import("../model-caps");
  readonly costLedger: CostLedgerFactory;
  readonly chatCompact: { create(host: Record<string, unknown>): Compactor };
  readonly groupChat: GroupChatModule;
  readonly autoRelay: AutoRelayModule;
  readonly peerCalls: { create(caps: Record<string, unknown>): PeerCalls };
  readonly peerActions: { create(ports: Record<string, unknown>): PeerActions };
  readonly turnPlan: TurnPlanModule;
  readonly turnEvents: { create(ports: Record<string, unknown>): TurnRecorder };
  readonly request: RequestSvc;
  readonly retry: RetryModule;
  readonly agentTurn: AgentTurnSvc;
  readonly agentSteps: AgentStepsSvc;
  readonly agentConsole: AgentConsoleSvc | null;
  readonly chatEvents: ChatEventsModule;
  readonly charMemory: CharMemory;
  readonly memCore: MemCore;
  readonly convAutoname: Autoname;
  readonly chatImageText: ImageChatTextSvc;
  readonly chatStream: ChatStreamSvc;
  readonly ambientTags: AmbientTagsSvc;
  readonly usageStats: UsageStatsModule;
  readonly agentWorkspace: WorkspaceSvc;
  readonly gallery: GallerySvc;
  readonly character: CharacterSvc | null;
  readonly multi: Scene | null;
  readonly fishbowl: FishbowlSvc | null;
  readonly lorebook: Lorebook | null;
  readonly providers: ProvidersSvc | null;
  readonly byoProvider: ByoProviderSvc | null;
  /**
   * Settings → Agent tool profile: also owns the per-agent model side maps. The work path reads the
   * conversation→agent binding from here so a studio can pin one model for a project. Null when the
   * settings module has not loaded; the resolve falls through to the page selection.
   */
  readonly agentTools: AgentToolsSvc | null;
  readonly theme: ThemeSvc | null;
  readonly topbarCost: TopbarCostSvc | null;
  readonly sessionEvents: SessionEvents;
  readonly convSummary: ConvSummarySvc;
  readonly chatRealtime: ChatRealtimeSvc | null;
  readonly feedback: Feedback | null;
  readonly choices: ChoicesSvc | null;
  readonly settingsPersonalize: Personalize;
  readonly toolMode: ToolModeSvc | null;
  readonly skills: SkillsSvc | null;
  readonly sync: SyncSvc | null;
  readonly turnRuntime: TurnRuntimeModule;
  readonly db: DbSvc | null;
  readonly hostApi: HostApi | null;
  readonly agentKernel: AgentKernelSvc | null;
  readonly ownChatTools: unknown;
  readonly endsInToolExchange: ((session: unknown) => boolean) | null;
  readonly navHideReset: (() => void) | null;
  /** Catalog lookup. The engine stays global; this adapter is the slice's only reader of it. */
  t(key: string, params?: Record<string, unknown>): string;
}

export interface AppDeps {
  readonly dom: AppDom;
  readonly win: AppWindowPort;
  readonly ui: AppUiPort;
  readonly services: AppServices;
  readonly contracts: AppContractPort;
  /** `Date.now` through a port so the engine stays testable without a global clock. */
  now(): number;
  /** `setTimeout` through a port; the engine owns no timer policy of its own. */
  later(fn: () => void, ms: number): unknown;
}

function services(): AppServices {
  return {
    t(key: string, params?: Record<string, unknown>) {
      try {
        const api = window.hostApi && window.hostApi.get ? window.hostApi.get("i18n") : null;
        return api && typeof api.t === "function" ? String(api.t(key, params)) : key;
      } catch (e) {
        return key;
      }
    },
    get textFormat() { return window.hostApi.service("textFormatSvc"); },
    get markdown() { return window.hostApi.get("markdown"); },
    get reasoning() { return window.hostApi.get("reasoning"); },
    get context() { return window.hostApi.get("context"); },
    get convLifecycle() { return window.hostApi.get("convLifecycle"); },
    get sessionStore() { return window.hostApi.get("sessionStore"); },
    get convStore() { return window.hostApi.get("convStore"); },
    get mobileShell() { return window.hostApi.get("mobileShell"); },
    get pacing() { return window.hostApi.get("pacing"); },
    get composer() { return window.hostApi.get("composer"); },
    get messageList() { return window.hostApi.get("messageList"); },
    get attach() { return window.hostApi.service("attachSvc"); },
    get modelCatalog() { return window.hostApi.get("modelCatalog"); },
    get promptProfile() { return window.hostApi.get("promptProfile"); },
    get appMode() { return window.hostApi.get("appMode"); },
    get thinkControl() { return window.hostApi.get("thinkControl"); },
    get channelMode() { return window.hostApi.get("channelMode"); },
    get agentRegistry() { return window.hostApi.get("agentRegistry"); },
    get systemPrompts() { return window.hostApi.service("systemPromptsSvc"); },
    get modelCaps() { return window.hostApi.service("modelCaps"); },
    get costLedger() { return window.hostApi.get("costLedger"); },
    get chatCompact() { return window.hostApi.service("chatCompactSvc"); },
    get groupChat() { return window.hostApi.service("groupChatSvc"); },
    get autoRelay() { return window.hostApi.service("autoRelaySvc"); },
    get peerCalls() { return window.hostApi.get("peerCalls"); },
    get peerActions() { return window.hostApi.get("peerActions"); },
    get turnPlan() { return window.hostApi.service("turnPlanSvc"); },
    get turnEvents() { return window.hostApi.service("turnEventsSvc"); },
    get request() { return window.hostApi.get("request"); },
    get retry() { return window.hostApi.get("retry"); },
    get agentTurn() { return window.hostApi.get("agentTurn"); },
    get agentSteps() { return window.hostApi.get("agentSteps"); },
    get agentConsole() { return window.hostApi.service("agentConsoleSvc") || null; },
    get chatEvents() { return window.hostApi.get("chatEvents"); },
    get charMemory() { return window.hostApi.get("charMemory"); },
    get memCore() { return window.hostApi.get("memCore"); },
    get convAutoname() { return window.hostApi.get("convAutoname"); },
    get chatImageText() { return window.hostApi.service("chatImageTextSvc"); },
    get chatStream() { return window.hostApi.service("chatStreamSvc"); },
    get ambientTags() { return window.hostApi.get("ambientTags"); },
    get usageStats() { return window.hostApi.get("usageStats"); },
    get agentWorkspace() { return window.hostApi.get("agentWorkspace"); },
    get gallery() { return window.hostApi.get("gallery"); },
    get character() { return window.hostApi.service("characterSvc") || null; },
    get multi() { return window.hostApi.service("multiSvc") || null; },
    get fishbowl() { return window.hostApi.service("fishbowlSvc") || null; },
    get lorebook() { return window.hostApi.service("lorebookSvc") || null; },
    get providers() { return window.hostApi.service("providersSvc") || null; },
    get byoProvider() { return window.hostApi.service("byoProviderSvc") || null; },
    get agentTools() { return window.hostApi.service("settingsAgentTools") || null; },
    get theme() { return window.hostApi.service("themeSvc") || null; },
    get topbarCost() { return window.hostApi.get("topbarCost") || null; },
    get sessionEvents() { return window.hostApi.service("sessionEventsSvc"); },
    get convSummary() { return window.hostApi.service("convSummarySvc"); },
    get chatRealtime() { return window.hostApi.service("chatRealtimeSvc") || null; },
    get feedback() { return window.hostApi.service("feedbackSvc") || null; },
    get choices() { return window.hostApi.service("choicesSvc") || null; },
    get settingsPersonalize() { return window.hostApi.service("settingsPersonalize"); },
    get toolMode() { return window.hostApi.service("toolModeSvc") || null; },
    get skills() { return window.hostApi.service("skillsSvc") || null; },
    get sync() { return window.hostApi.service("syncSvc") || null; },
    get turnRuntime() { return window.hostApi.service("turnRuntimeSvc"); },
    get db() { return window.hostApi.service("dbSvc") || null; },
    get hostApi() { return window.hostApi || null; },
    get agentKernel() { return window.hostApi.service("AgentKernel") || null; },
    get ownChatTools() { return window.hostApi.service("OwnChatTools"); },
    get endsInToolExchange() { return window.hostApi.service("endsInToolExchange") || null; },
    get navHideReset() { return window.hostApi.get("navHideReset") || null; },
  };
}

function contracts(): AppContractPort {
  return {
    setAgentVisionOn(on: boolean) { window.hostApi.provide("agentVisionOn", on); },
    setAgentImageBubble(fn) { window.hostApi.provide("agentImageBubble", fn); },
    setPcAppendImageError(text: string) { window.hostApi.provide("pcAppendImageError", text); },
    publishModelPool(mode: string, ids: string[]) { window.hostApi.provide("modelPool", { v: 1, mode: mode, ids: ids }); },
  };
}

function el<T extends HTMLElement>(selector: string): T {
  return document.querySelector<T>(selector);
}

/**
 * Build the dependency object. This is the only place in the app slice that reads a
 * `window.<name>` service, and the only place that writes the runtime mirrors above.
 */
export function resolveAppDeps(): AppDeps {
  const sendBtn = el<HTMLButtonElement>("#sendBtn");
  return {
    dom: {
      historyWrap: el<HTMLElement>("#history"),
      chatEl: el<HTMLElement>("#chat"),
      inputEl: el<HTMLTextAreaElement>("#msg"),
      composerEl: el<HTMLElement>("#composer"),
      spacerEl: el<HTMLElement>("#bottom-spacer"),
      modelSel: el<HTMLSelectElement>("#modelSel"),
      personaToggle: el<HTMLElement>("#personaToggle"),
      modeToggle: el<HTMLElement>("#modeToggle"),
      settingsBtn: el<HTMLElement>("#settingsBtn"),
      sendBtn,
      settingsMask: el<HTMLElement>("#settingsMask"),
      costDisplayEl: el<HTMLElement>("#costDisplay"),
      sendBtnIconHtml: sendBtn ? sendBtn.innerHTML : "",
      stopBtnIconHtml: '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="5" width="14" height="14" rx="2"/></svg>',
    },
    win: {
      addEventListener(type, fn) { window.addEventListener(type, fn); },
      dispatchEvent(event) { window.dispatchEvent(event); },
      matchMedia(query) { return window.matchMedia(query); },
      open(url, target) { window.open(url, target); },
      reload() { location.reload(); },
      // Lazily per turn (the artifact may publish after this object exists); validated inline
      // because plugin-tools is a separate artifact whose helpers are not in this IIFE scope.
      get pluginTools(): PluginToolsPort | undefined {
        const v = Reflect.get(window, "pluginTools");
        if (typeof v !== "object" || v === null) return undefined;
        const ver = Reflect.get(v, "v"), run = Reflect.get(v, "install");
        return typeof ver === "number" && typeof run === "function"
          ? { v: ver, install: (r: unknown) => Reflect.apply(run, v, [r]) }
          : undefined;
      },
    },
    ui: {
      alert(message) { alert(message); },
      confirm(message) { return confirm(message); },
    },
    services: services(),
    contracts: contracts(),
    now() { return Date.now(); },
    later(fn, ms) { return setTimeout(fn, ms); },
  };
}
