/**
 * The agent console's apply loop: turn kernel events into the header status, the tool timeline and
 * the inline permission cards.
 *
 * The plan itself (which event means which status, labels, the compat permission signature) stays
 * in services/ui/agent-console.ts and is imported here. This module owns the elements, the elapsed
 * clock, the pending-tool pairing, the permission promises and the two shell events; every handle
 * and timer comes from {@link AgentConsoleDeps}, so nothing is read off `window` in place.
 * @module services/ui/agent-console/console
 */
import { eventPlan, fmtMs, normalizePermissionArgs, pretty, roundLabel, writeFileInfo } from "../agent-console";
import type { AgentConsoleDeps, ConsoleEl } from "./deps";
import { CONSOLE_SVG, injectConsoleStyles } from "./styles";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** Mount options; the orchestrator passes `{ autoApprove: false }`. */
export interface AgentConsoleOptions {
  autoApprove?: boolean;
  onStop?: () => void;
}

/** One running tool step, paired with its `tool_done` / `tool_error` / `tool_denied` event. */
interface ToolStepRec {
  step: HTMLElement;
  head: HTMLElement;
  icon: HTMLElement;
  dur: HTMLElement;
  start: number;
}

/** One pending permission card, with the exits `cancelPending` has to be able to pull. */
interface PermRec {
  name: unknown;
  resolve: ((ok: boolean) => void) | null;
  done: ((ok: boolean, noteText?: string) => void) | null;
}

/** The console instance the orchestrator keeps as `agentConsoleSvc`. */
export interface AgentConsoleInstance {
  onEvent(ev: unknown): void;
  ensurePermission(a: unknown, b: unknown): Promise<boolean>;
  cancelPending(reason?: string): number;
  clear(): void;
  root: HTMLElement;
  note(text: unknown): void;
}

/** Whether a value carries at least one own key (the `args` body test). */
function hasKeys(value: unknown): boolean {
  return !!value && typeof value === "object" && !Array.isArray(value) && Object.keys(value).length > 0;
}

