/**
 * Cloud-sync and auth panel wiring: the overwrite-cloud button, the KV-quota warning, the exclude
 * list, the sync/auth controls, the think-display row and the external-settings re-read.
 *
 * Verbatim move of tooling/l0/wiring/settings/60-sync.js with the dependency seam replaced. The two
 * refresh functions are factory-level (not closures inside setup) so the adapter can publish them as
 * the frozen `__settingsRefreshAuth` / `__settingsRefreshSync` globals and the page shell can call
 * them on panel open; they re-query their elements, which is the same nodes the one-time setup saw.
 * @module services/ui/settings/sync
 */
import type { El, SettingsDeps } from "./deps";
import { SETTINGS_PAGE_KEYS, SYNCED_CONTROLS, syncedCheckboxChecked } from "../settings";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** The sync/auth panel's public surface; `settings.ts` wires it into the page and the adapter. */
export interface SyncSettings {
  initSyncChatToggle(): void;
  initSyncWipeBtn(): void;
  initCloudExcludeSection(): void;
  setupSyncAuthUI(): void;
  setupThinkDisplaySetting(): void;
  syncSettingsControlsFromLS(): void;
  refreshAuthUI(): void;
  refreshSyncUI(): void;
}

/**
 * Build the sync/auth panel.
 * @param deps - platform and service ports resolved by tooling/l0/wiring/settings.js.
 * @returns The panel's functions.
 */
