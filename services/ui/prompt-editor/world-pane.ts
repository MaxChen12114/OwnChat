/**
 * The 设定集 pane: the world-book list, the inline entry editor (scope/binding/priority/always-on)
 * and the SillyTavern world-info import.
 *
 * Why one module: the list's toggle writes the same entry record the editor edits, and the import
 * shares the pane's one parser exit. The row summary and the save-payload rules stay in
 * services/ui/prompt-editor.ts; this file owns the DOM and the store calls.
 * @module services/ui/prompt-editor/world-pane
 */
import type { PromptEditorDeps, EditorLorebookApi } from "./deps";
import type { EditorExport } from "./export";
import { peExportName, peWorldSaveFields, peWorldSorted, peWorldSummary } from "../prompt-editor";
import { findTab, ueIcon } from "./ui";
import { arrOf, isPlainRecord, recordsOf } from "./values";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

export interface EditorWorldPane {
  renderWorldTab(): void;
}

/**
 * Build the pane.
 * @param deps - platform ports.
 * @param exporter - the JSON exit.
 * @returns The one renderer the shell calls.
 */
export function createWorldPane(deps: PromptEditorDeps, exporter: EditorExport): EditorWorldPane {
  function worldApi(): EditorLorebookApi | null {
    return deps.services.lorebook;
  }

  function worldList(entries: Array<Record<string, unknown>>): DocumentFragment {
    const frag = domSvc.frag();
    if (!entries.length) {
      frag.appendChild(
        domSvc.el("div", { class: "ue-empty" }, "还没有设定集条目。点上方「新建条目」创建；也可以「导入」SillyTavern 的 world info（世界书）。"),
      );
      return frag;
    }
    entries.forEach(function (e) {
      const sub = peWorldSummary(e);
      const row = domSvc.el("div", { class: "ue-preset-row" + (e.enabled !== false ? " enabled" : ""), attrs: { "data-id": String(e.id == null ? "" : e.id) } });
      const tog = domSvc.el("label", { class: "ue-preset-tog" });
      tog.appendChild(domSvc.el("input", { class: "ue-world-chk", attrs: { type: "checkbox", checked: e.enabled !== false ? true : undefined } }));
      tog.appendChild(domSvc.el("span", { class: "ue-preset-name" }, String(e.name || "(未命名条目)")));
      row.appendChild(tog);
      const preview = domSvc.el("div", { class: "ue-preset-preview" });
      const summary = String(sub == null ? "" : sub);
      if (summary) preview.appendChild(domSvc.text(summary));
      else preview.appendChild(domSvc.el("em", {}, "（空）"));
      row.appendChild(preview);
      const ops = domSvc.el("div", { class: "ue-preset-ops" });
      ops.appendChild(domSvc.el("button", { class: "ue-mini ue-world-edit", attrs: { title: "编辑" } }, "✎"));
      ops.appendChild(domSvc.el("button", { class: "ue-mini danger ue-world-del", attrs: { title: "删除" } }, "✕"));
      row.appendChild(ops);
      frag.appendChild(row);
    });
    return frag;
  }

  function editWorldById(id: string): void {
    const api = worldApi();
    if (!api) return;
    const entry = api.getEntry(id);
    editWorld(isPlainRecord(entry) ? entry : null);
  }

  function deleteWorld(id: string): void {
    const api = worldApi();
    if (!api) return;
    const raw = api.getEntry(id);
    const e = isPlainRecord(raw) ? raw : null;
    if (!deps.ui.confirm("删除世界书条目「" + ((e && e.name) || id) + "」？")) return;
    if (api.deleteEntry) api.deleteEntry(id);
    renderWorldTab();
  }

  function importWorldFile(text: unknown, fname: string): void {
    const api = worldApi();
    if (!api) return;
    let data: unknown;
    try {
      data = JSON.parse(String(text));
    } catch (e) {
      deps.ui.alert("JSON 解析失败：" + (e && typeof e === "object" && "message" in e ? String(e.message) : String(e)));
      return;
    }
    // Our own export is a plain array; anything else goes through the ST book parser, which also
    // understands a card's embedded character_book.
    const add = Array.isArray(data) ? data : api.parseSillyTavernBook ? api.parseSillyTavernBook(data, String(fname || "").replace(/\.json$/i, "") || "import") : null;
    const rows = arrOf(add);
    if (!rows.length) {
      deps.ui.alert("未识别到可导入的世界书条目（支持本应用数组 / SillyTavern world info / 角色卡内嵌 character_book）");
      return;
    }
    const n = api.importAll ? api.importAll(rows, { merge: true }) : 0;
    renderWorldTab();
    deps.ui.alert("已追加导入 " + n + " 条世界书");
  }

  function editWorld(entry: Record<string, unknown> | null): void {
    const slot = deps.dom.byId("ueWorldEditor");
    if (!slot) return;
    const isNew = !entry || !entry.id;
    const e = entry || {};
    const kw: unknown = Array.isArray(e.keywords) ? e.keywords.join(", ") : e.keywords || "";
    const editor = domSvc.el("div", { class: "ue-editor-card" });
    const head = domSvc.el("div", { class: "ue-editor-head" });
    head.appendChild(ueIcon(isNew ? "plus" : "pencil"));
    head.appendChild(domSvc.text(isNew ? " 新建设定集条目" : " 编辑：" + String(e.name || "")));
    editor.appendChild(head);
    function field(labelText: string): HTMLElement {
      const wrap = domSvc.el("label", { class: "ue-field" });
      wrap.appendChild(domSvc.el("span", {}, labelText));
      return wrap;
    }
    const nameField = field("条目名 *");
    nameField.appendChild(
      domSvc.el("input", { class: "ue-input", attrs: { "data-wf": "name", value: String(e.name || ""), placeholder: "如：王国设定 / 主角的过去" } }),
    );
    editor.appendChild(nameField);
    const kwField = field("触发关键词（逗号分隔；勾选常驻则忽略）");
    kwField.appendChild(
      domSvc.el("input", { class: "ue-input", attrs: { "data-wf": "keywords", value: String(kw == null ? "" : kw), placeholder: "如：王国, 首都, 国王" } }),
    );
    editor.appendChild(kwField);
    const contentField = field("内容（注入到【世界设定】的正文）");
    contentField.appendChild(
      domSvc.el("textarea", { class: "ue-textarea", attrs: { "data-wf": "content", rows: 6 } }, String(e.content || "")),
    );
    editor.appendChild(contentField);
    const grid = domSvc.el("div", { class: "ue-char-grid2" });
    const priorityField = field("优先级（越大越靠前）");
    priorityField.appendChild(
      domSvc.el("input", {
        class: "ue-input",
        attrs: { "data-wf": "priority", type: "number", value: e.priority != null ? String(e.priority) : "0" },
      }),
    );
    grid.appendChild(priorityField);
    const scopeField = field("生效范围");
    const scopeSelect = domSvc.el("select", { class: "ue-input", attrs: { "data-wf": "scope", id: "ueWorldScope" } });
    scopeSelect.appendChild(domSvc.el("option", { attrs: { value: "global", selected: e.scope !== "perCard" ? true : undefined } }, "全局"));
    scopeSelect.appendChild(domSvc.el("option", { attrs: { value: "perCard", selected: e.scope === "perCard" ? true : undefined } }, "仅绑定角色卡"));
    scopeField.appendChild(scopeSelect);
    grid.appendChild(scopeField);
    editor.appendChild(grid);
    const bindWrapEdit = domSvc.el("label", {
      class: "ue-field",
      attrs: { id: "ueWorldBindWrap" },
      style: e.scope === "perCard" ? "" : "display:none;",
    });
    bindWrapEdit.appendChild(domSvc.el("span", {}, "绑定角色卡"));
    const bindSelect = domSvc.el("select", { class: "ue-input", attrs: { "data-wf": "boundCardId", id: "ueWorldBind" } });
    bindSelect.appendChild(domSvc.el("option", { attrs: { value: "" } }, "（加载中…）"));
    bindWrapEdit.appendChild(bindSelect);
    editor.appendChild(bindWrapEdit);
    const alwaysField = domSvc.el("label", { class: "ue-field", style: "flex-direction:row;align-items:center;gap:8px;" });
    alwaysField.appendChild(domSvc.el("input", { attrs: { type: "checkbox", "data-wf": "alwaysOn", checked: e.alwaysOn ? true : undefined } }));
    alwaysField.appendChild(domSvc.el("span", {}, "常驻注入（无视关键词，每轮都注入）"));
    editor.appendChild(alwaysField);
    const foot = domSvc.el("div", { class: "ue-editor-foot" });
    foot.appendChild(domSvc.el("button", { class: "ue-btn ue-btn-primary", attrs: { id: "ueWorldSave" } }, isNew ? "新建" : "保存修改"));
    foot.appendChild(domSvc.el("button", { class: "ue-btn", attrs: { id: "ueWorldCancel" } }, "取消"));
    editor.appendChild(foot);
    domSvc.setHtml(slot, editor);
    slot.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const bindSel = deps.dom.byId("ueWorldBind");
    const character = deps.services.character;
    if (bindSel && character) {
      Promise.resolve(character.getAllCards()).then(
        function (raw) {
          const cards = recordsOf(raw);
          const opts = domSvc.frag(domSvc.el("option", { attrs: { value: "" } }, "（选择角色卡）"));
          cards.forEach(function (c) {
            opts.appendChild(
              domSvc.el(
                "option",
                { attrs: { value: String(c.id == null ? "" : c.id), selected: c.id === e.boundCardId ? true : undefined } },
                String((c.icon ? c.icon + " " : "") + (c.name || c.id)),
              ),
            );
          });
          domSvc.setHtml(bindSel, opts);
        },
        function () {
          domSvc.setHtml(bindSel, domSvc.htmlRaw('<option value="">（无法加载角色卡）</option>'));
        },
      );
    }
    const scopeSel = deps.dom.byId("ueWorldScope");
    const bindWrap = deps.dom.byId("ueWorldBindWrap");
    if (scopeSel) {
      scopeSel.addEventListener("change", function () {
        const value = deps.dom.value(scopeSel);
        if (bindWrap) bindWrap.style.display = value === "perCard" ? "" : "none";
      });
    }
    const cancelBtn = deps.dom.byId("ueWorldCancel");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", function () {
        domSvc.clear(slot);
      });
    }
    const saveBtn = deps.dom.byId("ueWorldSave");
    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        const api = worldApi();
        if (!api) return;
        const read = function (k: string): string {
          const el = slot.querySelector('[data-wf="' + k + '"]');
          return deps.dom.value(el);
        };
        const chk = slot.querySelector('[data-wf="alwaysOn"]');
        const fields: Record<string, string> = {
          name: read("name"),
          keywords: read("keywords"),
          content: read("content"),
          priority: read("priority"),
          scope: read("scope"),
          boundCardId: read("boundCardId"),
          alwaysOn: chk && typeof chk === "object" && "checked" in chk && chk.checked ? "1" : "",
        };
        const merged = peWorldSaveFields(entry || null, fields);
        if (!merged.ok) {
          deps.ui.alert("条目名和内容不能都为空");
          return;
        }
        try {
          if (!api.saveEntry) throw new TypeError("saveEntry is not a function");
          api.saveEntry(merged.entry);
          renderWorldTab();
        } catch (x) {
          deps.ui.alert("保存失败：" + (x && typeof x === "object" && "message" in x ? String(x.message) : String(x)));
        }
      });
    }
  }

  function renderWorldTab(): void {
    const t = findTab("world");
    const body = deps.dom.byId("ueBody");
    if (!t || !body) return;
    const api = worldApi();
    if (!api) {
      const panel = domSvc.el("div", { class: "ue-panel" });
      const head = domSvc.el("div", { class: "ue-panel-head" });
      const icon = domSvc.el("span", { class: "ue-panel-icon" });
      icon.appendChild(ueIcon(t.icon));
      head.appendChild(icon);
      head.appendChild(domSvc.el("span", { class: "ue-panel-name" }, t.label));
      panel.appendChild(head);
      panel.appendChild(domSvc.el("div", { class: "ue-empty" }, "设定集模块尚未就绪（lorebook.js 未加载），请刷新页面后重试。"));
      domSvc.setHtml(body, panel);
      return;
    }
    const entries = peWorldSorted(recordsOf(api.getAll()));
    const panel = domSvc.el("div", { class: "ue-panel" });
    const panelHead = domSvc.el("div", { class: "ue-panel-head" });
    const panelIcon = domSvc.el("span", { class: "ue-panel-icon" });
    panelIcon.appendChild(ueIcon(t.icon));
    panelHead.appendChild(panelIcon);
    panelHead.appendChild(domSvc.el("span", { class: "ue-panel-name" }, t.label));
    panel.appendChild(panelHead);
    panel.appendChild(
      domSvc.el("p", { class: "ue-panel-desc" }, "设定集条目（世界书 / Lorebook）：常驻或命中关键词时注入 system。与角色、剧情无关的通用设定也放这里；随云同步跨设备。"),
    );
    const toolbar = domSvc.el("div", { class: "ue-toolbar" });
    const newButton = domSvc.el("button", { class: "ue-btn ue-btn-primary", attrs: { id: "ueWorldNew" } });
    newButton.appendChild(ueIcon("plus"));
    newButton.appendChild(domSvc.text(" 新建条目"));
    toolbar.appendChild(newButton);
    const importButton = domSvc.el("button", {
      class: "ue-btn",
      attrs: { id: "ueWorldImport", title: "导入 SillyTavern 世界书 / 角色卡内嵌 character_book / 本应用导出的 JSON" },
    });
    importButton.appendChild(ueIcon("imp"));
    importButton.appendChild(domSvc.text(" 导入"));
    toolbar.appendChild(importButton);
    toolbar.appendChild(domSvc.el("input", { attrs: { type: "file", id: "ueWorldFile", accept: ".json,application/json" }, style: "display:none" }));
    const exportButton = domSvc.el("button", { class: "ue-btn", attrs: { id: "ueWorldExport", title: "导出全部设定集 JSON（下载文件）" } });
    exportButton.appendChild(ueIcon("exp"));
    exportButton.appendChild(domSvc.text(" 导出"));
    toolbar.appendChild(exportButton);
    toolbar.appendChild(domSvc.el("span", { class: "ue-toolbar-spacer" }));
    toolbar.appendChild(domSvc.el("span", { class: "ue-count" }, "共 " + entries.length + " 条"));
    panel.appendChild(toolbar);
    const listBox = domSvc.el("div", { class: "ue-preset-list", attrs: { id: "ueWorldList" } });
    listBox.appendChild(worldList(entries));
    panel.appendChild(listBox);
    panel.appendChild(domSvc.el("div", { class: "ue-editor-slot", attrs: { id: "ueWorldEditor" } }));
    domSvc.setHtml(body, panel);

    const newBtn = deps.dom.byId("ueWorldNew");
    if (newBtn) newBtn.addEventListener("click", function () { editWorld(null); });
    const exportBtn = deps.dom.byId("ueWorldExport");
    if (exportBtn) {
      exportBtn.addEventListener("click", function () {
        const json = JSON.stringify(api.exportAll ? api.exportAll() : [], null, 2);
        exporter.downloadJson(peExportName("lorebook", new Date().toISOString()), json, "已导出 " + entries.length + " 条世界书");
      });
    }
    const fileEl = deps.dom.input("ueWorldFile");
    const impBtn = deps.dom.byId("ueWorldImport");
    if (impBtn) {
      impBtn.addEventListener("click", function () {
        if (fileEl) {
          fileEl.value = "";
          fileEl.click();
        }
      });
    }
    if (fileEl) {
      fileEl.addEventListener("change", function () {
        const f = fileEl.files && fileEl.files[0];
        if (!f) return;
        const rd = new FileReader();
        rd.onload = function () {
          importWorldFile(String(rd.result || ""), f.name);
        };
        rd.readAsText(f);
      });
    }
    const listEl = deps.dom.byId("ueWorldList");
    if (!listEl) return;
    listEl.addEventListener("click", function (e) {
      const row = deps.dom.closest(e.target, ".ue-preset-row");
      if (!row) return;
      const id = row.getAttribute("data-id") || "";
      const act = deps.dom.closest(e.target, ".ue-world-edit,.ue-world-del");
      if (!act) return;
      if (act.classList.contains("ue-world-edit")) editWorldById(id);
      else if (act.classList.contains("ue-world-del")) deleteWorld(id);
    });
    listEl.addEventListener("change", function (e) {
      const target = deps.dom.target(e);
      if (!target || !target.classList.contains("ue-world-chk")) return;
      const row = target.closest(".ue-preset-row");
      if (!row) return;
      const id = row.getAttribute("data-id") || "";
      const raw = api.getEntry(id);
      if (!isPlainRecord(raw)) return;
      raw.enabled = "checked" in target && !!target.checked;
      if (api.saveEntry) api.saveEntry(raw);
      row.classList.toggle("enabled", raw.enabled !== false);
    });
  }

  return { renderWorldTab: renderWorldTab };
}
