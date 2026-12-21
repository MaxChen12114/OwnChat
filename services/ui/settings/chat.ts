/**
 * Conversation and account cards: state layer, reply style, display settings, access code, cloud
 * sync, conversation data, data backup, agent personalization, auto-narrative, context compaction
 * and character memory.
 *
 * Verbatim move of tooling/l0/wiring/settings/30-chat.js with the dependency seam replaced. Two
 * cards are thin forwarders on purpose: deploy and backup own their bodies in their own products
 * and expose only a mount entry, which is why this file calls into them instead of rebuilding them.
 * @module services/ui/settings/chat
 */
import type { MemoryConfig } from "../../memory/config";
import type { El, SettingsDeps } from "./deps";
import { chatFontSizeRule } from "../chat-appearance-rules";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The chat/account cards' mount entries. */
export interface ChatSettings {
  mountStateLayerCard(): void;
  mountChatModeCard(): void;
  mountDisplayCard(): void;
  mountAuthCard(): void;
  mountSyncCard(): void;
  mountDeployCard(): void;
  mountLocalHistoryCard(): void;
  mountDataBackupCard(): void;
  mountPersonalizeCard(): void;
  mountAutopilotCard(): void;
  mountContextCard(): void;
  mountMemoryCard(): void;
}

/**
 * Build the conversation/account cards.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @returns The card mount functions.
 */