export function createSyncSettings(deps: SettingsDeps): SyncSettings {
  const dom = deps.dom;
  const win = deps.win;
  const ui = deps.ui;
  const services = deps.services;

  /** Unknown until /api/unlock answers; the auth line then says why login cannot work. */
  let unlockConfigured: boolean | null = null;

  /** Auth status line: configured/not, signed in or guest. Silent when authSvc is absent. */
  function refreshAuthUI(): void {
    if (!services.authSvc) return;
    const authStatusEl = dom.byId("authStatus");
    const authLogoutBtn = dom.byId("authLogoutBtn");
    const hasToken = !!services.authSvc.getToken();
    if (authStatusEl) {
      authStatusEl.textContent = unlockConfigured === false
        ? "未检测到访问码配置（Cloudflare Secret CHAT_PASSWORD 未设置），登录功能暂不可用。"
        : hasToken
          ? "已登录（访问码已保存在本机）"
          : "访客模式 · 使用你自己的模型渠道与 API Key";
    }
    if (authLogoutBtn) authLogoutBtn.disabled = !hasToken;
  }

  /** Sync status lines: enabled/last push, the realtime toggle state and its channel status. */
  function refreshSyncUI(): void {
    if (!services.syncSvc) return;
    const syncEnableToggle = dom.byId("syncEnableToggle");
    if (!syncEnableToggle) return;
    const syncStatusEl = dom.byId("syncStatus");
    const syncRealtimeToggle = dom.byId("syncRealtimeToggle");
    const syncRealtimeStatus = dom.byId("syncRealtimeStatus");
    const s = services.syncSvc.getStatus ? services.syncSvc.getStatus() : null;
    syncEnableToggle.checked = !!s.enabled;
    const parts = [s.enabled ? "已启用" : "未启用"];
    if (s.lastPush) parts.push("上次推送 " + fmtTime(s.lastPush));
    if (syncStatusEl) syncStatusEl.textContent = parts.join("，");
    if (syncRealtimeToggle) syncRealtimeToggle.checked = !!(services.chatRealtimeSvc && services.chatRealtimeSvc.enabled && services.chatRealtimeSvc.enabled());
    if (syncRealtimeStatus) {
      let rt: { state?: string; error?: string } | null = null;
      try {
        rt = services.chatRealtimeSvc && services.chatRealtimeSvc.status ? services.chatRealtimeSvc.status() : null;
      } catch (e) { swallow("ui.settings.sync", e); }
      const map: Record<string, string> = { connected: "已连接 · 1.5 秒轮询", reconnecting: "重连中", offline: "离线", manual: "不可用 · 已自动回落整段同步", error: "错误" };
      syncRealtimeStatus.textContent = "实时消息同步：" + (rt ? map[rt.state] || rt.state : "未加载") + (rt && rt.error ? " · " + rt.error : "");
    }
  }

  function fmtTime(ms: number): string {
    if (!ms) return "—";
    try {
      return new Date(ms).toLocaleString("zh-CN", { hour12: false });
    } catch {
      return String(ms);
    }
  }

  /** Chat-history sync toggle: retired (follows the master switch); the empty body keeps callers. */
  function initSyncChatToggle(): void {}

  /** Overwrite-cloud button (used to be "clear cloud"). */
  function initSyncWipeBtn(): void {
    const wb = dom.byId("syncWipeBtn");
    if (!wb) return;
    dom.on(wb, "click", async () => {
      const sync = services.syncSvc;
      if (!sync || typeof sync.wipeCloud !== "function") {
        await ui.alert("云同步模块未就绪");
        return;
      }
      const st = sync.getStatus ? sync.getStatus() : null;
      if (!st || !st.enabled || !st.hasToken) {
        await ui.alert("请先启用云同步（需要访问码）再覆盖云端");
        return;
      }
      if (
        !(await ui.confirm(
          "用本机数据覆盖云端吗？\n\n过程：先清空云端副本，再把本机数据完整上传一次。\n影响：其他设备的云端内容会被替换成本机这份（它们重新打开页面后自动跟上）。\n注意：本机数据不受影响；执行期间请勿关闭页面。",
          { title: "覆盖云端", okText: "覆盖云端", danger: true },
        ))
      )
        return;
      const old = wb.textContent;
      wb.disabled = true;
      wb.textContent = "覆盖中…";
      try {
        await sync.wipeCloud();
        wb.textContent = "已覆盖";
        const s = dom.byId("syncStatus");
        if (s) s.textContent = "云端已用本机数据覆盖 · " + new Date().toLocaleTimeString();
        setTimeout(() => {
          wb.textContent = old;
          wb.disabled = false;
        }, 2000);
      } catch (e) {
        wb.textContent = old;
        wb.disabled = false;
        await ui.alert("覆盖云端失败:" + ((e && e.message) || e));
      }
    });
  }

  /** KV quota warning + the per-entity "cloud only" exclude section. */
  function initCloudExcludeSection(): void {
    function wireWarn(): void {
      const sync = services.syncSvc;
      if (!sync || !sync.onStatus) {
        setTimeout(wireWarn, 500);
        return;
      }
      sync.onStatus((s, d) => {
        if (s !== "warn" || !d || d.reason !== "kv-quota") return;
        const w = dom.byId("syncQuotaWarn");
        if (w) {
          w.style.display = "block";
          w.textContent = "今日已 push " + d.count + " 次到 KV (免费层 1000/日上限),可点顶栏暂停同步避免超额";
        }
      });
    }
    wireWarn();
    const listEl = dom.byId("cloudExcludeList");
    if (!listEl) return;
    function cards(): Array<{ id: string; name?: string; icon?: string }> {
      try {
        return services.characterSvc && services.characterSvc.listAllCards ? services.characterSvc.listAllCards() || [] : [];
      } catch (e) {
        return [];
      }
    }
    function slots(): string[] {
      try {
        const raw = localStorage.getItem(SETTINGS_PAGE_KEYS.chatSession);
        if (!raw) return [];
        const m = JSON.parse(raw);
        return m && typeof m === "object" && !Array.isArray(m) ? Object.keys(m) : [];
      } catch (e) {
        return [];
      }
    }
    function excluded(): { roles: string[]; sessions: string[] } {
      try {
        const sync = services.syncSvc;
        return sync && sync.getExcluded ? sync.getExcluded() : { roles: [], sessions: [] };
      } catch (e) {
        return { roles: [], sessions: [] };
      }
    }
    function nameOf(id: string, cs: Array<{ id: string; name?: string; icon?: string }>): string {
      if (id === "__none__") return "（未选角色）";
      const c = cs.filter((x) => x.id === id)[0];
      return c ? (c.icon ? c.icon + " " : "") + c.name : id;
    }
    function rowHtml(kind: string, id: string, label: string, isEx: boolean): DocumentFragment {
      const btn = domSvc.el("button", {
        class: isEx ? "smallbtn" : "smallbtn danger",
        attrs: { "data-act": isEx ? "restore" : "wipe", "data-kind": kind, "data-id": id },
      });
      btn.appendChild(
        isEx
          ? domSvc.htmlRaw('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 7L4 12l5 5"/><path d="M4 12h10a6 6 0 0 1 6 6"/></svg>')
          : domSvc.htmlRaw('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4.5 6.5h15"/><path d="M9 6.5V5.2A1.7 1.7 0 0 1 10.7 3.5h2.6A1.7 1.7 0 0 1 15 5.2V6.5"/><path d="M6.8 6.5l.7 12.2a1.8 1.8 0 0 0 1.8 1.7h5.4a1.8 1.8 0 0 0 1.8-1.7l.7-12.2"/></svg>'),
      );
      btn.appendChild(domSvc.text(isEx ? "恢复同步" : "仅清云端"));
      const row = domSvc.el("div", { style: "display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:12px;" + (isEx ? "opacity:.65;" : "") });
      const cell = domSvc.el("span");
      if (isEx)
        cell.appendChild(
          domSvc.htmlRaw('<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true" style="width:12px;height:12px;vertical-align:-1px;margin-right:3px;opacity:.7"><circle cx="12" cy="12" r="8"/><path d="M6.5 6.5l11 11"/></svg>'),
        );
      cell.appendChild(domSvc.el("b", { style: "color:var(--muted);" }, kind === "session" ? "[会话]" : "[角色]"));
      cell.appendChild(domSvc.text(" " + label));
      row.appendChild(cell);
      row.appendChild(btn);
      return domSvc.frag(row);
    }
    function render(): void {
      const cs = cards(), ex = excluded(), sl = slots();
      const frag = domSvc.frag();
      frag.appendChild(domSvc.el("div", { style: "font-size:11px;color:var(--muted);margin-top:4px;" }, "角色卡"));
      if (!cs.length) frag.appendChild(domSvc.el("div", { style: "font-size:11px;color:var(--muted);" }, "（无角色卡）"));
      cs.forEach((c) => {
        frag.appendChild(rowHtml("role", c.id, (c.icon ? c.icon + " " : "") + c.name, ex.roles.indexOf(c.id) >= 0));
      });
      ex.roles.forEach((id) => {
        if (!cs.filter((x) => x.id === id)[0]) frag.appendChild(rowHtml("role", id, id + "（本地已无）", true));
      });
      frag.appendChild(domSvc.el("div", { style: "font-size:11px;color:var(--muted);margin-top:8px;" }, "对话会话槽"));
      if (!sl.length) frag.appendChild(domSvc.el("div", { style: "font-size:11px;color:var(--muted);" }, "（无本地会话槽）"));
      sl.forEach((k) => {
        frag.appendChild(rowHtml("session", k, nameOf(k, cs), ex.sessions.indexOf(k) >= 0));
      });
      ex.sessions.forEach((k) => {
        if (sl.indexOf(k) < 0) frag.appendChild(rowHtml("session", k, nameOf(k, cs) + "（本地已无）", true));
      });
      domSvc.setHtml(listEl, frag);
    }
    dom.on(listEl, "click", async (e) => {
      const b = dom.closest(e.target, "button[data-act]");
      if (!b) return;
      const sync = services.syncSvc;
      if (!sync || !sync.wipeCloudEntity) {
        await ui.alert("云同步模块未就绪");
        return;
      }
      const st = sync.getStatus ? sync.getStatus() : null;
      if (!st || !st.enabled || !st.hasToken) {
        await ui.alert("请先启用云同步(需密码)");
        return;
      }
      const act = b.getAttribute("data-act"), kind = b.getAttribute("data-kind"), id = b.getAttribute("data-id");
      const old = b.textContent;
      b.disabled = true;
      b.textContent = "处理中…";
      try {
        if (act === "wipe") {
          if (!(await ui.confirm("确定只把这一" + (kind === "session" ? "个会话" : "个角色") + "从云端清除吗?\n本地保留,且本设备不再上传它。", { title: "只清云端", okText: "清除", danger: true }))) {
            b.disabled = false;
            b.textContent = old;
            return;
          }
          await sync.wipeCloudEntity(kind, id);
        } else {
          await sync.restoreCloudEntity(kind, id);
        }
        render();
      } catch (err) {
        b.disabled = false;
        b.textContent = old;
        await ui.alert("操作失败:" + ((err && err.message) || err));
      }
    });
    const sb = dom.byId("settingsBtn");
    if (sb) dom.on(sb, "click", () => setTimeout(render, 50));
    const sec = dom.byId("cloudExcludeSection");
    if (sec) {
      dom.on(sec, "toggle", () => {
        if (sec.open) render();
      });
    }
  }

  /** Cloud sync + auth UI. */
  function setupSyncAuthUI(): void {
    const syncEnableToggle = dom.byId("syncEnableToggle");
    const syncNowBtn = dom.byId("syncNowBtn");
    const syncPullBtn = dom.byId("syncPullBtn");
    const syncExportBtn = dom.byId("syncExportBtn");
    const syncImportBtn = dom.byId("syncImportBtn");
    const syncImportFile = dom.byId("syncImportFile");
    const syncStatusEl = dom.byId("syncStatus");
    const syncRealtimeToggle = dom.byId("syncRealtimeToggle");
    const authLoginBtn = dom.byId("authLoginBtn");
    const authLogoutBtn = dom.byId("authLogoutBtn");
    if (!syncEnableToggle) return;

    // A deployment without an access code (the public build's default) can never log in; say so
    // instead of guessing. One boolean, no password probing, silence on network failure.
    fetch("/api/unlock")
      .then((r) => r.json())
      .then((d) => {
        if (!d || typeof d.configured !== "boolean") return;
        unlockConfigured = d.configured;
        if (!d.configured) refreshAuthUI();
      })
      .catch(function () {});

    if (syncRealtimeToggle) {
      dom.on(syncRealtimeToggle, "change", function () {
        try {
          if (services.chatRealtimeSvc && services.chatRealtimeSvc.setEnabled) services.chatRealtimeSvc.setEnabled(!!syncRealtimeToggle.checked);
        } catch (e) { swallow("ui.settings.sync", e); }
        refreshSyncUI();
      });
    }
    win.on("chat-realtime-status", function () {
      try {
        refreshSyncUI();
      } catch (e) { swallow("ui.settings.sync", e); }
    });

    if (services.syncSvc && services.syncSvc.onStatus) {
      services.syncSvc.onStatus((st, detail) => {
        if (!syncStatusEl) return;
        if (st === "syncing") syncStatusEl.textContent = "同步中…";
        else if (st === "synced") {
          const size = detail && detail.size ? " (" + (detail.size / 1024).toFixed(1) + "KB)" : "";
          syncStatusEl.textContent = "同步完成 " + fmtTime(Date.now()) + size;
        } else if (st === "restored") {
          syncStatusEl.textContent = "已从云端还原，即将刷新页面…";
        } else if (st === "error") {
          syncStatusEl.textContent = "错误：" + ((detail && detail.message) || "同步失败");
        }
      });
    }

    dom.on(syncEnableToggle, "change", async () => {
      if (!services.syncSvc || !services.authSvc) return;
      if (syncEnableToggle.checked) {
        if (!services.authSvc.getToken()) {
          try {
            const pw = await services.authSvc.promptForPassword({
              title: "启用云同步",
              hint: "输入 Cloudflare Secret <code>CHAT_PASSWORD</code> 的值。密码会保存在本地浏览器，下次自动登录。",
            });
            services.authSvc.setToken(pw);
          } catch {
            syncEnableToggle.checked = false;
            return;
          }
        }
        services.syncSvc.setSyncEnabled(true);
        refreshAuthUI();
        refreshSyncUI();
        services.syncSvc.pullOnStartup();
        try {
          if (services.chatRealtimeSvc && services.chatRealtimeSvc.start) services.chatRealtimeSvc.start();
        } catch (e) { swallow("ui.settings.sync", e); }
      } else {
        services.syncSvc.setSyncEnabled(false);
        try {
          if (services.chatRealtimeSvc && services.chatRealtimeSvc.stop) services.chatRealtimeSvc.stop();
        } catch (e) { swallow("ui.settings.sync", e); }
        refreshSyncUI();
      }
    });

    dom.on(syncNowBtn, "click", async () => {
      // Button-level feedback: the old button gave none (only a small status line), which looked
      // like nothing happened. Not signed in is called out explicitly.
      const sync = services.syncSvc;
      if (!sync) {
        await ui.alert("云同步模块未就绪");
        return;
      }
      const st = sync.getStatus ? sync.getStatus() : null;
      if (!st || !st.hasToken) {
        await ui.alert("请先在上方打开「启用云同步」并输入密码,再点立即同步");
        return;
      }
      const _old = syncNowBtn.innerHTML;
      syncNowBtn.disabled = true;
      syncNowBtn.textContent = "上传中…";
      try {
        await sync.pushNow();
        // pushNow only carries the main blob; chat goes through /sync/chat. Character cards are in
        // the unified store (D1 is the sync), so no pushCharsNow call remains.
        const _chat = sync.pushChatNow ? await sync.pushChatNow() : null;
        // Report faithfully: a chat channel that is off or failed must not look like "synced".
        const _when = new Date().toLocaleString("zh-CN", { hour12: false });
        if (_chat && _chat.skipped === "chat-off") {
          syncNowBtn.textContent = "✓ 已上传(不含对话)";
          if (syncStatusEl) syncStatusEl.textContent = "对话历史未同步，本次只上传了设置与资料 · " + _when;
        } else if (_chat && _chat.skipped === "sync-off") {
          syncNowBtn.textContent = "✓ 已上传(不含对话)";
          if (syncStatusEl) syncStatusEl.textContent = "未启用云同步/缺密码:对话未同步，" + _when;
        } else if (_chat && _chat.error) {
          syncNowBtn.textContent = "部分失败";
          if (syncStatusEl) syncStatusEl.textContent = "其余数据已同步,对话同步失败:" + _chat.error + "，" + _when;
        } else {
          syncNowBtn.textContent = "✓ 已上传";
          if (syncStatusEl) syncStatusEl.textContent = "上传完成(含对话 " + ((_chat && _chat.slots) || 0) + " 条会话)，" + _when;
        }
      } catch (e) {
        syncNowBtn.textContent = "上传失败";
        await ui.alert("上传失败: " + ((e && e.message) || e));
      } finally {
        setTimeout(function () {
          domSvc.setHtml(syncNowBtn, domSvc.htmlTrusted(_old, "snapshot:element-markup"));
          syncNowBtn.disabled = false;
        }, 1800);
      }
    });
    if (syncPullBtn) {
      dom.on(syncPullBtn, "click", async () => {
        const sync = services.syncSvc;
        if (!sync) {
          await ui.alert("云同步模块未就绪");
          return;
        }
        const st = sync.getStatus ? sync.getStatus() : null;
        if (!st || !st.hasToken) {
          await ui.alert("请先在上方打开「启用云同步」并输入访问码");
          return;
        }
        const _old = syncPullBtn.innerHTML;
        syncPullBtn.disabled = true;
        syncPullBtn.textContent = "刷新中…";
        try {
          // Main data: pullOnStartup restores and reloads when the cloud is newer (expected).
          await sync.pullOnStartup();
          // Force refresh runs the full 3-way merge (not the realtime event replay): that is what
          // "align" means.
          const c = sync.pullChatNow ? await sync.pullChatNow({ full: true }) : null;
          const _when = new Date().toLocaleString("zh-CN", { hour12: false });
          if (c && c.skipped === "chat-off") {
            syncPullBtn.textContent = "✓ 已刷新(不含对话)";
            if (syncStatusEl) syncStatusEl.textContent = "对话同步被旧开关关闭过，未拉取对话，" + _when;
          } else if (c && c.error) {
            syncPullBtn.textContent = "部分失败";
            if (syncStatusEl) syncStatusEl.textContent = "主数据已对齐，对话拉取失败:" + c.error + "，" + _when;
          } else {
            syncPullBtn.textContent = "✓ 已刷新";
            if (syncStatusEl) syncStatusEl.textContent = "已与云端对齐，" + _when;
          }
        } catch (e) {
          syncPullBtn.textContent = "拉取失败";
          await ui.alert("拉取失败: " + ((e && e.message) || e));
        } finally {
          setTimeout(function () {
            domSvc.setHtml(syncPullBtn, domSvc.htmlTrusted(_old, "snapshot:element-markup"));
            syncPullBtn.disabled = false;
          }, 1800);
        }
      });
    }
    if (syncExportBtn) {
      dom.on(syncExportBtn, "click", async () => {
        const sync = services.syncSvc;
        if (!sync) return;
        try {
          await sync.exportJSON();
        } catch (e) {
          await ui.alert("导出失败: " + e.message);
        }
      });
    }
    if (syncImportBtn) dom.on(syncImportBtn, "click", () => syncImportFile && syncImportFile.click());
    if (syncImportFile) {
      dom.on(syncImportFile, "change", async (e) => {
        const input = dom.of(e.target);
        const file = input && input.files && input.files[0];
        if (!file) return;
        if (!(await ui.confirm("导入将覆盖本地所有数据（角色卡 / 历史 / 指令模块 / 费用日志）。确认？", { title: "导入备份", okText: "覆盖导入", danger: true }))) {
          syncImportFile.value = "";
          return;
        }
        try {
          await services.syncSvc.importJSON(file);
          await ui.alert("导入成功，即将刷新页面…", { okText: "好" });
          setTimeout(() => win.reload(), 400);
        } catch (err) {
          await ui.alert("导入失败: " + err.message);
        }
        syncImportFile.value = "";
      });
    }

    if (authLoginBtn) {
      dom.on(authLoginBtn, "click", async () => {
        if (!services.authSvc) return;
        try {
          const pw = await services.authSvc.promptForPassword({
            title: "输入访问码",
            hint: "输入访问码（与私密模式解锁时相同）。",
          });
          if (!pw) return;
          services.authSvc.setToken(pw);
          try {
            localStorage.setItem("cfw_unlocked_v1", "1");
            localStorage.setItem("cfw_unlock_token_v1", pw);
            localStorage.setItem("cfw_nsfw_mode_v1", "3");
            localStorage.setItem("cfw_auth_token_v1", pw);
          } catch (e) { swallow("ui.settings.sync", e); }
          win.reload();
        } catch (e) { swallow("ui.settings.sync", e); }
      });
    }

    if (authLogoutBtn) {
      dom.on(authLogoutBtn, "click", async () => {
        if (!services.authSvc) return;
        if (!(await ui.confirm("退出登录会清除本地访问码、退出私密模式，并关闭云同步。确认？", { title: "退出登录", okText: "退出", danger: true }))) return;
        services.authSvc.clearToken();
        if (services.syncSvc) services.syncSvc.setSyncEnabled(false);
        try {
          localStorage.removeItem("cfw_unlocked_v1");
          localStorage.removeItem("cfw_unlock_token_v1");
          localStorage.removeItem("cfw_nsfw_mode_v1");
          localStorage.removeItem("cfw_dev_mode_v1");
        } catch (e) { swallow("ui.settings.sync", e); }
        refreshAuthUI();
        refreshSyncUI();
        setTimeout(function () {
          win.reload();
        }, 250);
      });
    }
  }

  /**
   * Think-display row. The host is the display card; the fallbacks keep old pages working (local
   * history card, then the persona textarea) so the row never disappears. The three modes and the
   * storage key live in services/chat/reasoning.ts; this row only renders options and callbacks.
   */
  function setupThinkDisplaySetting(): void {
    if (dom.byId("thinkDisplaySel")) return;
    const reasoning = services.reasoning;
    const fontEl = dom.byId("chatFontSizeRange");
    const displayCard = fontEl ? dom.closest(fontEl, ".card") : null;
    const displayTip = displayCard ? dom.q(displayCard, ".settings-tip") : null;
    const localHistoryCard = dom.byId("localHistoryCard");
    const customPromptEl = dom.byId("customPrompt");
    const legacyHost = (localHistoryCard && dom.parent(localHistoryCard)) || (customPromptEl && dom.parent(customPromptEl));
    const host = displayCard || legacyHost;
    if (!host) return;
    const wrap = dom.make("div");
    // A full row: as a third flex item next to a long label and a button it was squeezed into a
    // one-or-two-character column on narrow widths.
    wrap.className = "setting-row think-display-row rowline";
    wrap.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;font-size:14px;";
    const label = dom.make("span");
    label.textContent = "思考过程显示";
    label.style.whiteSpace = "nowrap";
    label.title = "解限/思考模式下模型产生的思考内容如何呈现";
    const sel = dom.make("select");
    sel.id = "thinkDisplaySel";
    sel.style.cssText = "padding:4px 8px;border-radius:6px;";
    const MODES = (reasoning && reasoning.THINK_DISPLAY_MODES) || [{ value: "collapse", label: "折叠(默认)" }];
    MODES.forEach((m) => {
      const o = dom.make("option");
      o.value = Array.isArray(m) ? m[0] : m.value;
      o.textContent = Array.isArray(m) ? m[1] : m.label;
      sel.appendChild(o);
    });
    function getVal(): string {
      return reasoning.getThinkDisplay();
    }
    sel.value = getVal();
    dom.on(sel, "change", () => {
      reasoning.setThinkDisplay(sel.value);
      const app = services.hostApi && services.hostApi.app;
      if (app && app.applyAllThinkDisplay) {
        app.applyAllThinkDisplay();
      } else {
        dom.all(dom.doc, ".reasoning-block").forEach((el) => {
          try {
            if (app && app.applyThinkDisplay) app.applyThinkDisplay(el);
          } catch (e) { swallow("ui.settings.sync", e); }
        });
      }
    });
    wrap.appendChild(label);
    wrap.appendChild(sel);
    // Placement: inside the display card, before the tip (end of the controls, after font-size /
    // font / the two toggles); no tip means append to the card. The fallback host keeps the old
    // "after the row that holds the switch" placement.
    if (displayCard) {
      if (displayTip) displayCard.insertBefore(wrap, displayTip);
      else displayCard.appendChild(wrap);
    } else if (host.classList && host.classList.contains("rowline") && dom.parent(host)) {
      dom.parent(host).insertBefore(wrap, dom.next(host));
    } else {
      host.appendChild(wrap);
    }
  }

  /**
   * Re-read the synced controls after an external change (cloud restore / another tab). Cards mount
   * once, so without this pass the panel would show "off" while the cloud says "on". The list and
   * the "missing means on" rule live in services/ui/settings.ts (SYNCED_CONTROLS /
   * syncedCheckboxChecked); this function only walks it and writes the DOM.
   */
  function syncSettingsControlsFromLS(): void {
    if (!dom.byId("settingsMask")) return;
    SYNCED_CONTROLS.forEach(function (pair) {
      const el = dom.byId(pair[0]);
      if (!el) return;
      try {
        const v = localStorage.getItem(pair[1]);
        if (el.type === "checkbox") el.checked = syncedCheckboxChecked(v);
        else if (v != null) el.value = v;
      } catch (e) { swallow("ui.settings.sync", e); }
    });
    // Selects have per-control value domains and defaults, so they are re-read individually.
    try {
      const ag = dom.byId("agentWorkMode");
      const w = localStorage.getItem(SETTINGS_PAGE_KEYS.agentWorkMode);
      if (ag && w) ag.value = w;
    } catch (e) { swallow("ui.settings.sync", e); }
    try {
      const at = dom.byId("agentToolsSel");
      const t = localStorage.getItem(SETTINGS_PAGE_KEYS.agentTools);
      if (at && t) at.value = t;
    } catch (e) { swallow("ui.settings.sync", e); }
  }

  return {
    initSyncChatToggle: initSyncChatToggle,
    initSyncWipeBtn: initSyncWipeBtn,
    initCloudExcludeSection: initCloudExcludeSection,
    setupSyncAuthUI: setupSyncAuthUI,
    setupThinkDisplaySetting: setupThinkDisplaySetting,
    syncSettingsControlsFromLS: syncSettingsControlsFromLS,
    refreshAuthUI: refreshAuthUI,
    refreshSyncUI: refreshSyncUI,
  };
}
