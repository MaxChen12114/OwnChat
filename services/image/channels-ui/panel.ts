/**
 * The image-channel card's interactive half: mount the card, render the two panes, and run the
 * save / use / test / delete flows.
 *
 * Layout mirrors the chat channel card: channel list on the left, details on the right. The list is
 * data, so the preset is just one row. Saving is not switching — only "use this channel" changes the
 * active one, which is why adding a channel cannot knock the current one out.
 *
 * Every string, id and guard order is the old closure's; the only change in shape is that the
 * registry, the escaper, the fetch and the dialogs arrive as arguments.
 * @module services/image/channels-ui/panel
 */
import type { ChannelsUiDeps, ChannelsUiEl } from "./deps";
import type { Draft } from "../channels-ui";
import {
  buildDraft,
  canCommit,
  isComfy,
  isGitee,
  parseModels,
  testRequest,
  validateDraft,
  visibleFor,
} from "../channels-ui";
import { cardShell, detailHtml, listHtml } from "./markup";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The mount surface the adapter starts on the settings event. */
export interface ChannelsPanel {
  mount(): void;
}

/**
 * @param deps - the resolved dependency object.
 * @returns The one entry point the adapter binds to `cfw:mount-image-channels`.
 */
export function createChannelsPanel(deps: ChannelsUiDeps): ChannelsPanel {
  const registry = deps.services.imageChannels;
  const esc = deps.services.escape;

  /** A guest is "auth module present, token method present, no token" — the old test, unchanged. */
  function guest(): boolean {
    try {
      const auth = deps.services.auth;
      return !!(auth && auth.getToken && !auth.getToken());
    } catch (e) {
      return false;
    }
  }

  function mount(): void {
    deps.copyReady(mountNow);
  }

  function mountNow(): void {
    const slot = deps.dom.byId("setModelApiSlot");
    if (!slot || deps.dom.byId("imgChCard")) return;

    const card = deps.dom.make("div");
    card.className = "card";
    card.id = "imgChCard";
    card.innerHTML = cardShell(deps.t);

    // Sits right below the chat channel card; appended when that card is not there yet.
    const chatCard = deps.dom.byId("byoProviderCard");
    if (chatCard && chatCard.parentNode === slot) slot.insertBefore(card, chatCard.nextSibling);
    else slot.appendChild(card);

    const listEl = deps.dom.q(card, "#imgChList");
    const detailEl = deps.dom.q(card, "#imgChDetail");
    if (!listEl || !detailEl) return;
    const all = visibleFor(registry.list(), guest());
    const act = registry.activeId();
    let selId = (all.some(function (ch) { return ch.id === act; }) ? act : (all[0] && all[0].id)) || "";

    function setStatus(msg: string, cls?: string): void {
      const s = deps.dom.byId("imgChStatus");
      if (!s) return;
      s.textContent = msg || "";
      s.style.color = cls === "err" ? "#e5484d" : (cls === "ok" ? "#25c2a0" : "var(--muted)");
    }

    function renderList(): void {
      const chs = visibleFor(registry.list(), guest());
      listEl.innerHTML = listHtml(chs, selId, registry.activeId(), guest(), esc);
    }

    // Snapshot the form, then let the service decide what the channel looks like.
    function readForm(id: string): ReturnType<typeof buildDraft> {
      const val = function (el: ChannelsUiEl | null): string | undefined {
        return el ? el.value : undefined;
      };
      const stepsEl = deps.dom.byId("imgChSteps");
      return buildDraft(id, registry.get(id) || {}, {
        name: val(deps.dom.byId("imgChName")),
        kind: val(deps.dom.byId("imgChKind")),
        baseUrl: val(deps.dom.byId("imgChBase")),
        key: val(deps.dom.byId("imgChKey")),
        models: val(deps.dom.byId("imgChModels")),
        model: val(deps.dom.byId("imgChModel")),
        editModel: val(deps.dom.byId("imgChEditModel")),
        ckpt: val(deps.dom.byId("imgChCkpt")),
        steps: stepsEl ? +stepsEl.value : undefined,
      });
    }

    /**
     * Write the current form before switching away. An empty new draft is skipped on purpose:
     * committing it would replace the channel the user was looking at.
     */
    function commitDraft(): void {
      if (!registry.get(selId)) return;
      const draft = readForm(selId);
      if (!canCommit(draft)) return;
      registry.save(draft);
    }

    function saveCurrent(activate: boolean): void {
      const draft = readForm(selId);
      const why = validateDraft(draft);
      if (why) {
        setStatus(why, "err");
        return;
      }
      const saved = registry.save(draft);
      if (activate) registry.setActive(saved.id);
      selId = saved.id;
      renderList();
      renderDetail();
      setStatus(activate ? "已切换到这个渠道" : "已保存此渠道", "ok");
    }

    function fillModelSelectFromInput(): void {
      const sel = deps.dom.byId("imgChModel");
      if (!sel) return;
      const cur = sel.value;
      const modelsEl = deps.dom.byId("imgChModels");
      const models = parseModels(modelsEl ? modelsEl.value : "");
      if (!models.length) {
        domSvc.setHtml(sel, domSvc.htmlRaw('<option value="">（先填模型列表）</option>'));
        return;
      }
      sel.innerHTML = models.map(function (m) {
        return '<option value="' + esc(m) + '">' + esc(m) + "</option>";
      }).join("");
      if (cur && models.indexOf(cur) >= 0) sel.value = cur;
    }

    async function testChannel(ch: Draft): Promise<void> {
      const req = testRequest(ch);
      if (!req) {
        setStatus("先填 Base URL", "err");
        return;
      }
      setStatus("测试中…");
      try {
        const r = await deps.fetch(req.url, { headers: req.headers, cache: "no-store" });
        if (!r.ok) throw new Error("HTTP " + r.status + " " + (await r.text().catch(function () { return ""; })).slice(0, 80));
        if (ch.kind === "comfyui") {
          setStatus("ComfyUI 可达", "ok");
          return;
        }
        const j = await r.json();
        setStatus("可达，返回 " + ((j.data || []).length) + " 个模型", "ok");
      } catch (e) {
        setStatus("连接失败：" + ((e && e.message) || e), "err");
      }
    }

    function renderDetail(): void {
      let ch = registry.get(selId);
      if (!ch) {
        const allCh = registry.list();
        ch = allCh[0] || null;
        if (ch) selId = ch.id;
      }
      if (!ch) {
        domSvc.clear(detailEl);
        return;
      }
      const endpoints = deps.services.endpoints;
      detailEl.innerHTML = detailHtml(ch, registry.activeId(), esc, endpoints ? endpoints.defaultBase("comfy") : "");

      const kindEl = deps.dom.byId("imgChKind");
      if (kindEl) {
        deps.dom.on(kindEl, "change", function () {
          const c = kindEl.value === "comfyui";
          const a = deps.dom.byId("imgChOpenAiFields");
          const b = deps.dom.byId("imgChComfyFields");
          if (a) a.style.display = c ? "none" : "";
          if (b) b.style.display = c ? "" : "none";
        });
      }
      const modelsEl = deps.dom.byId("imgChModels");
      if (modelsEl) deps.dom.on(modelsEl, "input", fillModelSelectFromInput);
    }

    deps.dom.on(listEl, "click", function (e) {
      const target = e.target;
      const restore = target && target.closest ? target.closest("[data-restore]") : null;
      if (restore) {
        const saved = registry.save(registry.DEFAULT_GITEE);
        selId = saved.id;
        renderList();
        renderDetail();
        setStatus("已恢复 Gitee 预设", "ok");
        return;
      }
      const add = target && target.closest ? target.closest("[data-new]") : null;
      if (add) {
        commitDraft();
        const ch = registry.create();
        selId = ch.id;
        renderList();
        renderDetail();
        setStatus("已新增渠道 · 填好后点「保存此渠道」", "ok");
        return;
      }
      const btn = target && target.closest ? target.closest("[data-id]") : null;
      if (!btn) return;
      const id = btn.getAttribute("data-id") || "";
      if (id === selId) return;
      commitDraft();
      selId = id;
      renderList();
      renderDetail();
    });

    deps.dom.on(detailEl, "click", async function (e) {
      const target = e.target;
      const b = target && target.closest ? target.closest("[data-act]") : null;
      if (!b) return;
      const act = b.getAttribute("data-act");
      if (act === "use") return saveCurrent(true);
      if (act === "save") return saveCurrent(false);
      if (act === "test") return testChannel(readForm(selId));
      if (act === "delete") {
        const ch = registry.get(selId);
        if (!ch || isGitee(ch)) return;
        const feedback = deps.services.feedback;
        const okDel = (feedback && feedback.confirm)
          ? await feedback.confirm({ title: "删除渠道", message: "删除渠道「" + (ch.name || selId) + "」？Key 一并删除。", okText: "删除", danger: true })
          : confirm("删除渠道「" + (ch.name || selId) + "」？Key 一并删除。");
        if (!okDel) return;
        const wasActive = registry.activeId() === ch.id;
        if (!registry.remove(ch.id)) {
          setStatus("至少保留一个渠道", "err");
          return;
        }
        const rest = registry.list();
        selId = registry.activeId() || (rest[0] && rest[0].id) || "";
        renderList();
        renderDetail();
        setStatus(wasActive ? "已删除，并切到当前渠道" : "已删除", "ok");
      }
    });

    renderList();
    renderDetail();
  }

  return { mount: mount };
}
