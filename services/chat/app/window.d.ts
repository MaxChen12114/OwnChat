/**
 * Window augmentation for the chat engine's dependency adapter.
 *
 * These are the frozen globals the engine reads; `deps.ts` resolves them through getters and no
 * other file in `services/chat/app/` may touch `window`. The declarations describe the shape each
 * boot script actually mounts (a few are `create` bridges rather than the raw service module, which
 * is why some entries are narrowed by hand).
 */
import type {
  AgentConsoleSvc,
  AgentStepsSvc,
  AmbientTagsSvc,
  AttachSvc,
  ByoProviderSvc,
  ChatRealtimeSvc,
  ConvLifecycleFactory,
  ConvStoreFactory,
  ConvSummarySvc,
  FishbowlSvc,
  GallerySvc,
  HostApi,
  ImageChatTextSvc,
  MessageListSvc,
  MobileShellSvc,
  PacingSvc,
  ProvidersSvc,
  SessionStoreFactory,
  SyncSvc,
  ToolModeSvc,
  WorkspaceSvc,
} from "./deps";

declare global {
  interface Window {
    textFormatSvc: ReturnType<typeof import("../text-format").createTextFormat>;
    __markdown: ReturnType<typeof import("../markdown").createMarkdown>;
    __convLifecycle: ConvLifecycleFactory;
    __sessionStore: SessionStoreFactory;
    __convStore: ConvStoreFactory;
    __mobileShell: { create(host: Record<string, unknown>): MobileShellSvc };
    __pacing: { create(host: Record<string, unknown>): PacingSvc };
    __composer: { create(host: Record<string, unknown>): import("./deps").ComposerSvc };
    __messageList: { create(host: Record<string, unknown>): MessageListSvc };
    attachSvc: AttachSvc;
    __modelCatalog: import("./deps").ModelCatalogFactory;
    __promptProfile: import("./deps").PromptProfileFactory;
    __appMode: import("./deps").AppModeFactory;
    __thinkControl: { create(host: Record<string, unknown>): import("./deps").ThinkControlSvc };
    __channelMode: { create(host: Record<string, unknown>): import("./deps").ChannelModeSvc };
    __agentRegistry: ReturnType<typeof import("../../agent/registry").createAgentRegistry>;
    systemPromptsSvc: import("./deps").SystemPromptsSvc;
    modelCaps: typeof import("../model-caps");
    chatCompactSvc: {
      create(host: {
        context?: {
          compactConfig(): unknown;
          shouldCompact(length: unknown, trigger: unknown): unknown;
          planCompact(session: unknown, keep: unknown): unknown;
          readSummary(payload: unknown): unknown;
        };
        historyEnabled?(): unknown;
        request?(body: unknown): Promise<unknown>;
        applySummary?(text: string): void;
        renderChip?(): void;
        busy?(on: boolean): void;
        warn?(message: string, error: unknown): void;
      }): ReturnType<typeof import("../compact").createCompactor>;
    };
    groupChatSvc: typeof import("../../conv/group-chat");
    autoRelaySvc: typeof import("../../conv/auto-relay");
    __peerCalls: { v?: number; create(caps: Record<string, unknown>): ReturnType<typeof import("../../agent/peer-calls").createPeerCalls> };
    __peerActions: { v?: number; create(ports: Record<string, unknown>): ReturnType<typeof import("../../agent/peer-actions").createPeerActions> };
    turnPlanSvc: typeof import("../turn-plan") & { v?: number };
    turnEventsSvc: {
      v?: number;
      create: typeof import("../turn-events").createTurnRecorder;
      validateTraceEvent: typeof import("../turn-events").validateTraceEvent;
      traceEventOf: typeof import("../turn-events").traceEventOf;
      sessionInputOf: typeof import("../turn-events").sessionInputOf;
      TRACE_TYPES: typeof import("../turn-events").TRACE_TYPES;
    };
    __request: import("./deps").RequestSvc & { v?: number; summarizeBody(body: unknown): Promise<unknown> };
    __retry: typeof import("../retry") & { v?: number };
    __agentTurn: import("./deps").AgentTurnSvc;
    __agentSteps: AgentStepsSvc;
    agentConsoleSvc: AgentConsoleSvc | null;
    __chatEvents: typeof import("../../sync/chat-events");
    __charMemory: ReturnType<typeof import("../../memory/char-memory").createCharMemory>;
    __convAutoname: ReturnType<typeof import("../../conv/autoname").createAutoname>;
    chatImageTextSvc: ImageChatTextSvc & import("../../image/chat-text/product").ChatImageTextApi;
    chatStreamSvc: import("../../data/chat-stream").ChatStreamApi;
    __ambientTags: AmbientTagsSvc;
    __usageStats: typeof import("../../usage/stats");
    __agentWorkspace: WorkspaceSvc;
    __gallery: GallerySvc;
    multiSvc: ReturnType<typeof import("../../scene/multi-agent").createScene> | null;
    fishbowlSvc: FishbowlSvc | null;
    __topbarCost: import("./deps").TopbarCostSvc | null;
    sessionEventsSvc: ReturnType<typeof import("../../session/events").createSessionEvents>;
    convSummarySvc: ConvSummarySvc;
    /** tooling/l0/wiring/tool-mode.ts publishes the policy module's two entry points; readers use
     *  the ToolModeSvc subset (readToolMode) and the turn runtime calls createToolModeRuntime. */
    toolModeSvc:
      | (ToolModeSvc & {
          v?: number;
          readToolMode: typeof import("../../policy/tool-mode").readToolMode;
          createToolModeRuntime: typeof import("../../policy/tool-mode").createToolModeRuntime;
        })
      | null;
    turnRuntimeSvc: { v?: number; create(host?: Record<string, unknown>): import("../../agent/turn-runtime").TurnRuntimeApi };
    hostApi: HostApi | null;
    OwnChatTools: import("../../tools/agent/tools").ToolsBundle;
    endsInToolExchange: ((session: unknown) => boolean) | null;
    __navHideReset: (() => void) | null;
    __agentVisionOn: boolean;
    __agentImageBubble: ((url: unknown, meta: Record<string, unknown>, ctx: unknown) => void) | null;
    __pcAppendImageError: string;
    __scrollTouchUntil?: number;
    __sessionTruncateTo?: (n: number) => void;
    __sessionDeleteAt?: (start: number, count: number) => void;
    __updateSendBtnState?: () => void;
    __resetSending?: () => void;
    __stopCurrent?: () => void;
    __agentPushImage?: (dataUrl: string, meta: Record<string, unknown>, ctx: unknown) => boolean;
    __pcAppendImage?: (meta: Record<string, unknown>, ctx: unknown) => boolean;
    __abortCurrent?: (discardPartial?: boolean) => void;
  }
}

export {};
