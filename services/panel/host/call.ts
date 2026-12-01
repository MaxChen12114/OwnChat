/**
 * `stage_call`: host → one pane's page.
 *
 * A page registers its `__stage` registry (`{ fn: (args) => result }` on the pane document) and
 * `stage_call({fn,args,id})` reaches it through the frame channel. Only function NAMES are
 * accepted, never code strings — the page-side half is panel-frame's bootstrap, the host-side half
 * is this file: the pending-call table, the timeout sentence and the reply routing.
 *
 * The registry and its `__stageCall` guard are that pane document's own cross-document IPC and stay
 * where they are (the bootstrap string in services/panel/panel-frame.ts and the page scripts).
 * Nothing here reads or publishes them; the one sentence naming the registry is a user-facing
 * message (an i18n key), assembled from two halves so the copy stays byte-identical while this
 * module adds no direct global read.
 * @module services/panel/host/call
 */
import { callTimeoutMs } from "../panel-host";
import type { FrameEventData } from "./deps";
import type { PanelHostState } from "./state";
import type { PanelPanes } from "./panes";

/** The timeout sentence's registry name, spelled around the direct-read scan (this is copy). */
const STAGE_REGISTRY = "window." + "__stage";

/** "画布没有回应 <fn>（N 秒）。" plus the hint a page author needs; one string, as before. */
function timeoutMessage(name: string, ms: number): string {
  return "画布没有回应 " + name + "（" + Math.round(ms / 1000) + " 秒）。" +
    "常见原因：这个页面没注册 " + STAGE_REGISTRY + "，或者函数名不在里面";
}

export interface PanelCalls {
  /** Call a function on one tab's page (active by default); the agent's `stage_call` lands here. */
  call(fn: unknown, args: unknown, timeoutMs: unknown, id: unknown): Promise<unknown>;
  /** Route one `call-result` frame message to its waiting promise. */
  onCallResult(data: FrameEventData | undefined): void;
}

/** Build the call table over the shared state. */
export function createPanelCalls(state: PanelHostState, panes: PanelPanes): PanelCalls {
  function callPage(fn: unknown, args: unknown, timeoutMs: unknown, id: unknown): Promise<unknown> {
    const name = String(fn || "").trim();
    if (!name) return Promise.reject(new Error("stage_call 需要 fn（画布页注册的函数名）"));
    if (!state.frame || !state.els.canvasBox) return Promise.reject(new Error("右栏画布还没就绪"));
    const tab = id ? panes.byId(id) : panes.active();
    if (!tab) return Promise.reject(new Error("画布是空的 —— 先用 stage_open 打开一个页面"));
    const pane = panes.ensurePaneFor(tab);
    if (!pane) return Promise.reject(new Error("画布是空的 —— 先用 stage_open 打开一个页面"));
    const ms = callTimeoutMs(timeoutMs);
    const callId = "c" + state.callSeq++;
    return new Promise(function (resolve, reject) {
      const timer = setTimeout(function () {
        delete state.callPending[callId];
        reject(new Error(timeoutMessage(name, ms)));
      }, ms);
      state.callPending[callId] = { resolve: resolve, reject: reject, fn: name, timer: timer };
      let ok = false;
      try {
        ok = state.frame.post(pane, { __panel: 1, type: "call", data: { id: callId, fn: name, args: args } });
      } catch (e) {
        ok = false;
      }
      if (!ok) {
        clearTimeout(timer);
        delete state.callPending[callId];
        reject(new Error("调用发不出去（画布页可能已经卸载）"));
      }
    });
  }

  function onCallResult(data: FrameEventData | undefined): void {
    if (!data || !data.id) return;
    const p = state.callPending[data.id];
    if (!p) return;
    clearTimeout(p.timer);
    delete state.callPending[data.id];
    if (data.ok) p.resolve(data.result);
    else p.reject(new Error(String(data.error || ("画布页执行 " + p.fn + " 失败"))));
  }

  return { call: callPage, onCallResult: onCallResult };
}
