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
          desc: "有角色卡时，服务端会把「【当前状态】」那一段（关系 / 情绪 / 好感度 / 场景 / 剧情摘要）接在 system 末尾。<b>关掉后角色卡照旧生效，只是不再注入这些状态</b>——想让它纯按角色卡演、不吃好感度与场景提示时用。",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="stateLayerToggle"><label for="stateLayerToggle">注入角色状态层（【当前状态】/ 场景 / 摘要）</label></div></div>',
          tip: "切换后<b>下一轮</b>生效。默认开 —— 不是按模型判的，就一条规则：有角色卡就注入。工具/Agent 那条路径本来就不吃状态层。",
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
    // The card-level id is new; the select keeps replyStyleSel (the page shell reads it by id).
    services.slotRegistry.declareCard({
      id: "chatModeCard",
      slotId: "setChatSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "chatModeCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 19l8.5-8.5"/><path d="M15 4.5l.9 2 2 .9-2 .9-.9 2-.9-2-2-.9 2-.9z"/><path d="M6.5 4.5l.6 1.4 1.4.6-1.4.6-.6 1.4-.6-1.4-1.4-.6 1.4-.6z"/></svg>回复风格',
          desc: '控制 AI 回复的取材与排版。<span data-nsfw>内容尺度已改为跟随私人模式:解锁即固定拉满,锁定即关闭,不再有等级或开关(退出按钮在设置面板底部)。</span>',
          extra: '<div style="margin-top:10px;"><div style="font-size:12px;color:var(--muted);margin-bottom:8px;">回复风格</div><select id="replyStyleSel" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--border, #333);background:transparent;color:inherit;font-size:13px;"><option value="default">默认（交由角色卡决定）</option><option value="wechat">微信连发（1-2 句一条，多气泡连发）</option><option value="verbose">长段叙事（小说式丰满段落，写小说）</option></select></div>',
          tip: "单人普通对话<b>没有字数限制</b>,写小说请选 <b>长段叙事</b> 档。字数限制(150-250 字)只存在于鱼缸接龙/讨论模式,保持多人轮转节奏。",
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
          desc: "调整聊天区字号、字体，以及聊天内容里的显示开关。<b>仅本设备生效</b>(不进云同步)，刷新页面也会保留。",
          extra: `<div style="margin-top:8px;"><label for="chatFontSizeRange" style="display:flex;justify-content:space-between;font-size:12px;color:var(--muted);margin-bottom:6px;"><span>聊天字号</span><span id="chatFontSizeLabel" style="font-variant-numeric:tabular-nums;">13px</span></label><input type="range" id="chatFontSizeRange" min="12" max="22" step="1" value="13" style="width:100%;"></div><div style="margin-top:14px;"><div style="font-size:12px;color:var(--muted);margin-bottom:6px;">聊天字体</div><select id="chatFontFamilySel" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--border, #333);background:transparent;color:inherit;font-size:13px;"><option value="">系统默认（苹方/微软雅黑）</option><option value='"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif'>圆体（PingFang）</option><option value='"Noto Serif SC", "Source Han Serif SC", "SimSun", serif'>宋体（Noto Serif）</option><option value='"Kaiti SC", "STKaiti", KaiTi, serif'>楷体（Kaiti）</option><option value='FangSong, STFangsong, serif'>仿宋（FangSong）</option><option value='ui-monospace, SFMono-Regular, Menlo, Consolas, monospace'>等宽（Monospace）</option><option value="__custom__">自定义字体…</option></select></div><div class="rowline" style="margin-top:8px;align-items:center;gap:8px;"><input type="text" id="chatFontCustom" maxlength="200" placeholder="自定义字体名，如 LXGW WenKai, serif" style="flex:1;min-width:0;padding:8px 10px;border-radius:6px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:13px;"><button class="smallbtn" id="chatFontCustomApply" type="button">应用</button><button class="smallbtn" id="chatFontCustomClear" type="button">清除</button></div><div class="font-preview" id="chatFontPreview" data-text-fx="off"><div class="font-preview-label">字体与出字效果</div><div class="font-preview-line" id="chatFontPreviewLine">落霞与孤鹜齐飞，秋水共长天一色。</div><div class="font-preview-foot"><span class="font-preview-text">改字体或换效果，这句话会重新演示一遍</span><button type="button" class="font-preview-replay" id="chatFontPreviewReplay">再看一遍</button></div></div><div style="margin-top:14px;"><div style="font-size:12px;color:var(--muted);margin-bottom:6px;">文字特效</div><select id="chatTextFxSel" style="width:100%;padding:8px 10px;border-radius:6px;border:1px solid var(--border, #333);background:transparent;color:inherit;font-size:13px;"><option value="off">无（默认）</option><option value="soft">轻（柔和投影）</option><option value="strong">强（更清晰的文字层次）</option></select></div><div class="rowline" style="margin-top:14px;"><div class="toggle"><input type="checkbox" id="hideMsgActionsToggle"><label for="hideMsgActionsToggle">隐藏消息行下方的小按钮(重试/删除/复制)</label></div></div><div class="rowline"><div class="toggle"><input type="checkbox" id="hideStatsToggle"><label for="hideStatsToggle">隐藏统计小字(token / 速度 / 累计费用)</label></div></div>`,
          tip: "字体预览与文字特效<b>仅本设备生效</b>，特效只作用于聊天正文，不影响设置/按钮；主题请到「外观风格」卡切换。wechat 连发模式会自动隐藏小按钮(同时被上面的 toggle 接管)。",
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
    services.slotRegistry.declareCard({
      id: "authCard",
      slotId: "setAccountSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const card = dom.make("div");
        card.className = "card";
        card.id = "authCard";
        domSvc.setHtml(card, domSvc.htmlRaw(`<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="5" y="10.5" width="14" height="9.5" rx="2"/><path d="M8 10.5V8a4 4 0 0 1 8 0v2.5"/></svg>访问码</h4><p>云同步需要访问码。登录后请求自动带访问码；退出后以访客身份使用你自己的模型渠道与 API Key。</p><div class="rowline"><div class="btns"><button class="smallbtn" id="authLoginBtn" type="button">输入访问码</button><button class="smallbtn danger" id="authLogoutBtn" title="清除本地保存的访问码">退出登录</button></div></div><div id="authStatus"></div>`));
        host.appendChild(card);
        return card;
      },
    });
  }

  /** Cloud sync card. Toggle and every button/status id are read by the sync module by id. */
  function mountSyncCard(): void {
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
          desc: "同步到 Cloudflare KV，换浏览器或设备都能自动看到角色卡、指令模块、亲密度、费用与对话。<b>打开即全同步</b>：改动 30 秒内自动上传，其他设备自动跟进；「强制刷新」只在怀疑不一致时用。<b>不同步：</b>访问码与同步状态。渠道（聊天/图像）与 API Key 也随账号同步，换设备不用重填。",
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="syncEnableToggle"><label for="syncEnableToggle">启用云同步（聊天、角色卡、设置全部跟随）</label></div></div><div class="btns"><button class="smallbtn" id="syncNowBtn" title="立即把本机改动推上云（平时 30 秒内会自动推）"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 12a8 8 0 1 1-2.3-5.6"/><path d="M20 4v3.5h-3.5"/></svg>立即上传</button><button class="smallbtn" id="syncPullBtn" title="诊断用：重新对齐本机与云端（平时不需要点，改动会自动同步）">强制刷新</button><button class="smallbtn" id="syncExportBtn" data-dev-only><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15.5V5"/><path d="M8 8.5L12 4.5l4 4"/><path d="M5 14.5v3.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-3.5"/></svg>导出备份</button><button class="smallbtn" id="syncImportBtn" data-dev-only><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.5V15"/><path d="M8 11l4 4 4-4"/><path d="M5 14.5v3.5a1.5 1.5 0 0 0 1.5 1.5h11a1.5 1.5 0 0 0 1.5-1.5v-3.5"/></svg>导入备份</button><input type="file" id="syncImportFile" accept=".json" style="display:none"><button class="smallbtn danger" id="syncWipeBtn" title="用本机数据覆盖云端：先清空云端副本，再把本机数据完整上传。其他设备重新打开后自动跟上；本机数据不受影响。"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5h15"/><path d="M9 6.5V5.2A1.7 1.7 0 0 1 10.7 3.5h2.6A1.7 1.7 0 0 1 15 5.2V6.5"/><path d="M6.8 6.5l.7 12.2a1.8 1.8 0 0 0 1.8 1.7h5.4a1.8 1.8 0 0 0 1.8-1.7l.7-12.2"/></svg>覆盖云端</button></div></div><div style="font-size:11px;color:var(--muted);margin-top:6px;">角色卡已随统一存储同步（D1 即同步）——「立即上传 / 强制刷新」只搬运设置与对话，不再推送/拉取角色卡。</div><div id="syncStatus" style="font-size:11px;color:var(--muted);margin-top:8px;"></div><div id="syncRealtimeStatus" style="font-size:11px;color:var(--muted);margin-top:4px;"></div><div id="syncQuotaWarn" style="font-size:11px;color:#f80;margin-top:4px;display:none;"></div><details id="cloudExcludeSection" style="margin-top:10px;"><summary style="cursor:pointer;font-size:12px;color:var(--muted);"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 16.5a4.2 4.2 0 0 1-.6-8.35A5.2 5.2 0 0 1 16.5 8"/><path d="M14.5 14l5 5M19.5 14l-5 5"/></svg>按角色/会话 只清云端（保留本地）</summary><div style="font-size:11px;color:var(--muted);margin:6px 0;line-height:1.5;">只把选中项从云端 KV 抹掉,本地保留且本设备不再上传(tombstone)。<b>会话</b>的云端副本随云同步自动维护。<b>跨设备注意:</b>排除清单仅本设备生效,其他仍持有该数据且未排除的设备改动后可能把它推回。</div><div id="cloudExcludeList" style="display:flex;flex-direction:column;gap:6px;"></div></details>',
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
    services.slotRegistry.declareCard({
      id: "localHistoryCard",
      slotId: "setAccountSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "localHistoryCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><ellipse cx="12" cy="5.5" rx="7.5" ry="2.8"/><path d="M4.5 5.5v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-6"/><path d="M4.5 11.5v6c0 1.5 3.4 2.8 7.5 2.8s7.5-1.3 7.5-2.8v-6"/></svg>对话数据',
          desc: "对话会自动保存在本机，并随「云同步」同步；刷新或重开会自动恢复。",
          extra: '<div class="settings-tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6h.01"/></svg><span>想清掉个别会话，到左栏「对话」里删；这里只保留清空全部会话的入口。</span></div>'
            + '<div class="settings-warn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg><span>清空全部会话会删除本设备所有会话的对话记录与剧情摘要，并同步删除云端备份，不可撤销。</span></div>'
            + '<div class="rowline" style="margin-top:8px;justify-content:flex-end;"><div class="btns"><button class="smallbtn danger" id="clearHistory">清空全部会话</button></div></div>',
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
    // The card element carries id agentPersonalizeCard; the mount guard sat on the inner textarea.
    // The probe moves onto the card, the textarea keeps its id (the page shell reads the card's
    // __agentPersonalizeReset and app-side code wires the textarea by id).
    services.slotRegistry.declareCard({
      id: "agentPersonalizeCard",
      slotId: "setPersonalizeSlot",
      build: function (slot) {
        const host = dom.of(slot);
        const shell = services.cardShell.createCardShell({
          id: "agentPersonalizeCard",
          title: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="8" r="3.4"/><path d="M5.5 19a6.5 6.5 0 0 1 13 0"/><path d="M18.6 5.1l.7 1.9 1.9.7-1.9.7-.7 1.9-.7-1.9-1.9-.7 1.9-.7z"/></svg>个性化',
          desc: "添加自定义指令来个性化 Agent 的回复，指令会应用到你本机 Agent 的后续会话；远程设备需单独配置。仅本设备。",
          extra: '<textarea id="agentPersonalize" rows="10" spellcheck="false" style="width:100%;box-sizing:border-box;padding:10px 12px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font:inherit;font-size:13px;line-height:1.65;resize:vertical;min-height:220px;"></textarea>'
            + '<div class="rowline" style="justify-content:space-between;align-items:center;margin-top:6px;gap:12px;"><span id="agentPersonalizeCount" style="font-size:11px;color:var(--muted);white-space:nowrap;">0 B / 100 KB</span><div class="btns"><button class="smallbtn" id="agentPersonalizeSave" type="button">保存</button><button class="smallbtn" id="agentPersonalizeCancel" type="button">取消</button></div></div>',
          tip: "保存后从下一条消息开始生效；清空并保存 = 关闭。指令只存本机，不上云。",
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
          desc: "让 AI 自己一段段往下写,不用每次催。<b>半自动</b>每段停下给「继续 / 选项 / 自己写」,<b>全自动</b>按节拍连演。「一句话把活干完」的工作模式不在这,走 Agent。随时 <b>Shift+Esc</b> 全停。<b>仅本设备</b>。",
          extra: '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w56">模式</label><select id="apMode" class="field-input field-input--grow"><option value="">关</option><option value="novel">小说叙事</option></select></div>'
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w56">推进</label><select id="apAuto" class="field-input field-input--grow"><option value="half">半自动（每段停一下）</option><option value="full">全自动（连续演）</option></select></div>'
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w56">视角</label><select id="apAddress" class="field-input field-input--grow"><option value="dialogue">对话（只对你说话）</option><option value="immersive">沉浸（带动作旁白）</option><option value="narration">小说（第三人称）</option></select></div>'
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w56">选项</label><select id="apChoices" class="field-input field-input--grow"><option value="off">不给选项</option><option value="fork">岔路口才给(默认)</option><option value="every">每段都给</option></select></div>'
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w56">最多段</label><input type="number" id="apMaxSeg" min="1" max="1000" class="field-input field-input--num" style="width:90px;"></div>'
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="apGateTts"><label for="apGateTts">读完一段再演下一段(仅桌面 TTS)</label></div></div>'
            + '<div class="rowline"><div></div><div class="btns"><button class="smallbtn" id="apStart" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M7.5 4.9v14.2L19.5 12z"/></svg>开始自驱</button><button class="smallbtn danger" id="apStop" type="button"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="6.5" y="6.5" width="11" height="11" rx="1.8"/></svg>停止</button></div></div>'
            + '<div id="apStatus" style="font-size:11px;color:var(--muted);margin-top:8px;"></div>',
          tip: "半自动暂停时直接在输入框打字发送会自动接管。需 index.html 已引入 autopilot.js。",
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

  /**
   * Copy readiness for the memory/compaction cards: every string goes through the catalog
   * (public/locales/<lang>.json). On an extremely slow disk the mount is deferred instead of
   * painting raw keys. Key semantics live in docs/i18n/rules.md.
   */
  function copyReady(fn: () => void): void {
    try {
      if (services.i18n && typeof services.i18n.whenReady === "function") {
        services.i18n.whenReady(fn);
        return;
      }
    } catch (e) {
      /* engine absent: paint directly with the legacy dictionary */
    }
    fn();
  }
  function T(key: string, params?: Record<string, unknown>): string {
    try {
      return services.i18n.t(key, params);
    } catch (e) {
      return key;
    }
  }

  /** Context compaction parameters card: trigger / keep / token-watermark ratio. */
  function mountContextCard(): void {
    copyReady(mountContextCardNow);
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
          title: T("settings.compact.title"),
          desc: T("settings.compact.intro"),
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="ctxCompactEnabled"><label for="ctxCompactEnabled">' + T("settings.compact.enabled") + "</label></div></div>"
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w72">' + T("settings.compact.trigger") + '</label><input type="number" id="ctxTrigger" min="10" max="200" step="1" class="field-input field-input--num field-input--w96"><span style="font-size:11px;color:var(--muted);">' + T("settings.compact.triggerHint") + "</span></div>"
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w72">' + T("settings.compact.keep") + '</label><input type="number" id="ctxKeep" min="2" max="50" step="1" class="field-input field-input--num field-input--w96"><span style="font-size:11px;color:var(--muted);">' + T("settings.compact.keepHint") + "</span></div>"
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w72">' + T("settings.compact.ratio") + '</label><input type="number" id="ctxRatio" min="0.3" max="0.95" step="0.05" class="field-input field-input--num field-input--w96"><span style="font-size:11px;color:var(--muted);">' + T("settings.compact.ratioHint") + "</span></div>",
          tip: T("settings.compact.tip"),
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
    copyReady(mountMemoryCardNow);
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
          title: T("settings.memory.title"),
          desc: T("settings.memory.intro"),
          extra: '<div class="rowline"><div class="toggle"><input type="checkbox" id="memEnabledToggle"><label for="memEnabledToggle">' + T("settings.memory.enabled") + "</label></div></div>"
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="memVecToggle"><label for="memVecToggle">' + T("settings.memory.vecEnabled") + "</label></div></div>"
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w72">' + T("settings.memory.recallK") + '</label><input type="number" id="memRecallK" min="' + lim.recallK.min + '" max="' + lim.recallK.max + '" step="1" class="field-input field-input--num field-input--w88"><span style="font-size:11px;color:var(--muted);">' + T("settings.memory.recallKHint") + "</span></div>"
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w72">' + T("settings.memory.injectChunks") + '</label><input type="number" id="memInjectChunks" min="' + lim.injectMaxChunks.min + '" max="' + lim.injectMaxChunks.max + '" step="1" class="field-input field-input--num field-input--w88"><span style="font-size:11px;color:var(--muted);">' + T("settings.memory.injectChunksHint") + "</span></div>"
            + '<div class="rowline" style="align-items:center;gap:10px;"><label class="field-label field-label--w72">' + T("settings.memory.injectChars") + '</label><input type="number" id="memInjectChars" min="' + lim.injectMaxChars.min + '" max="' + lim.injectMaxChars.max + '" step="50" class="field-input field-input--num field-input--w88"><span style="font-size:11px;color:var(--muted);">' + T("settings.memory.injectCharsHint") + "</span></div>"
            + '<div class="rowline"><div class="toggle"><input type="checkbox" id="memAutoWrite"><label for="memAutoWrite">' + T("settings.memory.autoWrite") + "</label></div></div>",
          tip: T("settings.memory.tip"),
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
