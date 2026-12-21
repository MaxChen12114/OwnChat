/**
 * Explicit dependency contract for the agent tool bundle.
 *
 * Why this file exists: the bundle used to be classic-script fragments sharing one closure, so
 * every tool body reached the page through a bare `global.*` read and nobody could tell a tool's
 * real inputs from the rest of the window. After the split a domain receives one {@link ToolsDeps}
 * object and nothing else: `resolveToolsDeps()` is the only place in this slice that names a page
 * global, so "what does send_image need" is answered by reading one interface instead of grepping
 * the emitted product.
 *
 * Two rules hold the shape together:
 *  - Every service port is a function, never a captured value. The siblings are classic scripts
 *    that may load after this bundle, and the old fragments already looked them up per call;
 *    capturing them at resolve time would turn a late mount into a permanently missing facade.
 *  - A facade type here is the subset the tool bodies call, not the module's whole surface. The
 *    classic facades are hand-built object literals in their own wirings, so the honest contract is
 *    the minimum the tools read — anything wider would be a guess that compiles and lies.
 *
 * `resolveToolsDeps()` touches no global until a port is called: resolving is pure object
 * construction, which is what lets the vm tests boot the product in a bare sandbox.
 *
 * @module services/tools/agent/tools/deps
 */
import type { ToolDefinition, ToolRegistry } from "../../../agent/agent-kernel";

/** Dialog ports. The slice reports failures as tool results; a dialog lives here so no family
 *  reaches for `alert`/`confirm` directly when one is needed. */
export interface ToolsUi {
  alert(message: string): void;
  confirm(message: string): boolean;
}

/** localStorage behind the slice's keys; every failure reads as "absent". */
export interface ToolsStorage {
  get(key: string): string | null;
  set(key: string, value: string): void;
  /** The raw store, for a service that owns its own key handling (the video relay's keys). */
  raw(): Storage | null;
}

/** `appSvc` subset: the three orchestration entries and the active-conversation read. */
export interface AppFacade {
  whisperTo?(args: Record<string, unknown>): unknown;
  runPeerMeeting?(args: Record<string, unknown>): Promise<unknown>;
  inviteCharacterToTimeline?(args: Record<string, unknown>): Promise<unknown>;
  getActiveConvId?(): string;
}

/** `devSvc` subset: the five settings this bundle reads or flips. */
export interface DevFacade {
  isAgentMode?(): boolean;
  getReplyStyle?(): unknown;
  isDevMode?(): boolean;
  setAgentMode?(on: boolean): unknown;
  setDevMode?(on: boolean): unknown;
  setReplyStyle?(style: string): unknown;
}

/** `dbSvc` subset: the projection search behind `history_search`. */
export interface DbFacade {
  search?(surface: string, scope: Record<string, unknown>, q: string, limit: number): Promise<unknown[]>;
}

/** `__promptEditor` subset: one open call. The tab is forwarded untyped, exactly as before. */
export interface PromptEditorFacade {
  open(tab?: unknown): void;
}

/** The two names this bundle needs off `window.AgentKernel`; the whole object also goes to the
 *  sub-agent factory as its kernel port. */
export interface AgentKernelFacade {
  createToolRegistry?(): ToolRegistry;
  /** Required: the sub-agent factory's kernel port declares it as such. */
  runAgentLoop(input: Record<string, unknown>): Promise<unknown>;
}

/** Late-bound page services plus the factories published by the sibling family artifacts. */
export interface ToolsServices {
  // ── sibling tool-family factories (null when that artifact never loaded) ──
  imageFactory(): typeof import("../image/index").createImageTools | null;
  costFactory(): typeof import("../cost/index").createCostTools | null;
  speakFactory(): typeof import("../speak/index").createSpeakTools | null;
  skillFactory(): typeof import("../skill/index").createSkillTools | null;
  choicesFactory(): typeof import("../choices/index").createChoicesTools | null;
  characterFactory(): typeof import("../character/index").createCharacterTools | null;
  cardFactory(): typeof import("../cards/index").createCardTools | null;
  themeFactory(): typeof import("../theme/index").createThemeTools | null;
  historyFactory(): typeof import("../history/index").createHistoryTools | null;
  videoFactory(): typeof import("../video/index").createVideoStoryTools | null;
  subagentFactory(): typeof import("../subagent/index").createSubagent | null;

