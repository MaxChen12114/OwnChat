/**
 * The chat-sync conflict panel: one modal listing every diverged conversation with both sides'
 * previews, and three buttons per row (keep local / keep remote / keep both).
 *
 * Backstory: the panel used to show a bare slot id because it called `appSvc.getConvNameForSlot` —
 * a function that never existed anywhere in the repo. It now reads the conversation registry
 * directly, so the human can tell which conversation is which. The preview is the **last** non-empty
 * message (the first is almost always the same greeting on both sides).
 *
 * After the last conflict is resolved the page reloads once: the stores have already been rewritten,
 * and a half-live UI over them is worse than a refresh.
 * @module services/ui/chat-extras/conflict
 */
import type { ChatExtrasDeps, ChatExtrasEl } from "./deps";
import { chatExtrasElOf } from "./deps";
import type { ChatExtrasApi } from "../chat-extras";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The conflict panel's surface. */
export interface ConflictPort {
  ensureStyles(): void;
  renderConflicts(): void;
  openConflictPanel(): void;
  closeConflictModal(): void;
  wireSyncConflicts(): void;
  previewOf(msgs: unknown): string;
  convMetaOf(slotKey: unknown): unknown;
  slotLabel(slotKey: unknown): string;
}

/** A record read for one conflict entry. */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    for (const [k, v] of Object.entries(value)) out[k] = v;
  }
  return out;
}

/** `msgs ? msgs.length : 0` — the count fallback when the payload carries only the array. */
function lengthOf(value: unknown): number {
  if (value && typeof value === "object" && "length" in value) return Number(value.length) || 0;
  return 0;
}

/**
 * Build the conflict panel.
 * @param deps - the slice's platform surface.
 * @param engine - the host's copy helpers (`previewOf` / `convMetaOf` / `slotLabel`).
 * @returns The panel port (the modal is built on first open, like the old lazy mask).
 */
