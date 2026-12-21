/* tooling/bundles/mobile-shell/state.ts
 * ─────────────────────────────────────────────────────────────────────
 * 壳的可见状态（唯一一份）：当前页、两个覆盖层的开合、标签集合、舞台内容与序号。
 *
 * 为什么集中放一份：这些值跨模块读写（路由写当前页、控制台抽屉读它、舞台读标签集合），
 * 拆成各模块私有状态就必然要复制或同步；一份普通对象既没有事件，也没有第二个真源。
 * 只放「跨模块可见」的字段 —— 观察器、计时器、序号这类单模块私有的仍留在各自模块里。
 * ─────────────────────────────────────────────────────────────────────
 */
import type { ShellWindow, StageSpec } from "./contracts";

declare const window: ShellWindow;

export interface ShellState {
  /** 壳 DOM 是否已建（桌面态从未建壳时，还原操作全部跳过）。 */
  built: boolean;
  /** 当前页：对话 / 沙盘。控制台是覆盖层，不是第三个页。 */
  current: "chat" | "work";
  /** 控制台抽屉是否展开。 */
  consoleOpen: boolean;
  /** 状态胶囊弹层是否展开。 */
  capOpen: boolean;
  /**
   * 标签状态机（services/panel/tab-state.ts）：手机壳只保留一个前台舞台，但打开去重、
   * 关闭落到邻居这些身份规则与桌面共用。目录也只有一份 —— window.toolCatalog 是 tool.json
   * 的唯一一次解析，宿主页来自 panelTabs。
   *
   * 2026-12-16 第二刀：壳已移到 slot-registry 之后（清单第 4 项），tab-state 还在第 206 项，
   * 所以这里先放一份本地空集占位；{@link adoptPanelTabs} 在 panelTabs 出现后接管一次。
   * 占位不是第二个真源：所有读写入口都先问 {@link panelTabs}，缺席时安全 no-op。
   */
  tabs: PanelTabSet;
  /** 舞台当前内容（title/url/html/text/mode）；null = 舞台上没有内容。 */
  stageSpec: StageSpec | null;
  /** 舞台归哪个标签所有；空串 = 一次性的内联内容。 */
  stageTabId: string;
  /** 打开目录页时的单调序号（供 tab-state 排序 / 去重）。 */
  pageSeq: number;
  /** 沙盘当前分段：all / mount / map / image / doc。 */
  workSeg: string;
}

export const state: ShellState = {
  built: false,
  current: "chat",
  consoleOpen: false,
  capOpen: false,
  // 本地空集占位：panelTabs 还在清单第 206 项，壳在第 4 项。adoptPanelTabs() 负责晚到接管。
  tabs: { version: 0, tabs: [], activeId: "", closed: [] },
  stageSpec: null,
  stageTabId: "",
  pageSeq: 0,
  workSeg: "all",
};

/** panelTabs 的形状探针：empty/active 可调用才认（不打断言，也不用 any）。 */
function isPanelTabs(value: unknown): value is PanelTabsFacade {
  if (!value || typeof value !== "object") return false;
  return typeof Reflect.get(value, "empty") === "function" && typeof Reflect.get(value, "active") === "function";
}

/**
 * panelTabs（services/panel/tab-state.ts）的晚到真源。壳已前移到它之前，服务缺席是正常状态；
 * 每个消费点先问这里，读到 null 就安全 no-op（下一次用户动作再试）。
 */
export function panelTabs(): PanelTabsFacade | null {
  if (!window.hostApi || typeof window.hostApi.service !== "function") return null;
  const svc: unknown = window.hostApi.service("panelTabs");
  return isPanelTabs(svc) ? svc : null;
}

/** 是否已经用真实状态机替换过占位（只接管一次）。 */
let tabsAdopted = false;

/**
 * 晚到接管：panelTabs 一出现，就把本地占位换成状态机的空集。
 * @returns 本次是否刚刚接管 —— 调用方据此补一次 renderWork（目录卡片要等它才有内容）。
 */
export function adoptPanelTabs(): boolean {
  const svc = panelTabs();
  if (!svc || tabsAdopted) return false;
  tabsAdopted = true;
  state.tabs = svc.empty();
  return true;
}