  // ── classic facades, read per call ──
  chatImage(): import("../image/index").ImageFacade | null;
  cost(): import("../cost/index").CostFacade | null;
  tts(): import("../speak/index").SpeakFacade | null;
  skills(): import("../skill/index").SkillFacade | null;
  choices(): import("../choices/index").ChoicesFacade | null;
  /** One store, two subsets: the affinity tool reads `adjustActiveAffection`, the card tools read
   *  the CRUD surface. `characterSvc` publishes both, so one port serves both families. */
  character(): (import("../character/index").CharacterFacade & import("../cards/index").CharacterStore) | null;
  lorebook(): import("../cards/index").LorebookStore | null;
  presetStore(): import("../cards/index").PresetStore | null;
  theme(): import("../theme/index").ThemeFacade | null;
  imageChannels(): import("../../../image/channels").Channels | null;
  db(): DbFacade | null;
  app(): AppFacade | null;
  dev(): DevFacade | null;
  promptEditor(): PromptEditorFacade | null;
  kernel(): AgentKernelFacade | null;
  /** Opaque on purpose: the sub-agent factory owns the reach bundle's shape. */
  reach(): unknown;
  /**
   * Load a deferred boot group (tooling/l0/scripts.json `"g"`) before a tool touches its facade.
   * The prompt editor is the one tool family that opens a deferred UI; without this, `open_editor`
   * would answer "未就绪" on every page where the user had never clicked the sidebar button.
   */
  ensureGroup(group: string): Promise<unknown>;
}

/** The page ports one tools product needs. */
export interface ToolsDeps {
  /** `document`, resolved per call: a non-browser host has none and set_model refuses by name. */
  document(): Document | null;
  ui: ToolsUi;
  storage: ToolsStorage;
  services: ToolsServices;
}

/** The renderer the caller may pass as `opts.onImage`; forwarded to the image factory. */
export type ToolsOnImage = (url: string, meta: Record<string, unknown>, ctx: unknown) => void;

/** Per-call inputs from `defineTools(registry, opts)`. Untyped on the outside, narrowed where a
 *  typed shape is required — the wiring forwards whatever `opts` carried. */
export interface ToolsOptions {
  profile?: unknown;
  onImage?: unknown;
}

/** The shape check `opts.onImage` gets before it reaches the image factory. */
export function isToolsOnImage(value: unknown): value is ToolsOnImage {
  return typeof value === "function";
}

/** One family's whole input: the ports, the gated define, the caller's options, and the parent set. */
export interface ToolsFamily {
  deps: ToolsDeps;
  /** `registry.define`, already filtered by the profile list and the multi-agent gate. */
  define(def: ToolDefinition): ToolRegistry;
  options: ToolsOptions;
  /** The registry under construction; the delegation family hands it to a child as `parentRegistry`. */
  registry: ToolRegistry;
  /** This bundle's builder; the delegation family injects it into the sub-agent factory. */
  buildRegistry(opts?: ToolsOptions): ToolRegistry;
}

/** Storage keys the tool bodies read or write directly. One spelling per key: a snapshot and a
 *  write that disagree are indistinguishable from a settings bug at runtime. */
export const MODE_KEY = "cfw_mode";
export const ACTIVE_CARD_ID_KEY = "tavern_active_char_id";
export const AGENT_MODE_KEY = "cfw_agent_mode_v1";
export const THINKING_KEY = "cfw_thinking";
export const REPLY_STYLE_KEY = "cfw_reply_style_v1";
export const SYNC_CHAT_KEY = "cfw_sync_include_chat_v1";
export const DEV_MODE_KEY = "cfw_dev_mode_v1";

/** The page, or null in a realm without one. Port bodies call this, never the resolver. */
function pageOf(): Window | null {
  return typeof window === "undefined" ? null : window;
}

/** A published factory or facade, or null when the sibling artifact has not landed. */
function serviceOf<T>(lookup: (page: Window) => T | undefined): T | null {
  const page = pageOf();
  if (!page) return null;
  const value = lookup(page);
  return value ? value : null;
}

/** A published factory, or null when it is missing or not callable. */
function factoryOf<T>(lookup: (page: Window) => T | undefined): T | null {
  const page = pageOf();
  if (!page) return null;
  const value = lookup(page);
  return typeof value === "function" ? value : null;
}