/** Build a console inside `container`; throws when the container does not resolve. */
export function mountAgentConsoleWithDeps(
  deps: AgentConsoleDeps,
  container: unknown,
  opts?: AgentConsoleOptions,
): AgentConsoleInstance {
  const options = opts || {};
  const autoApprove = !!options.autoApprove;
  const onStop = options.onStop;
  const root = typeof container === "string" ? deps.dom.q(container) : deps.dom.of(container);
  if (!root) throw new Error("[agent-console] 容器不存在");
  injectConsoleStyles(deps.dom);
  root.classList.add("agent-console");
  domSvc.clear(root);

  /** Create one element, optionally with a class. */
  function el(tag: string, cls?: string): ConsoleEl {
    const e = deps.dom.make(tag);
    if (cls) e.className = cls;
    return e;
  }

  // ① 顶部状态头
  const header = el("div", "ac-header");
  const dot = el("span", "ac-dot");
  const statusLabel = el("span", "ac-status-label");
  const time = el("span", "ac-time");
  header.append(dot, statusLabel, time);
  if (typeof onStop === "function") {
    const stopBtn = el("button", "ac-stop");
    stopBtn.setAttribute("type", "button");
    stopBtn.textContent = deps.t("agentConsole.stop");
    stopBtn.onclick = () => {
      // 2026-10-08: 停止必须先解掉未决的「等待放行」卡 —— 否则内核循环挂在那个 Promise 上，
      // 怎么 abort 都收不了尾（这就是"停止后输入框发不出消息"的锁）。
      cancelPending(deps.t("agentConsole.interrupted"));
      try {
        onStop();
      } catch (e) {
        // the caller's stop path must not leave the button half-wired
      }
      stopBtn.disabled = true;
      setStatus("warn", deps.t("agentConsole.stopRequested"));
      stopClock();
    };
    header.append(stopBtn);
  }
  root.append(header);

  // ② 步骤时间线
  const timeline = el("div", "ac-timeline");
  root.append(timeline);

  let depth = 0;
  let round = 0;
  let startTs = 0;
  let clockTimer = 0;
  const pending = new Map<string, ToolStepRec[]>();
  // 2026-10-08: 未决的「等待放行」卡集合 —— 每张卡的 resolve 都必须可被外部解掉
  // （停止/重试/删除/清空），否则 agent 循环会永远等在那里。见 cancelPending。
  const pendingPerms = new Set<PermRec>();

  setStatus("idle", deps.t("agentConsole.idle"));

  function setStatus(kind: string, label: string): void {
    dot.className = "ac-dot ac-dot--" + kind;
    statusLabel.textContent = label;
  }
  function startClock(): void {
    if (startTs) return;
    startTs = deps.win.now();
    updateClock();
    clockTimer = deps.win.setInterval(updateClock, 1000);
  }
  function stopClock(): void {
    if (clockTimer) {
      deps.win.clearInterval(clockTimer);
      clockTimer = 0;
    }
  }
  function updateClock(): void {
    if (!startTs) return;
    const s = Math.floor((deps.win.now() - startTs) / 1000);
    time.textContent = Math.floor(s / 60) + ":" + String(s % 60).padStart(2, "0");
  }
  function scrollIntoView(): void {
    const last = timeline.lastElementChild;
    if (last && last.scrollIntoView) last.scrollIntoView({ block: "nearest" });
  }

  function addRound(n: number): void {
    const r = el("div", "ac-round");
    r.textContent = roundLabel(n);
    timeline.append(r);
    scrollIntoView();
  }

  function addToolStep(name: string, args: unknown): ToolStepRec {
    const step = el("div", "ac-step ac-step--running");
    const head = el("div", "ac-step__head");
    const icon = el("span", "ac-step__icon");
    domSvc.setHtml(icon, CONSOLE_SVG.spin());
    const nm = el("span", "ac-step__name");
    nm.textContent = name || deps.t("agentConsole.tool");
    const dur = el("span", "ac-step__dur");
    dur.textContent = deps.t("agentConsole.running");
    head.append(icon, nm, dur);

    // write_file：专用文件卡（文件名显眼 + 内容可展开）
    if (name === "write_file" && args) {
      const info = writeFileInfo(args);
      const fp = info.path;
      const content = info.content;
      nm.textContent = fp; // 文件名替代工具名
      const caret = el("span", "ac-step__caret");
      domSvc.setHtml(caret, CONSOLE_SVG.caret());
      head.append(caret);
      step.classList.add("ac-step--has-body");
      const body = el("div", "ac-step__body");
      const pre = deps.dom.make("pre");
      pre.style.cssText = "max-height:320px;overflow:auto;";
      pre.textContent = content || deps.t("agentConsole.noContent");
      body.append(pre);
      step.append(head, body);
      head.onclick = () => step.classList.toggle("is-open");
    } else {
      const hasBody = hasKeys(args);
      if (hasBody) {
        const caret = el("span", "ac-step__caret");
        domSvc.setHtml(caret, CONSOLE_SVG.caret());
        head.append(caret);
        step.classList.add("ac-step--has-body");
        const body = el("div", "ac-step__body");
        const pre = deps.dom.make("pre");
        pre.textContent = pretty(args);
        body.append(pre);
        step.append(head, body);
        head.onclick = () => step.classList.toggle("is-open");
      } else {
        step.append(head);
      }
    }
    timeline.append(step);
    scrollIntoView();
    const rec: ToolStepRec = { step: step, head: head, icon: icon, dur: dur, start: deps.win.now() };
    if (!pending.has(name)) pending.set(name, []);
    const queue = pending.get(name);
    if (queue) queue.push(rec);
    return rec;
  }

  function finishToolStep(name: string, status: string, errMsg: unknown): void {
    const arr = pending.get(name);
    const rec = arr && arr.shift();
    if (!rec) return;
    const ms = deps.win.now() - rec.start;
    rec.step.classList.remove("ac-step--running");
    rec.step.classList.add("ac-step--" + status);
    domSvc.setHtml(rec.icon, status === "done" ? CONSOLE_SVG.check() : status === "error" ? CONSOLE_SVG.cross() : CONSOLE_SVG.denied());
    rec.dur.textContent = status === "denied" ? deps.t("agentConsole.denied") : fmtMs(ms);
    if (status === "error" && errMsg) {
      let body = rec.step.querySelector(".ac-step__body");
      const bodyEl = deps.dom.of(body);
      if (!bodyEl) {
        rec.step.classList.add("ac-step--has-body");
        if (!rec.head.querySelector(".ac-step__caret")) {
          const caret = el("span", "ac-step__caret");
          domSvc.setHtml(caret, CONSOLE_SVG.caret());
          rec.head.append(caret);
        }
        body = el("div", "ac-step__body");
        rec.step.append(body);
        rec.head.onclick = () => rec.step.classList.toggle("is-open");
      }
      const pre = deps.dom.make("pre");
      pre.className = "ac-step__err";
      pre.textContent = String(errMsg);
      deps.dom.of(body)?.append(pre);
      rec.step.classList.add("is-open");
    }
    scrollIntoView();
  }

  function addSubagent(label: string): void {
    const s = el("div", "ac-sub");
    s.style.marginLeft = depth * 12 + "px";
    const ic = el("span", "ac-sub__icon");
    domSvc.setHtml(ic, CONSOLE_SVG.sub());
    const t = el("span");
    t.textContent = " " + label;
    s.append(ic, t);
    timeline.append(s);
    scrollIntoView();
  }

  function onEvent(ev: unknown): void {
    const plan = eventPlan(ev);
    if (!plan) return;
    if (plan.startClock) startClock();
    if (plan.round) {
      round = plan.round;
      addRound(round);
    }
    if (plan.status) setStatus(plan.status.kind, plan.status.label);
    if (plan.tool) {
      if (plan.tool.phase === "run") addToolStep(plan.tool.name, plan.tool.args);
      else finishToolStep(plan.tool.name, plan.tool.phase, plan.tool.message);
    }
    if (plan.subagent) {
      if (plan.subagent.starting) depth++;
      addSubagent(plan.subagent.label);
      if (!plan.subagent.starting) depth = Math.max(0, depth - 1);
    }
    if (plan.stopClock) stopClock();
  }

  // 2026-11-15 修（手机端「放行弹窗选完不消失」）：
  //   放行卡以前是「决策后把按钮换成一行灰字、卡片永久留在时间线」，手机端又为了让人
  //   看见卡片会自动顶起控制台，却没有任何收起逻辑 —— 于是点完「放行/拒绝」后那个
  //   「弹窗」还杵在屏幕上。现在两件事一起收：
  //     ① 卡片给出短暂结果反馈后淡出移除（审计痕迹仍在状态条 + agent-steps 的步骤块）；
  //     ② 只对「由待放行请求自动顶起」的视图自动收起，用户自己打开的不动。
  //   ③ 手机壳不直接读壳的全局对象（会引入类型逃逸）：改用两个自定义事件，
  //      「谁顶起面板谁收起」由壳自己记账，跨模块只走显式契约。
  let autoSurface: { kind: string; prev: HTMLElement | null } | null = null;

  function inShell(): boolean {
    return deps.dom.rootHasClass("shell-mobile");
  }

  // 权限卡只进右栏「活动」。手机壳把整块右栏搬进控制台，事件负责开抽屉；
  // 桌面直接切到活动 tab。旧手机底部 Agent 面板已随旧手机 UI 一起删除。
  function surfacePending(): void {
    try {
      if (inShell()) {
        deps.dom.dispatch("cfw:perm-pending");
        return;
      }
      const act = deps.dom.q("#rightSidebar .rs-tab.active");
      const rsTab = deps.dom.q('#rightSidebar .rs-tab[data-rs-tab="fishbowl"]');
      if (rsTab && !rsTab.classList.contains("active")) {
        if (!autoSurface) autoSurface = { kind: "desktop", prev: act };
        rsTab.click();
      }
    } catch (e) {
      // the shell may still be assembling; a missing tab only skips the auto-reveal
    }
  }

  /** 决策完毕、且没有其它待决卡时，收起这次自动顶起的视图 */
  function dismissSurface(): void {
    if (pendingPerms.size > 0) return; // 还有卡等人点，别把面板抽走
    try {
      deps.dom.dispatch("cfw:perm-resolved");
    } catch (e) {
      // event dispatch is best-effort
    }
    const s = autoSurface;
    autoSurface = null;
    if (!s) return;
    try {
      if (s.kind === "desktop") {
        const act = deps.dom.q("#rightSidebar .rs-tab.active");
        // 只在我们仍停在「活动」栏时还原；用户中途手动切走就不打扰
        if (s.prev && s.prev.isConnected && act && act.getAttribute("data-rs-tab") === "fishbowl" && act !== s.prev) s.prev.click();
      }
    } catch (e) {
      // restore is cosmetic
    }
  }

  /** 卡片给一瞬结果反馈后淡出移除；不写业务状态，审计由状态条/步骤块负责 */
  function retireCard(card: HTMLElement, holdMs: number): void {
    deps.win.setTimeout(function () {
      if (!card.isConnected) return;
      card.classList.add("is-leaving");
      deps.win.setTimeout(function () {
        if (card.isConnected) card.remove();
      }, 180);
    }, holdMs);
  }

  /** 解掉所有未决的「等待放行」卡（resolve(false) = 按拒绝处理，内核据此继续收尾）。
   *  @returns 解掉的卡片数 */
  function cancelPending(reason?: string): number {
    if (!pendingPerms.size) return 0;
    const n = pendingPerms.size;
    const all = Array.from(pendingPerms);
    for (let i = 0; i < all.length; i++) {
      const rec = all[i];
      try {
        if (rec.done) rec.done(false, reason || deps.t("agentConsole.interrupted"));
      } catch (e) {
        // a card that already retired must not block the rest
      }
      try {
        if (pendingPerms.has(rec) && rec.resolve) rec.resolve(false);
      } catch (e) {
        // same: one broken exit cannot strand the others
      }
    }
    pendingPerms.clear();
    return n;
  }

  // 修复：kernel 以 (name, args) 两个位置参数调用；兼容旧的 ({name,args}) 单对象签名
  function ensurePermission(a: unknown, b: unknown): Promise<boolean> {
    const perm = normalizePermissionArgs(a, b);
    const name = perm.name;
    const args = perm.args;
    setStatus("perm", deps.t("agentConsole.waitingPerm", { name: String(name) }));
    if (autoApprove) {
      addPermCard(name, args, null, true);
      return Promise.resolve(true);
    }
    return new Promise<boolean>(function (resolve) {
      // 2026-10-08: 登记这张卡的出口 —— 旧版这个 Promise 只能靠用户点「放行/拒绝」，
      // 没有任何取消路径；加上内核的取消竞速（agent-kernel.js raceWithAbort）后，
      // 停止/重试/删除会先 cancelPending 把它解成"拒绝"，循环才能收尾。
      const rec: PermRec = { name: name, resolve: null, done: null };
      rec.resolve = (ok: boolean) => {
        pendingPerms.delete(rec);
        resolve(ok);
      };
      pendingPerms.add(rec);
      addPermCard(name, args, rec.resolve, false, rec);
    });
  }

  function addPermCard(
    name: unknown,
    args: unknown,
    resolve: ((ok: boolean) => void) | null,
    auto: boolean,
    rec?: PermRec,
  ): void {
    const card = el("div", "ac-perm");
    const title = el("div", "ac-perm__title");
    title.textContent = deps.t("agentConsole.permTitle", { name: String(name) });
    card.append(title);
    if (hasKeys(args)) {
      const pre = deps.dom.make("pre");
      pre.className = "ac-perm__args";
      pre.textContent = pretty(args);
      card.append(pre);
    }
    if (auto) {
      const note = el("div", "ac-perm__note");
      note.textContent = deps.t("agentConsole.autoApproved");
      card.append(note);
      card.classList.add("is-resolved");
      timeline.append(card);
      scrollIntoView();
      retireCard(card, 900);
      return;
    }
    const btns = el("div", "ac-perm__btns");
    const no = deps.dom.make("button");
    no.className = "ac-perm__no";
    no.setAttribute("type", "button");
    no.textContent = deps.t("agentConsole.reject");
    const yes = deps.dom.make("button");
    yes.className = "ac-perm__yes";
    yes.setAttribute("type", "button");
    yes.textContent = deps.t("agentConsole.approve");
    btns.append(no, yes);
    card.append(btns);
    timeline.append(card);
    scrollIntoView();
    let resolved = false;
    const done = (ok: boolean, noteText?: string): void => {
      if (resolved) return; // 连点两下 / cancelPending 与点击竞速，只结算一次
      resolved = true;
      card.classList.add("is-resolved");
      btns.remove();
      const note = el("div", "ac-perm__note");
      note.textContent = noteText || (ok ? deps.t("agentConsole.approved") : deps.t("agentConsole.rejected"));
      card.append(note);
      setStatus(ok ? "thinking" : "warn", ok ? deps.t("agentConsole.approvedContinue") : noteText || deps.t("agentConsole.rejectedAction"));
      if (resolve) resolve(ok);
      // 选完即走：结果只留一瞬，卡片与自动顶起的面板一起收掉（手机端不再有「弹窗赖着不走」）
      retireCard(card, 420);
      dismissSurface();
    };
    yes.onclick = () => done(true);
    no.onclick = () => done(false);
    if (rec) rec.done = done; // 供 cancelPending 解卡（文案走 noteText）
    // 把面板顶到用户眼前，再滚到这张卡（面板刚展开时布局还没稳，延一帧再滚）
    surfacePending();
    deps.win.setTimeout(function () {
      try {
        card.scrollIntoView({ block: "nearest" });
      } catch (e) {
        // detached card: nothing to scroll
      }
    }, 150);
  }

  function clear(): void {
    // 清空面板前先解掉未决卡：否则循环还挂在那张卡的 Promise 上，而卡已经从 DOM 里消失
    cancelPending(deps.t("agentConsole.interruptedClear"));
    autoSurface = null;
    domSvc.clear(timeline);
    pending.clear();
    depth = 0;
    round = 0;
    stopClock();
    startTs = 0;
    time.textContent = "";
    setStatus("idle", deps.t("agentConsole.idle"));
  }

  // 2026-11-11: 时间线备注（用户插话/停手等非内核事件的可视标记）
  function note(text: unknown): void {
    try {
      const card = el("div", "ac-note");
      card.textContent = String(text || "");
      timeline.append(card);
      scrollIntoView();
    } catch (e) {
      // a note is decoration; never let it break the caller
    }
  }

  return { onEvent: onEvent, ensurePermission: ensurePermission, cancelPending: cancelPending, clear: clear, root: root, note: note };
}

/** The function the adapter publishes as `globalThis.mountAgentConsole`. */
export type AgentConsoleMounter = (container: unknown, opts?: AgentConsoleOptions) => AgentConsoleInstance;

/**
 * Bind one dependency object into the frozen mount entry.
 * @param deps - document and timer ports resolved by the adapter.
 * @returns `mountAgentConsole`'s implementation.
 */
export function createAgentConsoleMounter(deps: AgentConsoleDeps): AgentConsoleMounter {
  return function (container: unknown, opts?: AgentConsoleOptions): AgentConsoleInstance {
    return mountAgentConsoleWithDeps(deps, container, opts);
  };
}
