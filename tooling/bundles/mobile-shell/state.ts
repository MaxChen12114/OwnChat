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
  tabs: window.hostApi.service("panelTabs").empty(),
  stageSpec: null,
  stageTabId: "",
  pageSeq: 0,
  workSeg: "all",
};
