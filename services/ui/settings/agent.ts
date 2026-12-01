/**
 * Agent and developer cards: multi-agent orchestration, the local source/artifact service, agent
 * tool profile / work mode / round cap / workdir, and the generation-parameter card.
 *
 * Verbatim move of tooling/l0/wiring/settings/40-agent.js with the dependency seam replaced. The
 * bind primitives (bindToggle / bindNumber) still carry the same keys, defaults and clamps; only the
 * service handle and the DOM lookups come from `deps` now.
 * @module services/ui/settings/agent
 */
import type { El, SettingsDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The agent/dev cards' mount entries. */
export interface AgentSettings {
  mountMultiAgentCard(): void;
  mountDevToolsCard(): void;
  mountAgentToolsCard(): void;
  mountGenParamsCard(): void;
}

/**
 * Build the agent/dev cards.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @returns The card mount functions.
 */
export function createAgentSettings(deps: SettingsDeps): AgentSettings {
  const dom = deps.dom;
  const services = deps.services;

  /**
   * Multi-agent orchestration. Orchestration play and work capability are separate concerns and get
   * separate cards. Whether the tools register is decided by tools.js's MA_GATED triple: the sidebar
   * mode on, this card's switch on, and not a sub-agent turn.
   */
  function mountMultiAgentCard(): void {
    services.slotRegistry.declareCard({
      id: "multiAgentCard",
      slotId: "setAgentSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const SS = "flex:1;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
        const shell = services.cardShell.createCardShell({
          id: "multiAgentCard",
          title: "多智能体编排",
          // One plain text-node sentence on purpose: the bilingual engine matches whole text nodes,
          // and a sentence cut by inline tags turns into fragment keys nobody can align.
          desc: "先在侧栏打开「多智能体」模式，再按下面开关逐个放行；模式关闭时 = 单 agent，不挂任何编排工具。平级 agent = 你配置好的角色卡（各有独立上下文）；子 agent = 主 agent 现造的临时工（最小权限、任务完成即回收，不进聊天记录）。",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="maDelegate"><label for="maDelegate">主子分派（允许派子 agent 干活）</label></div></div>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="maMeeting"><label for="maMeeting">私下小会（向角色私下征询，结论不进时间线）</label></div></div>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="maInvite"><label for="maInvite">请角色上台（角色可直接在时间线回答）</label></div></div>'
            + '<div class="rowline" style="align-items:center;gap:8px;flex-wrap:wrap;"><label style="font-size:12px;color:var(--muted);min-width:52px;">小会</label>'
            + '<input id="maMeetMax" type="number" min="1" max="6" step="1" style="' + SS + 'max-width:76px;" title="每次小会最多几位角色（每位都是一次独立计费调用）"> <span style="font-size:11px;color:var(--muted);">人数上限</span>'
            + '<input id="maMeetRounds" type="number" min="1" max="2" step="1" style="' + SS + 'max-width:76px;" title="2 = 第二轮参与者能看到彼此答案、互相补充或反驳（成本约翻倍）"> <span style="font-size:11px;color:var(--muted);">轮数</span>'
            + '<input id="maCtxMsgs" type="number" min="0" max="400" step="10" style="' + SS + 'max-width:88px;" title="每位角色带多少条自己的上下文（0 = 全带；条数越多越贵）"> <span style="font-size:11px;color:var(--muted);">上下文条数</span></div>',
          tip: "成本提示：小会里每位角色都是一次独立计费调用，轮数 2 约等于翻倍；子 agent 继承最小权限，不碰你的数据与时间线。",
        });
        const card = dom.of(shell.card);
        host.appendChild(card);

        // Six keys with their defaults and clamps live in services/ui/settings-multi-agent.ts, the
        // same source peer-calls.cfg() reads. A missing service falls back to localStorage.
        const ma = services.settingsMultiAgent;
        // A switch is "on unless explicitly 0", so existing users do not have to visit this card.
        function swBind(sel: string, key: string) {
          return services.bindEl.bindToggle(card, sel, {
            key: key,
            read: ma ? function () { return ma.readSwitch(key); } : null,
            write: ma ? function (on: boolean) { ma.writeSwitch(key, on); } : null,
            fallbackGet: function () {
              try {
                const v = localStorage.getItem(key);
                return v == null ? true : v === "1";
              } catch (e) {
                return true;
              }
            },
            fallbackSet: function (on: boolean) {
              try {
                localStorage.setItem(key, on ? "1" : "0");
              } catch (e) { swallow("ui.settings.agent", e); }
            },
            onChange: null,
          });
        }
        swBind("#maDelegate", "cfw_ma_delegate_v1");
        swBind("#maMeeting", "cfw_ma_meeting_v1");
        swBind("#maInvite", "cfw_ma_invite_v1");
        function capBind(sel: string, key: string, def: number, lo: number, hi: number) {
          return services.bindEl.bindNumber(card, sel, {
            key: key,
            min: lo,
            max: hi,
            default: def,
            parse: null,
            read: ma ? function () { return ma.readCap(key, def, lo, hi); } : null,
            write: ma ? function (raw: string) { return ma.writeCap(key, raw, def, lo, hi); } : null,
            fallbackGet: function () {
              try {
                return localStorage.getItem(key);
              } catch (e) {
                return null;
              }
            },
            fallbackSet: function (text: string) {
              try {
                localStorage.setItem(key, text);
              } catch (e) { swallow("ui.settings.agent", e); }
            },
            onChange: null,
          });
        }
        capBind("#maMeetMax", "cfw_ma_meeting_max_v1", 3, 1, 6);
        capBind("#maMeetRounds", "cfw_ma_meeting_rounds_v1", 1, 1, 2);
        capBind("#maCtxMsgs", "cfw_ma_ctx_msgs_v1", 60, 0, 400);
        return card;
      },
    });
  }

  /**
   * Developer tools card: the local read-only source/artifact service for the agent's list_source /
   * search_source / read_source / list_artifacts / read_artifact tools. The service binds
   * 127.0.0.1 only and uploads nothing.
   */
  function mountDevToolsCard(): void {
    services.slotRegistry.declareCard({
      id: "sourceToolsCard",
      slotId: "setCostSlot",
      build: function (slot) {
        const host = dom.of(slot);
        // The card id is sourceToolsCard: the old id collided with dev.js's developer-tools card
        // (same id silently swallows one card), and the local SS fixes an undefined reference.
        const SS = "flex:1;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
        const shell = services.cardShell.createCardShell({
          id: "sourceToolsCard",
          title: "开发工具 · 源码/产物检索",
          desc: '给 agent 的 <code>list_source / search_source / read_source / list_artifacts / read_artifact</code> 提供本地只读服务。先在本机运行：<code>node tooling/scripts/dev/source-server.mjs --root .</code>（可选 <code>--artifacts 目录</code>）。服务只绑 127.0.0.1，不上传数据。',
          extra: '<div class="rowline" style="align-items:center;gap:10px;"><label style="font-size:12px;color:var(--muted);min-width:72px;">源码服务</label><input id="devSrcUrl" type="text" placeholder="' + services.endpoints.defaultBase("source") + '" style="' + SS + '"></div>'
            + '<div class="rowline" style="align-items:center;gap:10px;margin-top:8px;"><label style="font-size:12px;color:var(--muted);min-width:72px;">产物 URL</label><input id="devArtUrl" type="text" placeholder="' + services.endpoints.defaultBase("artifacts") + '" style="' + SS + '"></div>'
            + '<div class="rowline" style="margin-top:8px;"><div class="toggle"><input type="checkbox" id="devToolsOn"><label for="devToolsOn">启用（下次开 Agent 生效）</label></div></div>'
            + '<div class="btns" style="margin-top:6px;"><button class="smallbtn" id="devToolsTest">测试连接</button></div>'
            + '<div id="devToolsStatus" style="font-size:11px;color:var(--muted);margin-top:6px;"></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const u = dom.q(card, "#devSrcUrl"), a = dom.q(card, "#devArtUrl"), on = dom.q(card, "#devToolsOn"), st = dom.q(card, "#devToolsStatus");
        // Three-key read/write and normalization live in services/ui/settings-dev-tools.ts, the same
        // source source-tools.ts reads.
        const dst = services.settingsDevTools;
        function read(): { u: string; a: string; on: string } {
          // The service returns a boolean already normalized by hostname; the fallback keeps the
          // raw three-state string '1'/'0'/''.
          if (dst) {
            const s = dst.read();
            return { u: s.sourceUrl, a: s.artifactUrl, on: s.sourceToolsState === "" ? "" : s.sourceToolsOn ? "1" : "0" };
          }
          try {
            return { u: localStorage.getItem("cfw_source_url_v1") || "", a: localStorage.getItem("cfw_artifact_url_v1") || "", on: localStorage.getItem("cfw_source_tools_on_v1") || "" };
          } catch (e) {
            return { u: "", a: "", on: "" };
          }
        }
        function paint(): void {
          const c = read();
          u.value = c.u;
          a.value = c.a;
          on.checked = c.on === "1";
          st.textContent = c.on === "1" ? "已启用（服务未启动时工具会报不可达）。" : c.on === "0" ? "已关闭。" : "未设置：localhost 默认开、线上默认关。";
        }
        function save(): void {
          if (dst) dst.write({ sourceUrl: u.value, artifactUrl: a.value, sourceToolsOn: !!on.checked });
          else
            try {
              localStorage.setItem("cfw_source_url_v1", u.value.trim());
              localStorage.setItem("cfw_artifact_url_v1", a.value.trim());
              localStorage.setItem("cfw_source_tools_on_v1", on.checked ? "1" : "0");
            } catch (e) { swallow("ui.settings.agent", e); }
          paint();
        }
        dom.on(u, "change", save);
        dom.on(a, "change", save);
        dom.on(on, "change", save);
        dom.on(dom.q(card, "#devToolsTest"), "click", async function () {
          const url = (u.value.trim() || services.endpoints.defaultBase("source")).replace(/\/+$/, "");
          st.textContent = "测试中…";
          try {
            const r = await fetch(url + "/health", { cache: "no-store" });
            const j = await r.json();
            st.textContent = j && j.ok ? "连接成功：roots=" + (j.roots || []).join(", ") : "返回异常";
          } catch (e) {
            st.textContent = "连不上：" + String((e && e.message) || e);
          }
        });
        paint();
        return card;
      },
    });
  }

  /**
   * Agent work mode card: the release scale for agent actions, the tool profile, the round cap and
   * the local workdir. Tool gates live in services/ui/settings-agent-tools.ts, shared with
   * services/agent/registry.ts.
   */
  function mountAgentToolsCard(): void {
    services.slotRegistry.declareCard({
      id: "agentToolsCard",
      slotId: "setAgentSlot",
      build: function (slot) {
        const host = dom.of(slot);
        // Tool profile / work mode / round cap rules live in services/ui/settings-agent-tools.ts.
        const _at = services.settingsAgentTools;
        const SS = "flex:1;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
        const shell = services.cardShell.createCardShell({
          id: "agentToolsCard",
          title: "Agent 工作模式",
          desc: "决定 Agent 执行动作时的放行尺度。<b>仅本设备</b>。",
          extra: '<div class="rowline" style="align-items:center;gap:10px;"><label style="font-size:12px;color:var(--muted);min-width:42px;">模式</label><select id="agentWorkMode" style="' + SS + '">'
            + '<option value="confirm">变更前确认：有副作用的操作先问我</option>'
            + '<option value="auto">自动编辑：文件类操作直接做，其余仍问</option>'
            + '<option value="plan">计划模式：先出计划，不动手</option>'
            + '<option value="full">完全访问：不再确认</option>'
            + "</select></div>"
            + '<div id="agentWorkDesc" style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6;"></div>'
            + '<div class="rowline" style="align-items:center;gap:10px;margin-top:12px;"><label style="font-size:12px;color:var(--muted);min-width:42px;">工具</label>'
            + '<select id="agentToolsSel" style="' + SS + '"></select></div>'
            + '<div class="rowline" style="align-items:center;gap:10px;margin-top:8px;"><label style="font-size:12px;color:var(--muted);min-width:42px;">轮数</label>'
            + '<input id="agentMaxRounds" type="number" min="0" max="1000" step="1" style="' + SS + '" placeholder="不限" title="一次回复里模型最多可以「思考→调工具」多少个来回；留空/0 = 不限（实务上限 1000）">'
            + "</div>"
            + '<div id="agentRoundsDesc" style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6;">留空 = 不限；填 1~1000 可自设一次回复的最大工具轮数。改完下一次开 Agent 生效。</div>'
            // Workdir is part of this card on purpose: the index.html comment names this card as the
            // Agent category's main config, and orchestration moved to its own card so the two
            // concerns do not compete for the reader's attention.
            + '<div class="rowline" style="align-items:center;gap:10px;margin-top:12px;"><label style="font-size:12px;color:var(--muted);min-width:42px;">工作目录</label>'
            + '<input id="agentWorkdirPath" type="text" readonly style="' + SS + 'cursor:default;" placeholder="尚未设置">'
            + '<button id="agentWorkdirPick" style="padding:7px 12px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;cursor:pointer;white-space:nowrap;">选择…</button></div>'
            + '<div id="agentLocalStatus" style="font-size:11px;color:var(--muted);margin-top:6px;line-height:1.6;"></div>'
            + '<div id="agentToolsDesc" style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6;"></div>',
          tip: '文件工具(list/search/read/write/edit/delete/export)与联网工具(搜索 / 抓网页)由各自模块单独注册,<b>两档都有</b>,不受这里影响：先 search_file 定位、read_file 按行分页读(大文件不怕截断)、长文 fetch_page 可续读 —— 由模型按需灵活组合。改完<b>下一次开 Agent 生效</b>(当前正在跑的不变)。<br>轮数决定一次回复能跑多少来回:读写多个文件、多轮检索这类任务要调大;<b>现在默认不限</b>(留空即可)——只有手填了具体数,才会在中途被"已达最大轮数"截断。',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const sel = dom.q(card, "#agentToolsSel"), desc = dom.q(card, "#agentToolsDesc");
        // No tool counts in the option labels: the registry changes per release and a hard-coded
        // number only goes stale.
        domSvc.setHtml(sel, domSvc.htmlRaw('<option value="core">常用</option><option value="full">全量</option>'));
        const TXT: Record<string, string> = {
          core: "给选项 / 载技能 / 角色卡增删改 / 发图 / 好感度 / 朗读，外加多智能体编排（分派 / 小会 / 请角色上台，见「多智能体编排」卡）。文件与联网工具两档都有。",
          full: "在常用基础上再加：设定集 / 指令模块 / 换主题 / 换模型 / 改设置 / 开编辑器 / 查费用 / 生成视频故事。其中视频故事一跑就是一两小时且不能关页 —— 只建议临时开。",
        };
        function render(): void {
          if (desc) desc.textContent = TXT[sel.value] || "";
        }
        sel.value = _at.readTools();
        render();
        dom.on(sel, "change", function () {
          _at.writeTools(sel.value);
          render();
        });
        // Work mode (release scale) belongs with the tool profile and round cap in the Agent category.
        // One binding, reassigned below to the workdir input: the original var-scoped code shared
        // these two lookups, so renderWork() writes the mode description to the workdir field after
        // the workdir block runs. Kept as-is: a behavior change here would move text on screen.
        const wmEl = dom.q(card, "#agentWorkMode");
        let wdEl = dom.q(card, "#agentWorkDesc");
        const WORK_TXT: Record<string, string> = {
          confirm: "有副作用的工具(写文件、改角色卡/设定集/指令模块、改设置、换主题换模型等)执行前会弹确认,由你放行或拒绝。最安全,但会打断节奏。",
          auto: "文件类工具(写文件等)直接执行不打断;改设置/换模型这类影响全局的仍然确认。适合\"我只想让它干活、别问太多\"。",
          plan: "Agent 只做只读调查(抓网页/搜索/读文件),**不会真的动手改**;先给你一份计划,你确认后再切到别的模式执行。",
          full: "所有工具直接执行、完全不确认。快,但写错就是写错了 —— 只在你完全信任当前任务时用。",
        };
        function renderWork(): void {
          if (wdEl) wdEl.textContent = WORK_TXT[wmEl.value] || "";
        }
        if (wmEl) {
          wmEl.value = _at.readMode();
          renderWork();
          dom.on(wmEl, "change", function () {
            _at.writeMode(wmEl.value);
            renderWork();
          });
        }

        // Maximum tool rounds (used to be hard-coded 8): complex tasks were cut off mid-way.
        const roundsEl = dom.q(card, "#agentMaxRounds");
        if (roundsEl) {
          const _curR = _at.readRounds();
          roundsEl.value = _curR == null ? "" : String(_curR);
          dom.on(roundsEl, "change", function () {
            // Blank/0/invalid = unlimited → the service removes the key; a valid value is clamped
            // to 1000 and echoed back.
            const next = _at.writeRounds(roundsEl.value);
            roundsEl.value = next == null ? "" : String(next);
          });
        }

        // Local capability: workdir + node runtime status. The copy must say plainly that command
        // tools are NOT confined to the workdir — the workdir is only their cwd.
        wdEl = dom.q(card, "#agentWorkdirPath");
        const wdBtn = dom.q(card, "#agentWorkdirPick");
        const wdSt = dom.q(card, "#agentLocalStatus");
        const inv = services.tauriSvc ? services.tauriSvc.invokeOrNull() : null;
        if (!inv) {
          if (wdEl) wdEl.placeholder = "仅桌面端可用";
          if (wdBtn) {
            wdBtn.disabled = true;
            wdBtn.style.opacity = "0.5";
            wdBtn.style.cursor = "default";
          }
          if (wdSt) wdSt.textContent = "网页版没有本地文件/命令能力,这部分在桌面 App 里生效。";
        } else {
          const refreshWd = function (): void {
            inv("local_env_info")
              .then(function (i) {
                // Mobile shells also go through tauriSvc, so the real platform decides — otherwise
                // a phone shows a button that errors on every tap.
                const desktopOS = i.platform === "windows" || i.platform === "macos" || i.platform === "linux";
                if (!desktopOS) {
                  if (wdEl) wdEl.placeholder = "移动端不支持";
                  if (wdBtn) {
                    wdBtn.disabled = true;
                    wdBtn.style.opacity = "0.5";
                    wdBtn.style.cursor = "default";
                  }
                  if (wdSt) wdSt.textContent = "本地文件与命令能力仅桌面端提供;移动端 Agent 走虚拟工作区与联网工具。";
                  return;
                }
                if (wdEl) wdEl.value = i.workdir || "";
                const parts: string[] = [];
                parts.push(i.workdir ? "目录内 " + (i.entries || 0) + " 个条目。" : "未设置 —— 本地文件工具会拒绝所有操作。");
                if (i.node) {
                  parts.push(
                    i.node.ready
                      ? "Node " + (i.node.source === "system" ? "系统安装 " : "自带 ") + (i.node.version || "") + "。"
                      : "Node 未找到(不影响已安装命令的执行)。",
                  );
                }
                parts.push("文件类工具限定在此目录内;命令类只以此为起始目录,不受限。");
                if (wdSt) wdSt.textContent = parts.join(" ");
              })
              .catch(function (e) {
                // A deploy-order intermediate state exists: the front end is new, the user's exe is
                // old, and invoke answers "command not found". That is a version problem, not a
                // crash, so say something actionable.
                const msg = String((e && e.message) || e);
                const stale = /not found|not allowed|unknown command|command .* not/i.test(msg);
                if (wdSt) wdSt.textContent = stale ? "当前 App 版本还没有本地能力(需要 4.70+)。更新 App 后这里就能用。" : "读取状态失败: " + msg;
              });
          };
          refreshWd();
          if (wdBtn) {
            dom.on(wdBtn, "click", function () {
              inv("agent_workdir_pick")
                .then(function (dir) {
                  if (!dir) return null;
                  return inv("agent_workdir_set", { dir: dir });
                })
                .then(function () {
                  refreshWd();
                })
                .catch(function (e) {
                  if (wdSt) wdSt.textContent = "设置失败: " + ((e && e.message) || e);
                });
            });
          }
        }

        // Tool directory-mode row (full/directory) lives in services/ui/tool-mode-card.ts;
        // `directory` is selectable only when toolModeSvc is present, and the row shows the effective
        // mode.
        try {
          if (services.settingsToolMode && typeof services.settingsToolMode.attach === "function") services.settingsToolMode.attach(card);
        } catch (e) { swallow("ui.settings.agent", e); }
        return card;
      },
    });
  }

  /**
   * Generation parameters (temperature / max_tokens). The core rule is "blank means do not
   * interfere": an unfilled field is not sent at all, so the upstream default applies. This avoids
   * guessing a default that degrades output and avoids overriding upstream per-model tuning.
   */
  function readGenParams() {
    return services.settingsGenParams.read();
  }
  function mountGenParamsCard(): void {
    // The card carries two sibling settings-tip blocks: the first rides in `extra` verbatim (nested
    // tip, the panelToolsCard precedent), the trailing one goes through the shell's tip field.
    services.slotRegistry.declareCard({
      id: "genParamsCard",
      slotId: "setModelApiSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const inp = 'style="width:110px;padding:6px 8px;border-radius:7px;border:1px solid var(--border,#2a2a2a);background:rgba(127,127,127,.08);color:inherit;font-size:13px;"';
        const row = 'style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;"';
        const shell = services.cardShell.createCardShell({
          id: "genParamsCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h8M16 7h4M4 12h2M10 12h10M4 17h6M14 17h6"/><circle cx="14" cy="7" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="12" cy="17" r="2"/></svg>生成参数',
          desc: "微调模型的发挥风格。<b>留空 = 不干预</b>：该字段不会发给模型，由模型用自己的默认值 —— 不确定就别填。",
          extra: '<div class="rowline" ' + row + '><label for="genTemp" style="font-size:12.5px;min-width:152px;">温度（temperature）</label><input id="genTemp" type="number" min="0" max="2" step="0.1" placeholder="默认" ' + inp + '><span style="font-size:11px;color:var(--muted);">越高越有创意，越低越稳</span></div>'
            + '<div class="rowline" ' + row + '><label for="genMax" style="font-size:12.5px;min-width:152px;">最长输出（max_tokens）</label><input id="genMax" type="number" min="1" step="256" placeholder="默认" ' + inp + '><span style="font-size:11px;color:var(--muted);">写长文 / 开思考时要留足</span></div>'
            + '<div class="rowline" ' + row + '><span style="font-size:12px;color:var(--muted);">快速预设：</span><button class="smallbtn" data-genpreset="rp" type="button">角色扮演</button><button class="smallbtn" data-genpreset="write" type="button">长文写作</button><button class="smallbtn" data-genpreset="code" type="button">编程 / 工具</button><button class="smallbtn danger" data-genpreset="reset" type="button">全部恢复默认</button></div>'
            + '<div class="settings-tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6h.01"/></svg><span>留空是推荐状态。开思考时 max_tokens 会被推理内容占用，设小了会出现正文被截断或空白 —— 写长文建议 8192。温度设 0 不等于更准，长对话会明显重复；若换模型后服务商报错，回来清空或调低。</span></div>',
          tip: '<b>默认基准（"恢复默认"回到的就是这些）：</b>温度 1.0（0~2）；max_tokens 不传时 非思考 8K / 思考 64K（DeepSeek 官方文档；免费档 NIM 为 vLLM 系，温度默认同为 1.0）。注意：<b>思考模式下温度参数无效</b>，思考中的风格由模型自己决定。',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);

        const tEl = dom.q(card, "#genTemp");
        const mEl = dom.q(card, "#genMax");
        function sync(): void {
          const g = readGenParams();
          tEl.value = typeof g.temperature === "number" ? String(g.temperature) : "";
          mEl.value = typeof g.maxTokens === "number" ? String(g.maxTokens) : "";
        }
        function save(syncBack: boolean): void {
          // Clamping and "blank = remove the key" live in the service (mergeGenInputs); this card
          // hands the raw input over.
          services.settingsGenParams.applyInputs(tEl.value, mEl.value);
          if (syncBack) sync();
        }
        // input: write immediately, so clearing a field returns to "default" without waiting for
        // blur (a number input's change does not always fire on select-all-delete). The field is not
        // echoed back here, which would interrupt typing and the caret.
        // change: write again on blur and echo the normalized value, so an out-of-range entry shows
        // the value actually in effect.
        dom.on(tEl, "input", function () {
          save(false);
        });
        dom.on(mEl, "input", function () {
          save(false);
        });
        dom.on(tEl, "change", function () {
          save(true);
        });
        dom.on(mEl, "change", function () {
          save(true);
        });
        // Preset values also live in the service (GEN_PRESETS): roleplay favours creativity, long
        // writing needs output room, coding wants stability.
        dom.all(card, "[data-genpreset]").forEach(function (b) {
          dom.on(b, "click", function () {
            const k = b.dataset.genpreset;
            if (k === "reset") {
              services.settingsGenParams.reset();
              sync();
              return;
            }
            services.settingsGenParams.applyPreset(k);
            sync();
          });
        });
        sync();
        return card;
      },
    });
  }

  return {
    mountMultiAgentCard: mountMultiAgentCard,
    mountDevToolsCard: mountDevToolsCard,
    mountAgentToolsCard: mountAgentToolsCard,
    mountGenParamsCard: mountGenParamsCard,
  };
}
