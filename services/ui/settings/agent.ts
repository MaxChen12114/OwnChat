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
import { endpointText } from "./deps";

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
    deps.copyReady(mountMultiAgentCardNow);
  }

  function mountMultiAgentCardNow(): void {
    services.slotRegistry.declareCard({
      id: "multiAgentCard",
      slotId: "setAgentSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const SS = "flex:1;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
        const shell = services.cardShell.createCardShell({
          id: "multiAgentCard",
          title: "多智能体编排",
          desc: deps.t("settings.agent.multiAgent.desc"),
          tip: deps.t("settings.agent.multiAgent.tip"),
          // One plain text-node sentence on purpose: the bilingual engine matches whole text nodes,
          // and a sentence cut by inline tags turns into fragment keys nobody can align. The catalog
          // message is plain text for the same reason.
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="maDelegate"><label for="maDelegate">' + deps.t("settings.agent.multiAgent.delegate") + '</label></div></div>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="maMeeting"><label for="maMeeting">' + deps.t("settings.agent.multiAgent.meeting") + '</label></div></div>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="maInvite"><label for="maInvite">' + deps.t("settings.agent.multiAgent.invite") + '</label></div></div>'
            + '<div class="rowline row-inline"><label style="font-size:12px;color:var(--muted);min-width:52px;">' + deps.t("settings.agent.multiAgent.meetingGroup") + '</label>'
            + '<input id="maMeetMax" type="number" min="1" max="6" step="1" style="' + SS + 'max-width:76px;" title="' + deps.t("settings.agent.multiAgent.meetMaxTitle") + '"> <span style="font-size:11px;color:var(--muted);">' + deps.t("settings.agent.multiAgent.meetMaxLabel") + '</span>'
            + '<input id="maMeetRounds" type="number" min="1" max="2" step="1" style="' + SS + 'max-width:76px;" title="' + deps.t("settings.agent.multiAgent.meetRoundsTitle") + '"> <span style="font-size:11px;color:var(--muted);">' + deps.t("settings.agent.multiAgent.meetRoundsLabel") + '</span>'
            + '<input id="maCtxMsgs" type="number" min="0" max="400" step="10" style="' + SS + 'max-width:88px;" title="' + deps.t("settings.agent.multiAgent.ctxTitle") + '"> <span style="font-size:11px;color:var(--muted);">' + deps.t("settings.agent.multiAgent.ctxLabel") + '</span></div>',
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
    deps.copyReady(mountDevToolsCardNow);
  }

  function mountDevToolsCardNow(): void {
    services.slotRegistry.declareCard({
      id: "sourceToolsCard",
      // 2026-12-07 设置瘦身：原属「高级」分类。那一页只有这一张卡，占一个 tab 位不值得。
      // 内容是源码检索工具授权，属于账号/数据域，随「高级」一起并入「账号」。
      slotId: "setCostSlot",
      build: function (slot) {
        const host = dom.of(slot);
        // The card id is sourceToolsCard: the old id collided with dev.js's developer-tools card
        // (same id silently swallows one card), and the local SS fixes an undefined reference.
        const SS = "flex:1;padding:7px 9px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;";
        // One guarded read for both placeholders and the test button's fallback URL.
        const endpoints = endpointText(services);
        const shell = services.cardShell.createCardShell({
          id: "sourceToolsCard",
          title: "开发工具 · 源码/产物检索",
          extra: '<div class="rowline"><label style="font-size:12px;color:var(--muted);min-width:72px;">源码服务</label><input id="devSrcUrl" type="text" placeholder="' + endpoints.defaultBase("source") + '" style="' + SS + '"></div>'
            + '<div class="rowline" style="margin-top:8px;"><label style="font-size:12px;color:var(--muted);min-width:72px;">产物 URL</label><input id="devArtUrl" type="text" placeholder="' + endpoints.defaultBase("artifacts") + '" style="' + SS + '"></div>'
            + '<div class="rowline" style="margin-top:8px;"><div class="toggle"><input type="checkbox" id="devToolsOn"><label for="devToolsOn">启用（下次开 Agent 生效）</label></div></div>'
            + '<div class="btn-row" style="margin-top:6px;"><button class="smallbtn" id="devToolsTest">测试连接</button></div>'
            + '<div id="devToolsStatus" class="field-hint field-hint--mt6"></div>',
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
          const url = (u.value.trim() || endpoints.defaultBase("source")).replace(/\/+$/, "");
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
    deps.copyReady(mountAgentToolsCardNow);
  }

  function mountAgentToolsCardNow(): void {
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
          extra: '<div class="rowline"><label style="font-size:12px;color:var(--muted);min-width:42px;">模式</label><select id="agentWorkMode" style="' + SS + '">'
            + '<option value="confirm">变更前确认：有副作用的操作先问我</option>'
            + '<option value="auto">自动编辑：文件类操作直接做，其余仍问</option>'
            + '<option value="plan">计划模式：先出计划，不动手</option>'
            + '<option value="full">完全访问：不再确认</option>'
            + "</select></div>"
            + '<div id="agentWorkDesc" style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6;"></div>'
            + '<div class="rowline" style="margin-top:12px;"><label style="font-size:12px;color:var(--muted);min-width:42px;">工具</label>'
            + '<select id="agentToolsSel" style="' + SS + '"></select></div>'
            + '<div class="rowline" style="margin-top:12px;"><label style="font-size:12px;color:var(--muted);min-width:42px;">' + deps.t("settings.agent.rpCaps.label") + '</label>'
            + '<span style="font-size:11px;color:var(--muted);">' + deps.t("settings.agent.rpCaps.hint") + '</span></div>'
            + '<div id="rpCapsList" class="row-stack" style="margin-top:6px;"></div>'
            + '<div class="rowline" style="margin-top:8px;"><label style="font-size:12px;color:var(--muted);min-width:42px;">' + deps.t("settings.agent.workMode.roundsLabel") + '</label>'
            + '<input id="agentMaxRounds" type="number" min="0" max="1000" step="1" style="' + SS + '" placeholder="' + deps.t("settings.agent.workMode.roundsPlaceholder") + '" title="' + deps.t("settings.agent.workMode.roundsTitle") + '">'
            + "</div>"
            + '<div id="agentRoundsDesc" style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6;">' + deps.t("settings.agent.workMode.roundsHint") + "</div>"
            // Workdir is part of this card on purpose: the index.html comment names this card as the
            // Agent category's main config, and orchestration moved to its own card so the two
            // concerns do not compete for the reader's attention.
            + '<div class="rowline" style="margin-top:12px;"><label style="font-size:12px;color:var(--muted);min-width:42px;">工作目录</label>'
            + '<input id="agentWorkdirPath" type="text" readonly style="' + SS + 'cursor:default;" placeholder="尚未设置">'
            + '<button id="agentWorkdirPick" style="padding:7px 12px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;cursor:pointer;white-space:nowrap;">选择…</button></div>'
            + '<div id="agentLocalStatus" style="font-size:11px;color:var(--muted);margin-top:6px;line-height:1.6;"></div>'
            + '<div id="agentToolsDesc" style="font-size:11px;color:var(--muted);margin-top:8px;line-height:1.6;"></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const sel = dom.q(card, "#agentToolsSel"), desc = dom.q(card, "#agentToolsDesc");
        // No tool counts in the option labels: the registry changes per release and a hard-coded
        // number only goes stale.
        domSvc.setHtml(sel, domSvc.htmlRaw('<option value="core">常用</option><option value="full">全量</option>'));
        const TXT: Record<string, string> = {
          core: deps.t("settings.agent.workMode.toolsCore"),
          full: deps.t("settings.agent.workMode.toolsFull"),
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
        // Role-play capability groups. The narrow profile is the default the code ships with; these
        // checkboxes let the user widen ONE group without handing the storyteller everything.
        // Source of truth for the group list is the run path (services/agent/peer-calls.ts), so the
        // card cannot drift out of step with what the character agent actually receives.
        const rpList = dom.q(card, "#rpCapsList");
        const rpGroups = (function () {
          try {
            return _at && Array.isArray(_at.RP_CAP_GROUPS) ? _at.RP_CAP_GROUPS : [];
          } catch (e) { return []; }
        })();
        if (rpList && rpGroups.length) {
          // Built node by node, not through htmlRaw: that gate only accepts static literals, and the
          // group list is data. It also keeps the labels text-safe without escaping by hand.
          rpGroups.forEach(function (g) {
            // 2026-12-10：原来这里自造了一套裸 checkbox 行；设置 UI 里只有这一处长这样。
            // 改成全站设置卡统一的 .rowline + .toggle（开关行），与多智能体卡/聊天卡一致。
            const row = dom.make("div");
            row.className = "rowline";
            const toggle = dom.make("div");
            toggle.className = "toggle";
            const box = dom.make("input");
            box.type = "checkbox";
            box.id = "rpCap_" + g.key;
            box.checked = _at.readRpCap(g.key);
            box.setAttribute("data-rpcap", g.key);
            dom.on(box, "change", function () {
              _at.writeRpCap(g.key, !!box.checked);
            });
            const label = dom.make("label");
            label.setAttribute("for", box.id);
            // 分组名与「默认 N 个只读工具」分成两个文本节点：前者是界面词，后者是
            // catalog 的复数片段；拼成一个 textContent 会让英文 UI 的整串字典命中不了。
            label.textContent = g.label;
            const suffix = dom.make("span");
            suffix.textContent = deps.t("settings.agent.rpCaps.groupSuffix", { count: g.allow.length });
            label.appendChild(suffix);
            toggle.appendChild(box);
            toggle.appendChild(label);
            row.appendChild(toggle);
            rpList.appendChild(row);
          });
        }
        // Work mode (release scale) belongs with the tool profile and round cap in the Agent category.
        // One binding, reassigned below to the workdir input: the original var-scoped code shared
        // these two lookups, so renderWork() writes the mode description to the workdir field after
        // the workdir block runs. Kept as-is: a behavior change here would move text on screen.
        const wmEl = dom.q(card, "#agentWorkMode");
        let wdEl = dom.q(card, "#agentWorkDesc");
        const WORK_TXT: Record<string, string> = {
          confirm: "",
          auto: "",
          plan: "",
          full: "",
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
          if (wdSt) wdSt.textContent = "仅桌面端可用";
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
                  if (wdSt) wdSt.textContent = "移动端不支持";
                  return;
                }
                if (wdEl) wdEl.value = i.workdir || "";
                const parts: string[] = [];
                parts.push(i.workdir ? "目录内 " + (i.entries || 0) + " 个条目。" : "未设置");
                if (i.node) {
                  parts.push(
                    i.node.ready
                      ? "Node " + (i.node.source === "system" ? "系统安装 " : "自带 ") + (i.node.version || "") + "。"
                      : "Node 未找到(不影响已安装命令的执行)。",
                  );
                }
                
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
    deps.copyReady(mountGenParamsCardNow);
  }

  function mountGenParamsCardNow(): void {
    // The card carries two sibling settings-tip blocks: the first rides in `extra` verbatim (nested
    // tip, the panelToolsCard precedent), the trailing one goes through the shell's tip field.
    services.slotRegistry.declareCard({
      id: "genParamsCard",
      slotId: "setModelApiSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const inp = 'style="width:110px;padding:6px 8px;border-radius:7px;border:1px solid var(--border,#2a2a2a);background:rgba(127,127,127,.08);color:inherit;font-size:13px;"';
        // 三行共用：宿主 .rowline 已给 display:flex / align-items:center / gap:10px，
        // 这里只剩「允许换行」是它没有的（窄屏下标签+输入+提示会挤成一条）。
        const row = 'style="flex-wrap:wrap;"';
        const shell = services.cardShell.createCardShell({
          id: "genParamsCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h8M16 7h4M4 12h2M10 12h10M4 17h6M14 17h6"/><circle cx="14" cy="7" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="12" cy="17" r="2"/></svg>生成参数',
          extra: '<div class="rowline" ' + row + '><label for="genTemp" style="font-size:12.5px;min-width:152px;">温度（temperature）</label><input id="genTemp" type="number" min="0" max="2" step="0.1" placeholder="默认" ' + inp + '><span class="field-hint">越高越有创意，越低越稳</span></div>'
            + '<div class="rowline" ' + row + '><label for="genMax" style="font-size:12.5px;min-width:152px;">最长输出（max_tokens）</label><input id="genMax" type="number" min="1" step="256" placeholder="默认" ' + inp + '><span class="field-hint">写长文 / 开思考时要留足</span></div>'
            + '<div class="rowline" ' + row + '><span style="font-size:12px;color:var(--muted);">快速预设：</span><button class="smallbtn" data-genpreset="rp" type="button">角色扮演</button><button class="smallbtn" data-genpreset="write" type="button">长文写作</button><button class="smallbtn" data-genpreset="code" type="button">编程 / 工具</button><button class="smallbtn danger" data-genpreset="reset" type="button">全部恢复默认</button></div>'
            + '<div class="settings-tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6h.01"/></svg><span>' + deps.t("settings.agent.genParams.hint") + '</span></div>',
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
