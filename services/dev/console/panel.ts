/**
 * The Dev Panel: the mask + dialog shell, the record list, the five inspector tabs and every
 * clipboard action.
 *
 * Why the markup lives here and not in the adapter: the panel is the console's product surface, and
 * its HTML is load-bearing (the `data-*` attributes are the click contract). Splitting the shell from
 * the inspector would put the tab buttons and the tab bodies in two files that must agree on five
 * string ids. One factory keeps them together; the adapter only calls `openPanel()`.
 *
 * Kept from the wiring: the sampling-override / fault-injection / HUD-switch block is NOT rendered.
 * The original called a `dtHud()` that no longer exists, so that section threw and the panel
 * swallowed it — dead UI since the slim-down. Re-enabling it is a product decision, not a migration.
 * @module services/dev/console/panel
 */
import type { DevDeps } from "./deps";
import type { DevIo } from "./io";
import type { DevLate, DevState } from "./state";
import type { DevHandle } from "./handle";
import type { CaptureEntry } from "../console";
import { MAX_PAYLOADS, DEV_DEBUG_KEY, IO_RECORD_KEY, captureAt, captureCount, estCostCNY, historyCount, selectCapture, selectedCapture, selectedIndex } from "../console";
import { numOr, recOf, strOf } from "./values";

/** What the rest of the slice calls on the panel. */
export interface DevPanel {
  openPanel(): void;
  renderPanel(): void;
}

/** The shared escaper is a boot prerequisite (escape.js loads earlier); a missing one is fatal. */
function escOf(deps: DevDeps): (value: unknown) => string {
  const svc = deps.services.escape;
  if (!svc) throw new Error("dev console needs window.escapeSvc");
  return svc.esc;
}

/**
 * Build the panel.
 * @param deps - platform ports.
 * @param state - the mask, the inspector tab and the last store error.
 * @param handle - the frozen devSvc handle (debug toggle, disable).
 * @param io - record-on flag, history reload and clear.
 * @param late - exporters and the toast, filled before the panel can open.
 * @returns The open/render entry points.
 */