export function createConflictPort(deps: ChatExtrasDeps, engine: ChatExtrasApi): ConflictPort {
  let mask: ChatExtrasEl | null = null;
  let list: ChatExtrasEl | null = null;
  let resolvedAny = false;

  // 2026-10-08 主题跟随修复：统一走主题变量（--bg/--border/文字继承），所有主题与明暗方案自动一致。
  function ensureStyles(): void {
    if (deps.byId("ceStyles")) return;
    const style = deps.make("style");
    style.id = "ceStyles";
    style.textContent = [
      ".ce-btn{font-size:12px;padding:6px 10px;border:1px solid rgba(127,127,127,.32);border-radius:8px;background:rgba(127,127,127,.06);color:inherit;cursor:pointer;}",
      ".ce-btn:hover{background:rgba(127,127,127,.16);}",
      ".ce-btn-primary{background:rgba(154,163,255,.16);border-color:rgba(154,163,255,.4);font-weight:600;}",
      ".ce-panel{width:min(440px,92vw);max-height:80vh;display:flex;flex-direction:column;border-radius:14px;overflow:hidden;background:var(--bg,#16161e);color:inherit;border:1px solid var(--border,rgba(127,127,127,.3));box-shadow:0 18px 50px rgba(0,0,0,.42);}",
    ].join("");
    deps.doc.head.appendChild(style);
  }

  function ensureConflictModal(): ChatExtrasEl | null {
    if (mask) return mask;
    ensureStyles();
    const created = deps.make("div");
    created.id = "ceConflictMask";
    created.style.cssText = "position:fixed;inset:0;z-index:10001;display:none;align-items:center;justify-content:center;background:rgba(0,0,0,.5);";
    const panel = deps.make("div");
    panel.className = "ce-panel";
    const head = deps.make("div");
    head.style.cssText = "display:flex;align-items:center;justify-content:space-between;gap:10px;padding:14px 16px;border-bottom:1px solid rgba(127,127,127,.18);";
    const title = deps.make("div");
    title.style.cssText = "font-weight:600;font-size:15px;";
    title.textContent = deps.t("conflict.title");
    const closeBtn = deps.make("button");
    closeBtn.className = "ce-btn";
    closeBtn.textContent = deps.t("conflict.later");
    closeBtn.addEventListener("click", () => closeConflictModal());
    head.appendChild(title);
    head.appendChild(closeBtn);
    const listEl = deps.make("div");
    listEl.style.cssText = "overflow-y:auto;padding:12px;display:flex;flex-direction:column;gap:12px;";
    const note = deps.make("div");
    note.style.cssText = "font-size:11px;opacity:.6;padding:0 16px 14px;line-height:1.6;";
    note.textContent = deps.t("conflict.note");
    panel.appendChild(head);
    panel.appendChild(listEl);
    panel.appendChild(note);
    created.appendChild(panel);
    created.addEventListener("click", (e) => {
      if (e.target === created) closeConflictModal();
    });
    const body = deps.body();
    if (body) body.appendChild(created);
    mask = created;
    list = listEl;
    return mask;
  }

  function previewOf(msgs: unknown): string {
    return engine.previewOf(msgs);
  }

  // 2026-11-13 修：旧实现调用 a.getConvNameForSlot —— 该函数全仓库根本不存在，于是冲突面板永远只
  // 显示裸 id。改为直读会话注册表。
  function convMetaOf(slotKey: unknown): unknown {
    const raw = deps.convMetaRaw();
    return raw === null ? null : engine.convMetaOf(raw, slotKey);
  }

  function slotLabel(slotKey: unknown): string {
    const raw = deps.convMetaRaw();
    if (raw === null) return deps.t("conflict.unnamed");
    return engine.slotLabel(raw, slotKey);
  }

  function renderConflicts(): void {
    const sync = deps.conflictSync();
    if (!list || !sync) return;
    const conflicts = sync.listConflicts();
    if (!conflicts.length) {
      closeConflictModal();
      if (resolvedAny) {
        resolvedAny = false;
        deps.setTimeout(() => {
          deps.reload();
        }, 300);
      }
      return;
    }
    domSvc.clear(list);
    conflicts.forEach((rawConflict) => {
      const c = recOf(rawConflict);
      const box = deps.make("div");
      box.style.cssText = "border:1px solid rgba(127,127,127,.22);border-radius:10px;padding:12px;";
      box.innerHTML =
        '<div style="font-weight:600;font-size:13px;margin-bottom:2px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">' + deps.esc(slotLabel(c.slotKey)) + '</div>' +
        '<div style="font-size:10.5px;opacity:.5;font-family:ui-monospace,Consolas,monospace;margin:0 0 8px;word-break:break-all;">' + deps.esc(c.slotKey) + (convMetaOf(c.slotKey) ? '' : deps.t('conflict.notInList')) + '</div>' +
        '<div style="font-size:11.5px;opacity:.7;line-height:1.6;margin-bottom:4px;">' + deps.esc(deps.t('conflict.localLine', { count: c.localCount != null ? c.localCount : (c.localMsgs ? lengthOf(c.localMsgs) : 0), preview: previewOf(c.localMsgs) })) + '</div>' +
        '<div style="font-size:11.5px;opacity:.7;line-height:1.6;margin-bottom:10px;">' + deps.esc(deps.t('conflict.remoteLine', { count: c.remoteCount != null ? c.remoteCount : (c.remoteMsgs ? lengthOf(c.remoteMsgs) : 0), preview: previewOf(c.remoteMsgs) })) + '</div>' +
        '<div class="cf-acts" style="display:flex;gap:8px;flex-wrap:wrap;"></div>';
      const acts = chatExtrasElOf(box.querySelector(".cf-acts"));
      const defs: [string, string, boolean][] = [[deps.t("conflict.keepLocal"), "local", true], [deps.t("conflict.keepRemote"), "remote", false], [deps.t("conflict.keepBoth"), "fork", false]];
      defs.forEach((def) => {
        const b = deps.make("button");
        b.className = "ce-btn" + (def[2] ? " ce-btn-primary" : "");
        b.textContent = def[0];
        b.addEventListener("click", () => {
          const syncNow = deps.conflictSync();
          if (syncNow) syncNow.resolveConflict(c.slotKey, def[1]);
          resolvedAny = true;
          renderConflicts();
        });
        if (acts) acts.appendChild(b);
      });
      list.appendChild(box);
    });
  }

  function openConflictPanel(): void {
    ensureConflictModal();
    if (mask) mask.style.display = "flex";
    renderConflicts();
  }

  function closeConflictModal(): void {
    if (mask) mask.style.display = "none";
  }

  // 2026-11-13: 「刷新查看」提示条已彻底移除；同步收口为自动后它不再承载任何待办。
  function wireSyncConflicts(): void {
    const sync = deps.conflictSync();
    if (!sync || sync.conflictWired()) return;
    if (sync.hasOnStatus()) {
      sync.markConflictWired();
      sync.onStatus((status) => {
        // 2026-11-11: chat-merged 不再弹提示条（会话改为手动拉取）。冲突仍需要用户裁决，保留面板。
        if (status === "chat-conflict") openConflictPanel();
      });
    }
    try {
      if (sync.hasConflicts()) openConflictPanel();
    } catch (e) { swallow("ui.chat-extras.conflict", e); }
  }

  return {
    ensureStyles: ensureStyles,
    renderConflicts: renderConflicts,
    openConflictPanel: openConflictPanel,
    closeConflictModal: closeConflictModal,
    wireSyncConflicts: wireSyncConflicts,
    previewOf: previewOf,
    convMetaOf: convMetaOf,
    slotLabel: slotLabel,
  };
}