export function createChatSettings(deps: SettingsDeps): ChatSettings {
  const dom = deps.dom;
  const services = deps.services;
  const ui = deps.ui;

  /**
   * Role-state layer switch. The server appends the 【当前状态】 block (relationship / mood /
   * affection / scene / summary) when a character card is active; this is the manual handle for
   * that single rule. Off keeps the character card and drops the state block only.
   */
  function mountStateLayerCard(): void {
    deps.copyReady(mountStateLayerCardNow);
  }

  function mountStateLayerCardNow(): void {
    // The card-level id is new; the toggle keeps its id because the prompt layer reads it at
    // request time.
    services.slotRegistry.declareCard({
      id: "stateLayerCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "stateLayerCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 20V10"/><path d="M6 20v-6"/><path d="M18 20V4"/></svg>角色状态层',
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="stateLayerToggle"><label for="stateLayerToggle">注入角色状态层（【当前状态】/ 场景 / 摘要）</label></div></div>',
        });
        host.appendChild(dom.of(shell.card));
        return shell.card;
      },
    });
  }

  /**
   * Reply style. The card used to be "roleplay mode" and also carried two display toggles; those
   * moved to the display card, so the card now owns exactly the style select. The guard id moved to
   * replyStyleSel so a toggle move cannot leave a stale mount probe.
   */
  function mountChatModeCard(): void {
    deps.copyReady(mountChatModeCardNow);
  }

  function mountChatModeCardNow(): void {
    // The card-level id is new; the select keeps replyStyleSel (the page shell reads it by id).
    services.slotRegistry.declareCard({
      id: "chatModeCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "chatModeCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 19l8.5-8.5"/><path d="M15 4.5l.9 2 2 .9-2 .9-.9 2-.9-2-2-.9 2-.9z"/><path d="M6.5 4.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"/></svg>回复风格',
          extra: '<div style="margin-top:10px;"><div style="font-size:12px;color:var(--muted);margin-bottom:8px;">回复风格</div><select id="replyStyleSel" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--border, #333);background:transparent;color:inherit;font-size:13px;"><option value="default">默认</option><option value="wechat">微信连发</option><option value="verbose">长段叙事</option></select></div>',
        });
        host.appendChild(dom.of(shell.card));
        return shell.card;
      },
    });
  }

  /**
   * Display settings: the one place for chat-area presentation (font size / font / in-content
   * display switches). The two hide toggles moved here from the reply-style card; their wiring
   * finds them by id, so the move did not touch it.
   */
  function mountDisplayCard(): void {
    deps.copyReady(mountDisplayCardNow);
  }

  function mountDisplayCardNow(): void {
    // Card-level id chatDisplayCard (the old mount guard sat on the font-size slider). Every
    // control id is unchanged: the page shell and the sync module look them up by id. Named
    // chatDisplayCard, not displayCard, because the sync module already uses that local name.
    services.slotRegistry.declareCard({
      id: "chatDisplayCard",
      slotId: "setAppearanceThemeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "chatDisplayCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h8M16 7h4M4 12h2M10 12h10M4 17h6M14 17h6"/><circle cx="14" cy="7" r="2"/><circle cx="8" cy="12" r="2"/><circle cx="12" cy="17" r="2"/></svg>显示设置',
          extra: `<div style="margin-top:8px;"><label for="chatFontSizeRange" class="field-label-row"><span>聊天字号</span><span id="chatFontSizeLabel" style="font-variant-numeric:tabular-nums;">${chatFontSizeRule().fallback}px</span></label><input type="range" id="chatFontSizeRange" min="${chatFontSizeRule().min}" max="${chatFontSizeRule().max}" step="1" value="${chatFontSizeRule().fallback}" style="width:100%;"></div><div style="margin-top:14px;"><div style="font-size:12px;color:var(--muted);margin-bottom:6px;">聊天字体</div><select id="chatFontFamilySel" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--border, #333);background:transparent;color:inherit;font-size:13px;"><option value="">系统默认</option><option value='"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'>圆体</option><option value='"Noto Serif SC", "Source Han Serif SC", "SimSun", serif'>宋体</option><option value='"Kaiti SC", "STKaiti", KaiTi, serif'>楷体</option><option value='FangSong, STFangsong, serif'>仿宋</option><option value='ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'>等宽</option><option value="__custom__">自定义字体…</option></select></div><div class="rowline" style="margin-top:8px;gap:8px;"><input type="text" id="chatFontCustom" maxlength="200" placeholder="自定义字体名，如 LXGW WenKai, serif" style="flex:1;min-width:0;padding:8px 10px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"><button class="smallbtn" id="chatFontCustomApply" type="button">应用</button><button class="smallbtn" id="chatFontCustomClear" type="button">清除</button></div><div class="font-preview" id="chatFontPreview" data-text-fx="off"><div class="font-preview-label">字体与出字效果</div><div class="font-preview-line" id="chatFontPreviewLine">落霞与孤鹜齐飞，秋水共长天一色。</div><div class="font-preview-foot"><button type="button" class="font-preview-replay" id="chatFontPreviewReplay">再看一遍</button></div></div><div style="margin-top:14px;"><div style="font-size:12px;color:var(--muted);margin-bottom:6px;">文字特效</div><select id="chatTextFxSel" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--border, #333);background:transparent;color:inherit;font-size:13px;"><option value="off">无</option><option value="soft">轻</option><option value="strong">强</option></select></div><div class="rowline" style="margin-top:14px;"><div class="toggle"><input type="checkbox" id="hideMsgActionsToggle"><label for="hideMsgActionsToggle">隐藏消息行下方的小按钮(重试/删除/复制)</label></div></div><div class="rowline"><div class="toggle"><input type="checkbox" id="hideStatsToggle"><label for="hideStatsToggle">隐藏统计小字(token / 速度 / 累计费用)</label></div></div>`,
        });
        host.appendChild(dom.of(shell.card));
        return shell.card;
      },
    });
  }

  /**
   * Access code card. declareCard fences a build failure into a visible placeholder, and the two
   * buttons are bound by id in the sync module, so the mount entry stays decoupled from wiring.
   */
  function mountAuthCard(): void {
    deps.copyReady(mountAuthCardNow);
  }

  function mountAuthCardNow(): void {
    services.slotRegistry.declareCard({
      id: "authCard",
      slotId: "setAccountSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const card = dom.make("div");
        card.className = "card";
        card.id = "authCard";
        domSvc.setHtml(card, domSvc.htmlRaw(`<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>访问码</h4><div class="rowline"><div class="btn-row"><button class="smallbtn" id="authLoginBtn" type="button">输入访问码</button><button class="smallbtn danger" id="authLogoutBtn" title="清除本地保存的访问码">退出登录</button></div></div><div id="authStatus"></div>`));
        host.appendChild(card);
        return card;
      },
    });
  }

  /** Cloud sync card. Toggle and every button/status id are read by the sync module by id. */
  function mountSyncCard(): void {
    deps.copyReady(mountSyncCardNow);
  }

  function mountSyncCardNow(): void {
    // Card-level id syncCard (the old mount guard sat on syncEnableToggle). No trailing tip: the
    // hint line and the exclude details block ride in extra verbatim to keep their order.
    services.slotRegistry.declareCard({
      id: "syncCard",
      slotId: "setAccountSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "syncCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 18.5a4.5 4.5 0 0 1-.7-8.95A5.5 5.5 0 0 1 17 9.1 3.7 3.7 0 0 1 16.8 18.5z"/></svg>云同步',
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="syncEnableToggle"><label for="syncEnableToggle">启用云同步（聊天、角色卡、设置全部跟随）</label></div></div><div class="btn-row"><button class="smallbtn" id="syncNowBtn" title="立即把本机改动推上云（平时 30 秒内会自动推）"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v3.5h-3.5"/></svg>立即上传</button><button class="smallbtn" id="syncPullBtn" title="诊断用：重新对齐本机与云端（平时不需要点，改动会自动同步）">强制刷新</button><button class="smallbtn" id="syncExportBtn" data-dev-only><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15.5V5"/><path d="M8 8.5L12 4.5l4 4"/><path d="M5 14.5v3.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-3.5"/></svg>导出备份</button><button class="smallbtn" id="syncImportBtn" data-dev-only><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.5V15"/><path d="M8 11l4 4 4-4"/><path d="M5 14.5v3.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-3.5"/></svg>导入备份</button><input type="file" id="syncImportFile" accept=".json" style="display:none"><button class="smallbtn danger" id="syncWipeBtn" title="用本机数据覆盖云端：先清空云端副本，再把本机数据完整上传。其他设备重新打开后自动跟上；本机数据不受影响。"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5h15"/><path d="M9 6.5V5.2A1.7 1.7 0 0 1 10.7 3.5h2.6A1.7 1.7 0 0 1 15 5.2V6.5"/><path d="M6.8 6.5l.7 12.2a1.8 1.8 0 0 0 1.8 1.7h5.4a1.8 1.8 0 0 0 1.8-1.7l.7-12.2"/></svg>覆盖云端</button></div></div><div class="field-hint field-hint--mt6">角色卡已随统一存储同步（D1 即同步）——「立即上传 / 强制刷新」只搬运设置与对话，不再推送/拉取角色卡。</div><div id="syncStatus" class="field-hint field-hint--mt8"></div><div id="syncRealtimeStatus" class="field-hint field-hint--mt4"></div><div id="syncQuotaWarn" style="font-size:11px;color:#f80;margin-top:4px;display:none;"></div><details id="cloudExcludeSection" style="margin-top:10px;"><summary style="cursor:pointer;font-size:12px;color:var(--muted);"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 16.5a4.2 4.2 0 0 1-.6-8.35A5.2 5.2 0 0 1 16.5 8"/><path d="M14.5 14l5 5M19.5 14l-5 5"/></svg>按角色/会话 只清云端（保留本地）</summary><div style="font-size:11px;color:var(--muted);margin:6px 0;line-height:1.5;">只把选中项从云端 KV 抹掉,本地保留且本设备不再上传(tombstone)。<b>会话</b>的云端副本随云同步自动维护。<b>跨设备注意:</b>排除清单仅本设备生效,其他仍持有该数据且未排除的设备改动后可能把它推回。</div><div id="cloudExcludeList" class="row-stack"></div></details>',
        });
        host.appendChild(dom.of(shell.card));
        return shell.card;
      },
    });
  }

  /** Deploy card: host-level action, after cloud sync and cost. The card lives in its own product. */
  function mountDeployCard(): void {
    const deploy = services.settingsDeploy;
    if (!deploy || typeof deploy.mountCard !== "function") return;
    deploy.mountCard();
  }

  /**
   * Conversation data. History is always on and the prompt is always sent: the two retired
   * switches (local history off = memory loss on refresh; prompt append on a textarea with no save
   * button) only conflicted with the session store and cloud sync. The card now keeps the one
   * destructive entry and says plainly that records are saved and synced automatically. The clear
   * button keeps its id because app.js wires #clearHistory by id.
   */
  function mountLocalHistoryCard(): void {
    deps.copyReady(mountLocalHistoryCardNow);
  }

  function mountLocalHistoryCardNow(): void {
    services.slotRegistry.declareCard({
      id: "localHistoryCard",
      slotId: "setAccountSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "localHistoryCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-6"/><path d="M4.5 11.5v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-6"/></svg>对话数据',
          extra: ''
            + '<div class="settings-warn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg><span>清空全部会话会删除本设备所有会话的对话记录与剧情摘要，并同步删除云端备份，不可撤销。</span></div>'
            + '<div class="rowline" style="margin-top:8px;"><div class="btn-row--end"><button class="smallbtn danger" id="clearHistory">清空全部会话</button></div></div>',
        });
        host.appendChild(dom.of(shell.card));
        return shell.card;
      },
    });
  }

  /** Data backup card: full ZIP export/import. The card lives in the backup product. */
  function mountDataBackupCard(): void {
    const backup = services.backupCard;
    if (!backup || typeof backup.mount !== "function") return;
    backup.mount();
  }

  /**
   * Agent personalization, separate from the web persona template: it applies to later Agent
   * conversations only, unaffected by the topbar catalogue switch or the character card. The byte
   * budget, trim and empty-save rules live in services/ui/settings-personalize.ts, shared with the
   * engine's request injection; this card keeps the textarea, the counter and the events.
   */
  function mountPersonalizeCard(): void {
    deps.copyReady(mountPersonalizeCardNow);
  }

  function mountPersonalizeCardNow(): void {
    // The card element carries id agentPersonalizeCard; the mount guard sat on the inner textarea.
    // The probe moves onto the card, the textarea keeps its id (the page shell reads the card's
    // __agentPersonalizeReset and app-side code wires the textarea by id).
    services.slotRegistry.declareCard({
      id: "agentPersonalizeCard",
      // 2026-12-07 设置瘦身：原属独立的「个性化」分类。那一页只有这一张卡，却占掉一个 tab 位。
      // 它的内容是「给 Agent 的追加指令」，与 Agent 分类同域，合并后零功能损失。
      slotId: "setPersonalizeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "agentPersonalizeCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/><path d="M5.5 19a6.5 6.5 0 0 1 13 0"/><path d="M18.6 5.1l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z"/></svg>个性化',
          extra: '<textarea id="agentPersonalize" rows="10" spellcheck="false" style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font:inherit;font-size:13px;line-height:1.65;resize:vertical;min-height:220px;"></textarea>'
            + '<div class="rowline" style="justify-content:space-between;align-items:center;margin-top:6px;gap:12px;"><span id="agentPersonalizeCount" class="field-hint field-hint--nowrap">0 B / 100 KB</span><div class="btn-row--end"><button class="smallbtn" id="agentPersonalizeSave" type="button">保存</button><button class="smallbtn" id="agentPersonalizeCancel" type="button">取消</button></div></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const ta = dom.q(card, "#agentPersonalize");
        const countEl = dom.q(card, "#agentPersonalizeCount");
        const saveBtn = dom.q(card, "#agentPersonalizeSave");
        const cancelBtn = dom.q(card, "#agentPersonalizeCancel");
        const _pers = services.settingsPersonalize;
        let saved = "";
        function renderCount(): void {
          const n = _pers.byteLen(ta.value);
          const over = _pers.isOverLimit(ta.value);
          if (countEl) {
            countEl.textContent = _pers.fmtBytes(n) + " / 100 KB";
            countEl.style.color = over ? "var(--danger, #e8607d)" : "var(--muted)";
          }
          if (saveBtn) saveBtn.disabled = over;
        }
        // Every open re-reads the saved value and re-bases "cancel" to storage; otherwise the last
        // unsaved text would become the baseline.
        function resetFromLS(): void {
          saved = _pers.readRaw();
          ta.value = saved;
          renderCount();
        }
        card.__agentPersonalizeReset = resetFromLS;
        dom.on(ta, "input", renderCount);
        if (saveBtn)
          dom.on(saveBtn, "click", function () {
            const v = ta.value;
            const result = _pers.save(v);
            if (!result.stored) return;
            saved = v;
            ui.toast(result.trimmed ? "个性化指令已保存" : "个性化指令已清空", 1800);
          });
        if (cancelBtn)
          dom.on(cancelBtn, "click", function () {
            ta.value = saved;
            renderCount();
          });
        resetFromLS();
        return card;
      },
    });
  }

  /**
   * Auto-narrative control. Writes cfw_autopilot_* + cfw_address_mode_v1 + cfw_choices_freq_v1;
   * start/stop call the runtime directly. This device only, mounted in the chat slot.
   */
  function mountAutopilotCard(): void {
    deps.copyReady(mountAutopilotCardNow);
  }

  /** Bounded retry while autopilot.js (boot row 186) is still loading after settings.js (row 140). */
  let apRetryTimer: ReturnType<typeof setTimeout> | null = null;

  function mountAutopilotCardNow(): void {
    // autopilotCfg arrives later than settings.js. Opening the panel in that window used to
    // declareCard with an undefined service, fence the card on `apCfg.LS`, and keep the error
    // forever. Wait for the service (bounded) and only then let declareCard build.
    if (!services.autopilotCfg) {
      if (apRetryTimer !== null) return;
      let tries = 0;
      const tick = (): void => {
        apRetryTimer = null;
        tries++;
        if (services.autopilotCfg) {
          mountAutopilotCardNow();
          return;
        }
        if (tries < 50) apRetryTimer = setTimeout(tick, 200);
      };
      apRetryTimer = setTimeout(tick, 200);
      return;
    }
    services.slotRegistry.declareCard({
      id: "autopilotCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        // Six keys and every default/clamp live in services/agent/autopilot.ts (autopilotCfg).
        const apCfg = services.autopilotCfg;
        const K = apCfg.LS;
        function g(k: string, d: string | null): string | null {
          try {
            const v = localStorage.getItem(k);
            return v == null ? d : v;
          } catch (e) {
            return d;
          }
        }
        function set(k: string, v: string): void {
          try {
            localStorage.setItem(k, v);
          } catch (e) { swallow("ui.settings.chat", e); }
        }
        // Field material is the shared .field-input class (styles-controls.css); the inline
        // flex/min-width stays as the variant.
        const shell = services.cardShell.createCardShell({
          id: "autopilotCard",
          title: "自驱叙事",
          extra: '<div class="rowline"><label class="field-label field-label--w56">模式</label><select id="apMode" class="field-input field-input--grow"><option value="">关</option><option value="novel">小说叙事</option></select></div>'
            + '<div class="rowline"><label class="field-label field-label--w56">推进</label><select id="apAuto" class="field-input field-input--grow"><option value="half">半自动</option><option value="full">全自动</option></select></div>'
            + '<div class="rowline"><label class="field-label field-label--w56">视角</label><select id="apAddress" class="field-input field-input--grow"><option value="dialogue">对话</option><option value="immersive">沉浸</option><option value="narration">小说</option></select></div>'
            + '<div class="rowline"><label class="field-label field-label--w56">选项</label><select id="apChoices" class="field-input field-input--grow"><option value="off">不给选项</option><option value="fork">岔路口才给(默认)</option><option value="every">每段都给</option></select></div>'
            + '<div class="rowline"><label class="field-label field-label--w56">最多段</label><input type="number" id="apMaxSeg" min="1" max="1000" class="field-input field-input--num" style="width:90px;"></div>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="apGateTts"><label for="apGateTts">读完一段再演下一段(仅桌面 TTS)</label></div></div>'
            + '<div class="rowline"><div class="btn-row--end"><button class="smallbtn" id="apStart" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4.9v14.2L19.5 12z"/></svg>开始自驱</button><button class="smallbtn danger" id="apStop" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="1.8"/></svg>停止</button></div></div>'
            + '<div id="apStatus" class="field-hint field-hint--mt8"></div>',
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        function q(id: string): El | null {
          return dom.q(card, id);
        }
        const mode = q("#apMode"), auto = q("#apAuto"), address = q("#apAddress"), choices = q("#apChoices"), maxSeg = q("#apMaxSeg"), gateTts = q("#apGateTts"), statusEl = q("#apStatus");
        // Old storage may hold 'rp', an option the select no longer offers; without normalization
        // the select shows empty and the setting looks lost.
        const _mr = g(K.mode, "");
        if (apCfg.needsModeMigration(_mr)) set(K.mode, apCfg.modeOf(_mr));
        mode.value = apCfg.modeOf(_mr);
        auto.value = apCfg.autoOf(g(K.auto, null));
        address.value = apCfg.addressOf(g(K.address, null));
        choices.value = apCfg.choicesOf(g(K.choices, null));
        maxSeg.value = String(apCfg.maxSegments(g(K.maxSeg, null)));
        gateTts.checked = apCfg.gateTts(g(K.gateTts, null));
        dom.on(mode, "change", function () {
          set(K.mode, mode.value);
        });
        dom.on(auto, "change", function () {
          set(K.auto, auto.value);
        });
        dom.on(address, "change", function () {
          set(K.address, address.value);
        });
        dom.on(choices, "change", function () {
          set(K.choices, choices.value);
        });
        dom.on(maxSeg, "change", function () {
          const n = apCfg.maxSegments(maxSeg.value);
          maxSeg.value = String(n);
          set(K.maxSeg, String(n));
        });
        dom.on(gateTts, "change", function () {
          set(K.gateTts, gateTts.checked ? "1" : "0");
        });
        function setMsg(t: string): void {
          if (statusEl) statusEl.textContent = t || "";
        }
        dom.on(q("#apStart"), "click", function () {
          if (!services.autopilotSvc) {
            setMsg("自驱引擎未加载(检查 index.html 是否引了 autopilot.js)");
            return;
          }
          const r = services.autopilotSvc.start({ mode: mode.value });
          if (r && r.ok) setMsg("已开始：小说叙事 / " + (auto.value === "full" ? "全自动" : "半自动"));
          else setMsg("没开起来:" + ((r && r.reason) || "未知"));
        });
        dom.on(q("#apStop"), "click", function () {
          if (services.autopilotSvc) services.autopilotSvc.stop("user-stop");
          setMsg("已停止");
        });
        try {
          if (services.autopilotSvc && services.autopilotSvc.onTick)
            services.autopilotSvc.onTick(function (st) {
              setMsg("状态:" + st.state + "，第 " + st.seg + " 段");
            });
        } catch (e) { swallow("ui.settings.chat", e); }
        return card;
      },
    });
  }

  // Copy readiness: every string below goes through the catalog (public/locales/<lang>.json).
  // `deps.copyReady` defers the mount instead of painting raw keys on an extremely slow disk;
  // `deps.t` answers the key. Key semantics live in docs/i18n/rules.md.
  /** Context compaction parameters card: trigger / keep / token-watermark ratio. */
  function mountContextCard(): void {
    deps.copyReady(mountContextCardNow);
  }

  function mountContextCardNow(): void {
    // The __context guard stays ahead of the declaration: the old code warned and skipped when the
    // engine was absent, while a build() inside declareCard would fence an error card instead.
    if (!services.context) {
      console.warn("[settings] 缺少 __context，上下文压缩卡未挂载");
      return;
    }
    services.slotRegistry.declareCard({
      id: "contextCompactCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const ctxApi = services.context.create({});
        const cfg = ctxApi.compactConfig();
        const shell = services.cardShell.createCardShell({
          id: "contextCompactCard",
          title: deps.t("settings.compact.title"),
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="ctxCompactEnabled"><label for="ctxCompactEnabled">' + deps.t("settings.compact.enabled") + "</label></div></div>"
            + '<div class="rowline"><label class="field-label field-label--w72">' + deps.t("settings.compact.trigger") + '</label><input type="number" id="ctxTrigger" min="10" max="200" step="1" class="field-input field-input--num field-input--w96"><span class="field-hint field-hint--full">' + deps.t("settings.compact.triggerHint") + "</span></div>"
            + '<div class="rowline"><label class="field-label field-label--w72">' + deps.t("settings.compact.keep") + '</label><input type="number" id="ctxKeep" min="2" max="50" step="1" class="field-input field-input--num field-input--w96"><span class="field-hint field-hint--full">' + deps.t("settings.compact.keepHint") + "</span></div>"
            + '<div class="rowline"><label class="field-label field-label--w72">' + deps.t("settings.compact.ratio") + '</label><input type="number" id="ctxRatio" min="0.3" max="0.95" step="0.05" class="field-input field-input--num field-input--w96"><span class="field-hint field-hint--full">' + deps.t("settings.compact.ratioHint") + "</span></div>",
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const enabled = dom.q(card, "#ctxCompactEnabled");
        const trigger = dom.q(card, "#ctxTrigger");
        const keep = dom.q(card, "#ctxKeep");
        const ratio = dom.q(card, "#ctxRatio");
        function paint(c: { enabled: boolean; trigger: number; keep: number; ratio: number }): void {
          enabled.checked = c.enabled;
          trigger.value = String(c.trigger);
          keep.value = String(c.keep);
          ratio.value = String(c.ratio);
        }
        paint(cfg);
        dom.on(enabled, "change", function () {
          paint(ctxApi.setCompactConfig({ enabled: enabled.checked }));
        });
        dom.on(trigger, "change", function () {
          paint(ctxApi.setCompactConfig({ trigger: trigger.value }));
        });
        dom.on(keep, "change", function () {
          paint(ctxApi.setCompactConfig({ keep: keep.value }));
        });
        dom.on(ratio, "change", function () {
          paint(ctxApi.setCompactConfig({ ratio: ratio.value }));
        });
        return card;
      },
    });
  }

  /** Character memory parameters: master switch, vector leg, recall/inject caps, auto-write. */
  function mountMemoryCard(): void {
    deps.copyReady(mountMemoryCardNow);
  }

  function mountMemoryCardNow(): void {
    const mem = services.memCore;
    if (!mem || !mem.config) {
      console.warn("[settings] 缺少 __memCore.config，角色记忆卡未挂载");
      return;
    }
    services.slotRegistry.declareCard({
      id: "memorySettingsCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const api = mem.config;
        const c = api.read();
        const lim = api.limits;
        const shell = services.cardShell.createCardShell({
          id: "memorySettingsCard",
          title: deps.t("settings.memory.title"),
          // 2026-12-14 结构：三个开关在上、三行数值在下，行与行完全同构。旧结构把
          // 「自动写入」摆在三行数值之后，成了一条落单滑块；`.rowline` 又是 flex+wrap，
          // 说明文字按文案长度随机跟在标签/输入框后面换行，三行数值因此在窄屏各长各的样。
          // 现在每行都是：标签（左，for 关联）+ 控件/滑块（右）+ `.field-hint--full` 说明（独占下一行）。
          extra: '<div class="rowline"><label class="field-label" for="memEnabledToggle">' + deps.t("settings.memory.enabled") + '</label><div class="toggle"><input type="checkbox" id="memEnabledToggle"></div></div>'
            + '<div class="rowline"><label class="field-label" for="memVecToggle">' + deps.t("settings.memory.vecEnabled") + '</label><div class="toggle"><input type="checkbox" id="memVecToggle"></div><span class="field-hint field-hint--full">' + deps.t("settings.memory.vecEnabledHint") + "</span></div>"
            + '<div class="rowline"><label class="field-label" for="memAutoWrite">' + deps.t("settings.memory.autoWrite") + '</label><div class="toggle"><input type="checkbox" id="memAutoWrite"></div></div>'
            + '<div class="rowline"><label class="field-label field-label--w72">' + deps.t("settings.memory.recallK") + '</label><input type="number" id="memRecallK" min="' + lim.recallK.min + '" max="' + lim.recallK.max + '" step="1" class="field-input field-input--num field-input--w88"><span class="field-hint field-hint--full">' + deps.t("settings.memory.recallKHint") + "</span></div>"
            + '<div class="rowline"><label class="field-label field-label--w72">' + deps.t("settings.memory.injectChunks") + '</label><input type="number" id="memInjectChunks" min="' + lim.injectMaxChunks.min + '" max="' + lim.injectMaxChunks.max + '" step="1" class="field-input field-input--num field-input--w88"><span class="field-hint field-hint--full">' + deps.t("settings.memory.injectChunksHint") + "</span></div>"
            + '<div class="rowline"><label class="field-label field-label--w72">' + deps.t("settings.memory.injectChars") + '</label><input type="number" id="memInjectChars" min="' + lim.injectMaxChars.min + '" max="' + lim.injectMaxChars.max + '" step="50" class="field-input field-input--num field-input--w88"><span class="field-hint field-hint--full">' + deps.t("settings.memory.injectCharsHint") + "</span></div>",
        });
        const card = dom.of(shell.card);
        host.appendChild(card);
        const enabled = dom.q(card, "#memEnabledToggle");
        const vec = dom.q(card, "#memVecToggle");
        const recallK = dom.q(card, "#memRecallK");
        const chunks = dom.q(card, "#memInjectChunks");
        const chars = dom.q(card, "#memInjectChars");
        const auto = dom.q(card, "#memAutoWrite");
        function paint(next: MemoryConfig): void {
          enabled.checked = next.enabled;
          vec.checked = next.vecEnabled;
          recallK.value = String(next.recallK);
          chunks.value = String(next.injectMaxChunks);
          chars.value = String(next.injectMaxChars);
          auto.checked = next.autoWrite;
        }
        paint(c);
        dom.on(enabled, "change", function () {
          paint(api.write({ enabled: !!enabled.checked }));
        });
        dom.on(vec, "change", function () {
          paint(api.write({ vecEnabled: !!vec.checked }));
        });
        dom.on(recallK, "change", function () {
          paint(api.write({ recallK: recallK.value }));
        });
        dom.on(chunks, "change", function () {
          paint(api.write({ injectMaxChunks: chunks.value }));
        });
        dom.on(chars, "change", function () {
          paint(api.write({ injectMaxChars: chars.value }));
        });
        dom.on(auto, "change", function () {
          paint(api.write({ autoWrite: !!auto.checked }));
        });
        return card;
      },
    });
  }

  return {
    mountStateLayerCard: mountStateLayerCard,
    mountChatModeCard: mountChatModeCard,
    mountDisplayCard: mountDisplayCard,
    mountAuthCard: mountAuthCard,
    mountSyncCard: mountSyncCard,
    mountDeployCard: mountDeployCard,
    mountLocalHistoryCard: mountLocalHistoryCard,
    mountDataBackupCard: mountDataBackupCard,
    mountPersonalizeCard: mountPersonalizeCard,
    mountAutopilotCard: mountAutopilotCard,
    mountContextCard: mountContextCard,
    mountMemoryCard: mountMemoryCard,
  };
}
