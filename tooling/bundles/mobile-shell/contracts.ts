/* tooling/bundles/mobile-shell/contracts.ts
 * ─────────────────────────────────────────────────────────────────────
 * 壳的形态契约（只在构建期存在）。
 *
 * 本文件没有任何运行期语句：`export type` / `interface` 都是可擦除语法，esbuild 打完只剩空的
 * 模块壳。把它们单独放一份，是为了让每个实现模块 import 到同一份形状，而不是各写一份子集。
 *
 * `ShellWindow` 是壳真正读到的 window 成员 —— 用 `declare const window` 在模块内局部遮蔽全局，
 * 收窄成一份显式端口；不用 any / as / 抑制注释，也不往共享 d.ts 里塞只在壳里成立的声明。
 * 运行期窗口对象仍是全局 window（见 env.ts）。
 * ─────────────────────────────────────────────────────────────────────
 */

/** 底栏与 ?page 认识的所有页面名；stage / console 是旧别名，一律落到控制台。 */
export type ShellPage = "chat" | "work" | "sandbox" | "stage" | "console";

/** 舞台当前内容：与 services/panel/tab-state.ts 的 contentOf 输出同形（可缺省字段）。 */
export interface StageSpec {
  title?: string;
  mode?: string;
  url?: string;
  html?: string;
  text?: string;
}

/** 沙盘卡片模型（已开标签 / 目录页的合并视图）。 */
export interface ShellItem {
  id: string;
  title: string;
  sub: string;
  kind: string;
  url: string;
}

/** stage_call 的应答信封（call-result），从跨文档消息里收窄出来。 */
export interface StageCallReply {
  ok: boolean;
  result: unknown;
  error: string;
}

/** __panel 的壳内端口：只声明壳自己调用/替换的成员（v 是契约版本闸）。 */
export interface PanelOpenSpec {
  pageId?: string;
  title?: string;
  url?: string;
  html?: string;
  text?: string;
  mode?: string;
}

export interface PanelApi {
  v: number;
  open(spec?: PanelOpenSpec): unknown;
  openPage(id: string): unknown;
  expand(): unknown;
  close(id?: string): unknown;
  state(): unknown;
  view(name: string): unknown;
  tools(): unknown;
  call(fn: string, args?: unknown, timeoutMs?: unknown, id?: string): Promise<unknown>;
  /** 桌面宿主的面可能还有别的成员；patchPanel 只替换上面这组，unpatchPanel 按原键还原。 */
  [key: string]: unknown;
}

/** window.__shell 对外面（其它 bundle / 控制台 / 调试用）。 */
export interface ShellStageApi {
  open(spec: StageSpec): void;
  close(): void;
  state(): { hasContent: boolean; title: string };
  items(): { id: string; title: string; kind: string; url: string }[];
}

export interface ShellApi {
  version: string;
  go(page: ShellPage): void;
  apply(): void;
  console(open: boolean): void;
  capsule(open: boolean): void;
  syncCapsule(): void;
  slot(name: string): HTMLElement | null;
  api(name: string): unknown;
  stage: ShellStageApi;
  readonly page: ShellPage;
  readonly consoleOpen: boolean;
  readonly capsuleOpen: boolean;
}

/**
 * 壳读到的 window 成员：全局 facade（panelTabs / toolCatalog / sandboxViews）来自
 * tooling/typecheck/globals.d.ts，这里只补未声明的旧桥。
 */
export type ShellWindow = Window & {
  /** L1a 之前的宿主桥；壳的 api() 先读它再退到 __<name>。 */
  __host?: Record<string, unknown>;
  /** panel-host 发布的画布契约（壳只在手机态补它的缺口）。 */
  __panel?: PanelApi;
  /** L1b 插槽解析表（slot-registry 产物发布）。 */
  slotRegistry?: { get(name: string): unknown };
  /** 壳对外入口（mobile-entry.ts 末尾赋值）。 */
  __shell?: ShellApi;
  /** 旧桥兜底：window['__' + name] 按名字取全局。 */
  [key: string]: unknown;
};