export function createDevPanel(deps: DevDeps, state: DevState, handle: DevHandle, io: DevIo, late: DevLate): DevPanel {
  const esc = escOf(deps);

  function fmtBytes(n: unknown): string {
    const v = numOr(n, 0);
    if (v < 1024) return v + "B";
    if (v < 1048576) return (v / 1024).toFixed(1) + "KB";
    return (v / 1048576).toFixed(2) + "MB";
  }

  // Restored records can be days old; raw seconds are unreadable past a minute.
  function agoStr(at: unknown): string {
    const s = Math.max(0, Math.floor((deps.win.now() - numOr(at, 0)) / 1000));
    if (s < 60) return s + "s 前";
    if (s < 3600) return Math.floor(s / 60) + "m 前";
    if (s < 86400) return Math.floor(s / 3600) + "h 前";
    return Math.floor(s / 86400) + "d 前";
  }

  function kvRow(k: string, v: unknown): string {
    return '<div style="display:flex;justify-content:space-between;gap:10px;padding:3px 0;border-bottom:1px solid rgba(127,127,127,.12);"><span style="color:var(--muted);">' + esc(k) + '</span><span style="text-align:right;word-break:break-all;max-width:62%;">' + esc(v) + "</span></div>";
  }

  function preBox(s: unknown, mh?: number): string {
    return '<pre style="background:var(--bg,#000);color:inherit;padding:12px;border-radius:10px;border:1px solid var(--border,#242424);max-height:' + (mh || 360) + 'px;overflow:auto;white-space:pre-wrap;word-break:break-all;font-size:11px;line-height:1.55;font-family:ui-monospace,Menlo,Consolas,monospace;">' + esc(s) + "</pre>";
  }

  function estCost(model: unknown, usage: unknown): number | null {
    return estCostCNY(model, usage, deps.services.pricing);
  }

  function inspectorBody(lp: CaptureEntry | null): string {
    if (!lp) return "";
    const tab = state.inspectTab;
    const pay = recOf(lp.payload);
    const dbg = lp.dbg ? recOf(lp.dbg) : null;
    const ms = numOr(lp.ms, 0);
    const bytes = numOr(lp.bytes, 0);
    const content = strOf(lp.content);
    const reasoning = strOf(lp.reasoning);
    const raw = strOf(lp.raw);
    if (tab === "overview") {
      const u = lp.usage ? recOf(lp.usage) : null;
      const secs = ms ? ms / 1000 : 0;
      const msgCount = numOr(lp.msgCount, 0);
      const tokenEstimate = numOr(lp.tokenEstimate, 0);
      const ttfb = numOr(lp.ttfb, 0);
      let html = '<div style="font-size:12px;line-height:1.6;">';
      html += kvRow("模型", String(pay.model || "—") + "  (" + String(pay.mode || "?") + ")");
      if (dbg) html += kvRow("上游 / 解锁", String(dbg.upstream || "?") + " · " + (dbg.unlocked ? "已解锁" : "锁定态"));
      html += kvRow("思考", dbg ? dbg.thinking : (pay.thinking || "—"));
      html += kvRow("请求体体积", fmtBytes(lp.requestBytes || 0));
      html += kvRow("消息数 / token估算", msgCount + " 条 / ≈" + tokenEstimate);
      html += kvRow("Worker 流模式", lp.debugStream ? "调试包装" : "纯透传");
      html += kvRow("TTFB 首字节", ttfb ? ttfb + "ms" : "—");
      html += kvRow("总耗时", ms ? ms + "ms" : (lp.done ? "—" : "进行中…"));
      if (lp.error) html += kvRow("流式/网络错误", lp.error);
      if (u && u.completion_tokens && secs) html += kvRow("输出速度", (numOr(u.completion_tokens, 0) / secs).toFixed(1) + " tok/s");
      else if (content && secs) html += kvRow("输出速度", (content.length / secs).toFixed(1) + " 字/s");
      html += kvRow("流分块数", lp.chunks != null ? String(lp.chunks) : "—");
      html += kvRow("响应字节", fmtBytes(bytes));
      if (lp.status && Number(lp.status) >= 400 && raw) html += '<div style="color:#e8607d;margin-top:8px;font-size:11px;">HTTP 错误响应体</div>' + preBox(raw.slice(0, 12000), 180);
      html += kvRow("正文 / 思考 字数", (content ? content.length : 0) + " / " + (reasoning ? reasoning.length : 0));
      if (u) {
        const cached = numOr(u.prompt_cache_hit_tokens, 0);
        const prompt = numOr(u.prompt_tokens, 0);
        const rate = prompt ? Math.round(cached / prompt * 100) : 0;
        html += kvRow("Token", "prompt " + prompt + " · completion " + numOr(u.completion_tokens, 0) + " · total " + numOr(u.total_tokens, 0));
        html += kvRow("缓存命中", cached + " / " + prompt + " prompt (" + rate + "%)");
        const c = estCost(pay.model, u);
        if (c != null) html += kvRow("本条估算费用", "¥" + c.toFixed(5));
      } else {
        html += '<div style="color:var(--muted);margin-top:6px;">usage 未捕获(免费/NVIDIA 路径常不回 usage,或仍在流式)。</div>';
      }
      if (dbg && dbg.flags) {
        const f = recOf(dbg.flags);
        html += '<div style="margin-top:8px;color:var(--muted);">服务端实际标志位</div>';
        html += kvRow("基座提示词", f.useBuiltinPersona ? "ON" : "OFF");
        html += kvRow("回复风格 / profile", String(f.replyStyle || "default") + " / " + String(f.promptProfile || "?"));
        html += kvRow("system 装配", String(dbg.sysParts) + " · " + String(dbg.sysChars) + " 字 · " + String(dbg.msgCount) + " 条消息");
      } else {
        html += '<div style="margin-top:8px;color:var(--muted);">未拿到服务端装配快照(需已解锁本人;dev 面板会自动带 _debugEcho,worker 只反射不改)。</div>';
      }
      html += "</div>";
      return html;
    }
    if (tab === "request") {
      return '<div style="color:var(--muted);font-size:11px;margin-bottom:6px;">前端实际 POST /api/chat 的 body(含 dev 注入的 _debugEcho / 采样覆盖):</div>' + preBox(JSON.stringify(pay, null, 2), 420) + '<div style="display:flex;gap:6px;margin-top:8px;"><button class="dev-btn" data-copy-payload>复制 body JSON</button><button class="dev-btn" data-copy-curl>复制 cURL</button></div>';
    }
    if (tab === "assembled") {
      if (!dbg) return '<div style="color:var(--muted);font-size:12px;padding:12px;background:var(--bubble-ai,#0a0a0a);border-radius:10px;border:1px dashed var(--border,#333);">这条没有服务端装配快照。<br><br>真实 prompt 回显仅对「已解锁(掌握访问码)的本人」生效——dev 面板自动带 _debugEcho,worker 只反射不改任何 prompt。锁定态不回显(伪装态不给装配快照)。<br><br>先解锁(连点版本号 7 下输入访问码)再发一条。</div>';
      let html2 = '<div style="color:var(--muted);font-size:11px;margin-bottom:6px;">服务端真正拼好、喂给模型的 system(' + String(dbg.sysChars) + ' 字 · ' + String(dbg.sysParts) + '):</div>' + preBox(dbg.systemContent || "", 300) + '<button class="dev-btn" data-copy-sys style="margin:8px 0;">复制 system</button>';
      html2 += '<div style="color:var(--muted);font-size:11px;margin:10px 0 6px;">最终 messages 数组(' + String(dbg.msgCount) + ' 条,第 0 条即上面 system):</div><div style="display:flex;flex-direction:column;gap:6px;">';
      const msgs = Array.isArray(dbg.messages) ? dbg.messages : [];
      msgs.forEach(function (m, i) {
        const mr = recOf(m);
        const role = mr.role ? String(mr.role) : "?";
        const col = role === "system" ? "#c39bd3" : role === "user" ? "#7fb3d5" : role === "assistant" ? "#7dcea0" : "#aaa";
        const c = typeof mr.content === "string" ? mr.content : JSON.stringify(mr.content);
        html2 += '<details style="border:1px solid var(--border,#242424);border-radius:8px;overflow:hidden;"><summary style="padding:6px 10px;cursor:pointer;font-size:11px;"><span style="color:' + col + ';font-weight:600;">#' + i + ' ' + esc(role) + '</span> <span style="color:var(--muted);">· ' + (c ? c.length : 0) + ' 字</span></summary>' + preBox(c || "", 240) + "</details>";
      });
      html2 += "</div>";
      return html2;
    }
    if (tab === "stream") {
      let html3 = '<div style="color:var(--muted);font-size:11px;margin-bottom:4px;">reasoning_content 流(模型思考 · ' + (reasoning ? reasoning.length : 0) + ' 字):</div>' + preBox(reasoning || "(无)", 200);
      html3 += '<div style="color:var(--muted);font-size:11px;margin:10px 0 4px;">content 流(正文原始 · 未清洗 · ' + (content ? content.length : 0) + ' 字):</div>' + preBox(content || "(无)", 240);
      html3 += '<div style="display:flex;gap:6px;margin:8px 0;"><button class="dev-btn" data-copy-content>复制原始正文</button><button class="dev-btn" data-copy-reason>复制思考</button></div>';
      html3 += '<details style="margin-top:6px;"><summary style="cursor:pointer;font-size:11px;color:var(--muted);">原始 SSE 字节流(' + fmtBytes(bytes) + ' · ' + (lp.chunks || 0) + ' 块)</summary>' + preBox(raw.slice(0, 40000), 300) + "</details>";
      return html3;
    }
    if (tab === "pipeline") {
      if (!deps.services.pipeline) return '<div style="color:var(--muted);font-size:12px;padding:12px;">清洗管线探针未就绪(app.js pipeline 未加载)。</div>';
      if (!content) return '<div style="color:var(--muted);font-size:12px;padding:12px;">这条还没有正文输出可追踪。</div>';
      let tr;
      try {
        tr = deps.services.pipeline.trace(content, { wechat: pay.replyStyle === "wechat" });
      } catch (e) {
        return '<div style="color:#f66;">trace 失败: ' + esc(String(e)) + "</div>";
      }
      let html4 = '<div style="color:var(--muted);font-size:11px;margin-bottom:8px;">原始正文依次跑过清洗各级——<span style="color:#e8607d;">红=该级裁掉</span>、<span style="color:#5ec98a;">绿=新增/改写</span>。重点看正文在哪一级被吃掉。</div>';
      (tr.stages || []).forEach(function (s, i) {
        const dc = s.delta < 0 ? "#e8607d" : s.delta > 0 ? "#5ec98a" : "var(--muted)";
        html4 += '<div style="border:1px solid var(--border,#242424);border-radius:10px;padding:10px 12px;margin-bottom:8px;"><div style="display:flex;justify-content:space-between;gap:8px;align-items:center;"><span style="font-weight:600;font-size:12px;">' + i + ". " + esc(s.name) + '</span><span style="font-size:11px;color:' + dc + ';">' + s.chars + " 字 (" + (s.delta > 0 ? "+" : "") + s.delta + ")</span></div>";
        if (s.note) html4 += '<div style="color:var(--muted);font-size:10px;margin:2px 0 6px;">' + esc(s.note) + "</div>";
        if (s.removed) html4 += '<div style="font-size:11px;margin-top:4px;"><span style="color:#e8607d;">− 裁掉:</span> <span style="background:rgba(232,96,125,.12);padding:1px 4px;border-radius:4px;white-space:pre-wrap;word-break:break-all;">' + esc(s.removed.slice(0, 600)) + (s.removed.length > 600 ? "…" : "") + "</span></div>";
        if (s.added) html4 += '<div style="font-size:11px;margin-top:4px;"><span style="color:#5ec98a;">+ 新增:</span> <span style="background:rgba(94,201,138,.12);padding:1px 4px;border-radius:4px;word-break:break-all;">' + esc(s.added.slice(0, 600)) + "</span></div>";
        if (s.captured) html4 += '<div style="font-size:11px;margin-top:4px;color:var(--muted);">↳ 归档进思考折叠块: ' + esc(s.captured.slice(0, 300)) + (s.captured.length > 300 ? "…" : "") + "</div>";
        html4 += "</div>";
      });
      if (tr.inlineThink) html4 += '<div style="color:var(--muted);font-size:11px;margin-top:4px;">内联 think 捕获: ' + esc(tr.inlineThink.slice(0, 300)) + (tr.inlineThink.length > 300 ? "…" : "") + "</div>";
      html4 += '<div style="margin-top:8px;font-size:11px;"><b>最终正文(' + (tr.finalBody ? tr.finalBody.length : 0) + " 字)</b></div>" + preBox(tr.finalBody || "", 200);
      return html4;
    }
    return "";
  }

  function renderPanel(): void {
    const p = deps.dom.byId("dev-panel");
    if (!p) return;
    const lp = selectedCapture();
    const h: string[] = [];
    h.push('<div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:16px;border-bottom:1px solid var(--border,#2a2a2a);padding-bottom:12px;"><h3 style="margin:0;font-size:15px;font-weight:700;letter-spacing:.02em;display:flex;align-items:center;gap:9px;color:inherit;"><svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.4 2.4-2-2z"/></svg>Dev Panel</h3><button data-close style="background:var(--bubble-ai,#141414);color:inherit;border:1px solid var(--border,#2a2a2a);border-radius:8px;padding:5px 12px;font-size:12px;cursor:pointer;">关闭</button></div>');
    h.push('<div style="margin-bottom:12px;padding:14px 16px;background:var(--bubble-ai,#101010);border:1px solid var(--border,#242424);border-radius:14px;"><label style="display:flex;gap:8px;align-items:center;cursor:pointer;"><input type="checkbox" ' + (handle.debug ? "checked" : "") + ' data-debug-toggle><span>Console verbose log <code style="font-size:11px;background:rgba(127,127,127,.16);padding:1px 6px;border-radius:5px;">debug 开关</code></span></label></div>');
    // Cloud sync status + KV quota readout (read-only mirror of the sync engine's state).
    const ss = deps.services.syncStatus();
    if (ss) {
      const quotaColor = ss.pushCount >= 800 ? "#f60" : ss.pushCount >= 500 ? "#fc0" : "#888";
      h.push('<div style="margin-bottom:12px;padding:14px 16px;background:var(--bubble-ai,#101010);border:1px solid var(--border,#242424);border-radius:14px;font-size:12px;line-height:1.7;"><div style="color:inherit;font-weight:600;margin-bottom:4px;letter-spacing:.02em;">云同步状态</div><div>启用: <code>' + (ss.enabled ? "YES" : "NO") + "</code> · 暂停: <code>" + (ss.paused ? "YES" : "NO") + "</code> · 同步聊天: <code>" + (ss.includeChat ? "YES" : "NO") + '</code></div><div>今日 push: <code style="color:' + quotaColor + ';">' + ss.pushCount + "</code> / 1000 (Cloudflare KV 免费层)</div></div>");
    }
    h.push('<div style="margin-bottom:12px;display:flex;gap:8px;flex-wrap:wrap;"><button class="dev-btn" data-export-cfw>复制 cfw_* localStorage</button><button class="dev-btn" data-export-all>复制全部 localStorage</button><button class="dev-btn danger" data-disable>关闭开发者模式</button></div>');
    const histN = historyCount();
    h.push('<div style="margin:4px 0 8px;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;"><span style="font-weight:700;font-size:11px;letter-spacing:.06em;text-transform:uppercase;color:var(--muted,#9a9aab);">请求 I/O 探查 · 最近 ' + captureCount() + "/" + MAX_PAYLOADS + " 条" + (histN ? "（⟲ 落盘恢复 " + histN + " 条）" : "") + '</span><span style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">' + (captureCount() ? '<button class="dev-btn" data-export-records style="font-size:11px;padding:4px 10px;">导出全部记录</button>' : "") + '<label style="display:flex;gap:5px;align-items:center;font-size:11px;color:var(--muted,#9a9aab);cursor:pointer;" title="写进本机 IndexedDB（最近 50 条），刷新后打开面板仍在；不进云同步"><input type="checkbox" data-io-record ' + (io.recordOn() ? "checked" : "") + ' style="accent-color:var(--btn-bg,#9aa3ff);">落盘</label><button class="dev-btn" data-clear-hist style="font-size:11px;padding:4px 10px;">清空落盘</button></span></div>');
    if (state.ioErr) h.push('<div style="margin:0 0 8px;font-size:11px;color:#e8a33d;">⚠ ' + esc(state.ioErr) + "</div>");
    if (!captureCount()) {
      h.push('<div style="color:var(--muted);font-size:12px;padding:12px;background:var(--bubble-ai,#0a0a0a);border-radius:10px;border:1px dashed var(--border,#333);">暂未捕获。发一条消息后再来——只拦 /api/chat:出站 body、入站 SSE 流(逐块/TTFB/usage)、服务端真实装配、正文清洗管线。</div>');
    } else {
      h.push('<div data-req-list style="display:flex;flex-direction:column;gap:3px;margin-bottom:10px;max-height:130px;overflow:auto;">');
      for (let i = captureCount() - 1; i >= 0; i--) {
        const e = captureAt(i);
        if (!e) continue;
        const mdl = recOf(e.payload).model || "—";
        const st = e.done ? (((e.status == null ? "" : ("HTTP " + String(e.status))) + (e.ms ? (" · " + String(e.ms) + "ms") : "")).trim() || "完成") : "进行中…";
        const isSel = i === selectedIndex();
        h.push('<button class="dev-btn" data-req="' + i + '" style="justify-content:space-between;' + (isSel ? "border-color:var(--btn-bg,#9aa3ff);background:rgba(127,127,127,.24);" : "") + '"><span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;max-width:50%;">' + (e.fromHist ? "⟲ " : "") + "#" + (i + 1) + " " + esc(String(mdl)) + '</span><span style="color:var(--muted);font-size:10px;white-space:nowrap;">' + agoStr(e.at) + " · " + esc(st) + (e.dbg ? " · 装配✓" : "") + (e.truncated ? " · 已截断" : "") + "</span></button>");
      }
      h.push("</div>");
      const TABS: Array<[string, string]> = [["overview", "概览"], ["request", "出站请求"], ["assembled", "真实Prompt"], ["stream", "入站流"], ["pipeline", "清洗管线"]];
      h.push('<div data-itabs style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:10px;border-bottom:1px solid var(--border,#242424);padding-bottom:8px;">');
      for (const tb of TABS) {
        h.push('<button class="dev-btn" data-itab="' + tb[0] + '" style="' + (state.inspectTab === tb[0] ? "border-color:var(--btn-bg,#9aa3ff);background:rgba(127,127,127,.24);font-weight:600;" : "") + '">' + tb[1] + "</button>");
      }
      h.push("</div>");
      h.push(inspectorBody(lp));
    }
    h.push('<style>#dev-panel,#dev-panel *{box-sizing:border-box;}#dev-panel code{color:inherit;}#dev-panel select,#dev-panel input,#dev-panel textarea{max-width:100%;}#dev-panel .dev-btn{display:inline-flex;align-items:center;gap:6px;background:rgba(127,127,127,.14);color:inherit;border:1px solid rgba(127,127,127,.3);border-radius:8px;padding:6px 12px;font-size:12px;cursor:pointer;transition:background .15s,border-color .15s;}#dev-panel .dev-btn:hover{background:rgba(127,127,127,.24);border-color:rgba(127,127,127,.5);}#dev-panel .dev-btn.danger{border-color:rgba(232,96,125,.4);background:rgba(232,96,125,.12);color:#e8607d;}#dev-panel .dev-btn.danger:hover{background:rgba(232,96,125,.22);border-color:rgba(232,96,125,.6);}#dev-panel input[type=checkbox]{accent-color:var(--btn-bg,#9aa3ff);}@media(max-width:640px){#dev-panel-mask{padding:0!important;align-items:stretch!important;height:100vh!important;height:100dvh!important;}#dev-panel{max-width:100%!important;width:100%!important;max-height:100vh!important;max-height:100dvh!important;height:100vh!important;height:100dvh!important;border-radius:0!important;border:none!important;padding:16px 14px calc(40px + env(safe-area-inset-bottom))!important;-webkit-overflow-scrolling:touch;overscroll-behavior:contain;}}</style>');
    p.innerHTML = h.join("");

    const q = function (selector: string): HTMLElement | null {
      return p.querySelector<HTMLElement>(selector);
    };
    const closeBtn = q("[data-close]");
    if (closeBtn) closeBtn.addEventListener("click", function () { if (state.mask) state.mask.style.display = "none"; });
    const debugToggle = q("[data-debug-toggle]");
    if (debugToggle) debugToggle.addEventListener("change", function (e) { handle.debug = deps.dom.checked(e); deps.storage.set(DEV_DEBUG_KEY, handle.debug ? "1" : "0"); });
    const exportCfw = q("[data-export-cfw]");
    if (exportCfw) exportCfw.addEventListener("click", function () { const o = late.exportCfwLs ? late.exportCfwLs() : {}; if (late.toast) late.toast("已复制 cfw_* · " + Object.keys(o).length + " 项", 1200); });
    const exportAll = q("[data-export-all]");
    if (exportAll) exportAll.addEventListener("click", function () { const o = late.exportAllLs ? late.exportAllLs() : {}; if (late.toast) late.toast("已复制全部 · " + Object.keys(o).length + " 项", 1200); });
    const exportRecords = q("[data-export-records]");
    if (exportRecords) exportRecords.addEventListener("click", function () { if (late.exportAllRecords) late.exportAllRecords(); });
    const ioRecord = q("[data-io-record]");
    if (ioRecord) ioRecord.addEventListener("change", function (e) {
      const on = deps.dom.checked(e);
      try { deps.storage.set(IO_RECORD_KEY, on ? "1" : "0"); } catch (e) { swallow("dev.console.panel", e); }
      if (late.toast) late.toast(on ? "I/O 记录会落盘(刷新后仍在)" : "I/O 记录只留在内存", 1600);
    });
    const clearHist = q("[data-clear-hist]");
    if (clearHist) clearHist.addEventListener("click", function () { if (deps.win.confirm("清空本机落盘的 I/O 记录?(本次会话在内存里的不受影响)")) io.clear(); });
    const disableBtn = q("[data-disable]");
    if (disableBtn) disableBtn.addEventListener("click", function () { if (deps.win.confirm("关闭开发者模式并刷新?")) handle.disable(); });
    const copyPayload = q("[data-copy-payload]");
    if (copyPayload) copyPayload.addEventListener("click", function () { deps.win.clipboardWrite(JSON.stringify(lp ? lp.payload : null, null, 2)); if (late.toast) late.toast("payload 已复制", 1000); });
    const reqList = q("[data-req-list]");
    if (reqList) reqList.addEventListener("click", function (e) {
      const b = deps.dom.closest(e.target, "button[data-req]");
      if (!b) return;
      const i = parseInt(b.dataset.req || "", 10);
      if (!isNaN(i)) {
        selectCapture(i);
        renderPanel();
      }
    });
    const itabs = q("[data-itabs]");
    if (itabs) itabs.addEventListener("click", function (e) {
      const b = deps.dom.closest(e.target, "button[data-itab]");
      if (!b) return;
      state.inspectTab = b.dataset.itab || "";
      renderPanel();
    });
    const copyCurl = q("[data-copy-curl]");
    if (copyCurl) copyCurl.addEventListener("click", function () {
      const body = JSON.stringify(lp ? lp.payload : null);
      const c = "curl -X POST '" + deps.win.origin() + "/api/chat' -H 'content-type: application/json' --data '" + body.replace(/'/g, "'\\''") + "'";
      deps.win.clipboardWrite(c);
      if (late.toast) late.toast("cURL 已复制", 1000);
    });
    const copySys = q("[data-copy-sys]");
    if (copySys) copySys.addEventListener("click", function () { deps.win.clipboardWrite(strOf(recOf(lp ? lp.dbg : null).systemContent)); if (late.toast) late.toast("system 已复制", 1000); });
    const copyContent = q("[data-copy-content]");
    if (copyContent) copyContent.addEventListener("click", function () { deps.win.clipboardWrite(strOf(lp ? lp.content : "")); if (late.toast) late.toast("原始正文已复制", 1000); });
    const copyReason = q("[data-copy-reason]");
    if (copyReason) copyReason.addEventListener("click", function () { deps.win.clipboardWrite(strOf(lp ? lp.reasoning : "")); if (late.toast) late.toast("思考已复制", 1000); });
  }

  function openPanel(): void {
    if (state.mask) {
      state.mask.style.display = "flex";
      renderPanel();
      io.loadHistory().catch(function () {});
      return;
    }
    const mask = deps.dom.make("div");
    mask.id = "dev-panel-mask";
    mask.style.cssText = "position:fixed;inset:0;background:rgba(0,0,0,.5);display:flex;align-items:center;justify-content:center;z-index:99997;padding:20px;backdrop-filter:blur(6px);box-sizing:border-box;";
    const p = deps.dom.make("div");
    p.id = "dev-panel";
    p.style.cssText = "box-sizing:border-box;background:var(--bg,#0f0f0f);color:inherit;border:1px solid var(--border,#2a2a2a);border-radius:18px;padding:20px;max-width:760px;width:100%;max-height:85vh;overflow-y:auto;overflow-x:hidden;font-size:13px;line-height:1.6;box-shadow:0 30px 80px rgba(0,0,0,.5);font-family:-apple-system,'PingFang SC','Microsoft YaHei',sans-serif;";
    mask.appendChild(p);
    deps.dom.body().appendChild(mask);
    mask.addEventListener("click", function (e) { if (e.target === mask) mask.style.display = "none"; });
    state.mask = mask;
    renderPanel();
    // Restore records from the previous session into the list (once per load; re-renders itself).
    io.loadHistory().catch(function () {});
  }

  return { openPanel: openPanel, renderPanel: renderPanel };
}