function storageGet(key: string): string | null {
  try {
    const page = pageOf();
    const store = page ? page.localStorage : null;
    return store ? store.getItem(key) : null;
  } catch (e) {
    return null;
  }
}

function storageSet(key: string, value: string): void {
  try {
    const page = pageOf();
    if (page) page.localStorage.setItem(key, value);
  } catch (e) {
    /* quota or private mode: the next write retries */
  }
}

function storageRaw(): Storage | null {
  try {
    const page = pageOf();
    return page ? page.localStorage : null;
  } catch (e) {
    return null;
  }
}

/**
 * Resolve the page ports for one tools product.
 *
 * This is the whole platform boundary of the slice: the domain factories below never name a page
 * service, and `test/tools-deps-gate.test.mjs` keeps it that way. Nothing here is evaluated
 * eagerly — every entry is a closure over `window`, so a sibling that mounts after this bundle
 * still answers on the next tool call.
 */
export function resolveToolsDeps(): ToolsDeps {
  return {
    document: function () {
      const page = pageOf();
      return page ? page.document : null;
    },
    ui: {
      alert: function (message: string) {
        const page = pageOf();
        if (page) page.alert(message);
      },
      confirm: function (message: string) {
        const page = pageOf();
        return page ? page.confirm(message) : false;
      },
    },
    storage: {
      get: storageGet,
      set: storageSet,
      raw: storageRaw,
    },
    services: {
      imageFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createImageTools"); }) },
      costFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createCostTools"); }) },
      speakFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createSpeakTools"); }) },
      skillFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createSkillTools"); }) },
      choicesFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createChoicesTools"); }) },
      characterFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createCharacterTools"); }) },
      cardFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createCardTools"); }) },
      themeFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createThemeTools"); }) },
      historyFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createHistoryTools"); }) },
      videoFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createVideoStoryTools"); }) },
      subagentFactory: function () { return factoryOf(function (page) { return page.hostApi.service("createSubagent"); }) },
      chatImage: function () { return serviceOf(function (page) { return page.hostApi.service("chatImageSvc"); }) },
      cost: function () { return serviceOf(function (page) { return page.hostApi.service("costSvc"); }) },
      tts: function () { return serviceOf(function (page) { return page.hostApi.service("omniTtsSvc"); }) },
      skills: function () { return serviceOf(function (page) { return page.hostApi.service("skillsSvc"); }) },
      choices: function () { return serviceOf(function (page) { return page.hostApi.service("choicesSvc"); }) },
      character: function () { return serviceOf(function (page) { return page.hostApi.service("characterSvc"); }) },
      lorebook: function () { return serviceOf(function (page) { return page.hostApi.service("lorebookSvc"); }) },
      presetStore: function () { return serviceOf(function (page) { return page.hostApi.service("presetStore"); }) },
      theme: function () { return serviceOf(function (page) { return page.hostApi.service("themeSvc"); }) },
      imageChannels: function () { return serviceOf(function (page) { return page.hostApi.service("imageChannelsSvc"); }) },
      db: function () { return serviceOf(function (page) { return page.hostApi.service("dbSvc"); }) },
      app: function () { return serviceOf(function (page) { return page.hostApi.service("appSvc"); }) },
      dev: function () { return serviceOf(function (page) { return page.hostApi.service("devSvc"); }) },
      promptEditor: function () { return serviceOf(function (page) { return page.__promptEditor; }) },
      kernel: function () { return serviceOf(function (page) { return page.hostApi.service("AgentKernel"); }) },
      reach: function () { return serviceOf(function (page) { return page.hostApi.service("AgentReach"); }) },
      ensureGroup: function (group: string) {
        var loader = serviceOf<{ load?: (g: string) => Promise<unknown> }>(function (page) {
          return page.hostApi.service("deferredBoot");
        });
        if (loader && typeof loader.load === "function") return loader.load(group);
        return Promise.resolve();
      },
    },
  };
}

/** `getElementById` narrowed by the real tag type: a missing or wrong-tag element reads as
 *  "absent" instead of throwing on the first property read. */
export function asSelect(el: HTMLElement | null): HTMLSelectElement | null {
  return el instanceof HTMLSelectElement ? el : null;
}

export function asButton(el: HTMLElement | null): HTMLButtonElement | null {
  return el instanceof HTMLButtonElement ? el : null;
}

export function asCheckbox(el: HTMLElement | null): HTMLInputElement | null {
  return el instanceof HTMLInputElement ? el : null;
}
