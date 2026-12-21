/* tooling/bundles/mobile-shell/mobile-entry.ts
 * ─────────────────────────────────────────────────────────────────────
 * 手机壳 shell bundle 的入口与装配（真源；产物 public/bundles/mobile-shell/mobile-entry.js 由
 * `node tooling/l0/bundle.mjs --write` 生成，勿手改产物）。
 *
 * 目标：在**不改 index.html 结构、不改 app.js** 的前提下，加一层可拆卸的手机 UI，
 *      同时验证 core 架构计划里「slot registry + 节点搬家」这条路走不走通。
 *
 * 手机端只存在这一套壳：壳 CSS 由 index.html 在 <head> 静态加载并在首帧贴 shell-mobile 类，
 * bundle 只补 DOM，加载过程中不会再先画出旧手机 UI。两个面写死在页头：
 *   · 沙盘 = 内容台面（agent 挂载页 / 地图 / 图片 / 文档 + #shStage）
 *   · 控制台 = 桌面右栏的 活动 / 群聊 / 状态
 * 沙盘页不渲染控制台内容，两者不合并。底栏「控制台」是覆盖式抽屉（不切当前页），
 * 点「沙盘」才切页。
 *
 * 本文件只做装配：建壳 / 路由 / 沙盘 / 舞台 / 控制台 / 胶囊 / 面板补丁 各自住在同目录模块里，
 * 这里按依赖顺序启动，并把 window.__shell 的对外面挂出去 —— 键集合与语义是其它 bundle、
 * 控制台与调试工具的契约，改动要当作接口变更对待。
 *
 * 三条纪律：
 *   1. 插槽只经 slot() 读 —— L1b slot registry 就绪后只改这一个函数
 *   2. 跨模块只经 api() 取 —— L1a hostApi 收口 93 个 window.__* 后只改这一个函数
 *   3. 布局只搬节点、不写业务状态 —— core 不需要知道壳存在
 *
 * 开关：
 *   ?shell=mobile  桌面窗口也强制启用（调试用）
 *   ?page=work     / ?page=sandbox   直达沙盘页（work 是旧参数，保留兼容）
 *   ?page=console  / ?page=stage     打开控制台面板（stage 是旧参数，保留兼容）
 *   ?cap=1         开壳时直接展开状态胶囊（调试用）
 *
 * 接线：关键层最前段（/shared/core/slot-registry.js 之后），别处零改动。
 *       panelTabs 晚于壳加载：state.tabs 先放本地空集占位，adoptPanelTabs() 在轮询里接管一次。
 * ─────────────────────────────────────────────────────────────────────
 */
import type { StageSpec } from "./contracts";
import { api, slot, VERSION, win } from "./env";
import { apply, boot } from "./boot";
import { setCapsule, syncCapsule } from "./capsule";
import { setConsole } from "./console-drawer";
import { go } from "./nav";
import { closeStage, openStage } from "./stage";
import { state } from "./state";
import { allItems } from "./work";

boot();

/** 给其它 bundle / 控制台 / 调试工具留的入口 */
win.__shell = {
  version: VERSION,
  go: go,
  apply: apply,
  console: setConsole,
  capsule: setCapsule,
  syncCapsule: syncCapsule,
  slot: slot,
  api: api,
  /** 沙盘内容舞台：外部（agent 工具 / 调试）可直接挂一份内容进来 */
  stage: {
    open: function (spec: StageSpec) { go("work"); openStage(spec); },
    close: function () { closeStage(true); },
    state: function () { return { hasContent: !!state.stageSpec, title: state.stageSpec ? String(state.stageSpec.title || "") : "" }; },
    items: function () {
      return allItems().map(function (it) { return { id: it.id, title: it.title, kind: it.kind, url: it.url || "" }; });
    },
  },
  get page() { return state.current; },
  get consoleOpen() { return state.consoleOpen; },
  get capsuleOpen() { return state.capOpen; },
};
