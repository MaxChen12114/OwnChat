/**
 * The 指令模块 pane: the preset list (drag order, group folding, toggle, edit, delete, group
 * delete), the JSON-source mode and the file import.
 *
 * Why one module: every control on this pane ends in the same three steps — read the stored list,
 * apply one `pe*` rule, save the whole list and repaint. Splitting the row markup from that loop
 * would leave two files agreeing on six `data-*` attributes and the collapsed-group map.
 * @module services/ui/prompt-editor/preset-pane
 */
import type { PromptEditorDeps } from "./deps";
import type { PromptEditorState } from "./state";
import type { PresetPort } from "./presets";
import type { EditorExport } from "./export";
import type { EditorLibrary } from "./library";
import type { PresetEntry } from "../prompt-editor";
import { peAppendImported, peExportName, peGroupBuckets, peGroupCount, peGroupRemove, peLibraryOwnedCount, peNormalizeJsonSource, peParsePresetImport, pePresetCreate, pePresetDrop, pePresetEdit, pePresetMove, pePresetPreview, pePresetRemove, pePresetToggle, peReloadFromLibrary, peSortByOrder } from "../prompt-editor";
import type { UE_A } from "./ui";
import { findTab, ueIcon } from "./ui";
import { LIB_VERSION_KEY } from "./library";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/**
 * The alert text for a refused parse. Reading the failure fields through a loose shape keeps this
 * file free of a discriminant narrowing the repo's non-strict tsconfig does not perform.
 */
function failureText(r: unknown): string {
  if (!r || typeof r !== "object") return String(r);
  const code = "code" in r ? r.code : "";
  const message = "message" in r ? r.message : "";
  return code === "parse" ? "JSON 解析失败：" + String(message) : String(message);
}

export interface EditorPresetPane {
  renderPresetTab(): void;
}

/**
 * Build the pane.
 * @param deps - platform ports.
 * @param state - the collapsed groups and the drag id.
 * @param presets - local storage port.
 * @param library - the library fetch and the merge log.
 * @param exporter - the JSON exit.
 * @returns The one renderer the shell calls.
 */
export function createPresetPane(deps: PromptEditorDeps, state: PromptEditorState, presets: PresetPort, library: EditorLibrary, exporter: EditorExport): EditorPresetPane {
  function presetRow(p: PresetEntry): DocumentFragment {
    const preview = pePresetPreview(p.content);
    const row = domSvc.el("div", { class: "ue-preset-row ue-has-drag" + (p.enabled ? " enabled" : ""), attrs: { "data-id": p.id, draggable: "true" } });
    const grip = domSvc.el("span", { class: "ue-preset-drag", attrs: { title: "拖拽排序 —— 决定注入顺序（越靠上越先注入）", draggable: "false" } });
    grip.appendChild(ueIcon("grip"));
    row.appendChild(grip);
    const tog = domSvc.el("label", { class: "ue-preset-tog", attrs: { title: p.enabled ? "已启用 · 点击禁用" : "已禁用 · 点击启用" } });
    tog.appendChild(domSvc.el("input", { class: "ue-preset-chk", attrs: { type: "checkbox", checked: p.enabled ? true : undefined } }));
    row.appendChild(tog);
    const name = domSvc.el("span", { class: "ue-preset-name" }, p.name || "(未命名)");
    if (p.file) name.appendChild(domSvc.el("span", { class: "ue-preset-file", attrs: { title: "仓库文件：src/prompts/presets/" + p.file } }, p.file));
    row.appendChild(name);
    const prev = domSvc.el("div", { class: "ue-preset-preview" });
    if (preview.text) prev.appendChild(domSvc.text(preview.text));
    else prev.appendChild(domSvc.el("em", {}, "（空内容）"));
    row.appendChild(prev);
    const ops = domSvc.el("div", { class: "ue-preset-ops" });
    const editBtn = domSvc.el("button", { class: "ue-mini ue-preset-edit", attrs: { title: "编辑" } });
    editBtn.appendChild(ueIcon("pencil"));
    ops.appendChild(editBtn);
    const delBtn = domSvc.el("button", { class: "ue-mini danger ue-preset-del", attrs: { title: "删除" } });
    delBtn.appendChild(ueIcon("close"));
    ops.appendChild(delBtn);
    row.appendChild(ops);
    return domSvc.frag(row);
  }

  function presetList(list: PresetEntry[]): DocumentFragment {
    const frag = domSvc.frag();
    if (!list.length) {
      frag.appendChild(
        domSvc.el(
          "div",
          { class: "ue-empty" },
          "还没有指令模块。点上方「新建」，或「上传」导入 JSON（兼容 SillyTavern 预设）；也可以「从库重载」把 src/prompts/presets/ 里的条目拉下来。",
        ),
      );
      return frag;
    }
    const buckets = peGroupBuckets(list);
    if (buckets.length === 1 && buckets[0].group === "") {
      buckets[0].items.forEach(function (p) { frag.appendChild(presetRow(p)); });
      return frag;
    }
    buckets.forEach(function (b) {
      if (b.group === "") {
        b.items.forEach(function (p) { frag.appendChild(presetRow(p)); });
        return;
      }
      const collapsed = !!state.collapsedGroups[b.group];
      const head = domSvc.el("div", { class: "ue-pgroup-head", attrs: { "data-group": b.group } });
      const arrow = domSvc.el("span", { class: "ue-pgroup-arrow" + (collapsed ? " folded" : "") });
      arrow.appendChild(ueIcon("chevron"));
      head.appendChild(arrow);
      head.appendChild(domSvc.el("span", { class: "ue-pgroup-name" }, b.group));
      head.appendChild(domSvc.el("span", { class: "ue-pgroup-count" }, String(b.items.length)));
      const delBtn = domSvc.el("button", { class: "ue-mini danger ue-pgroup-del", attrs: { "data-group": b.group, title: "删除整组" } });
      delBtn.appendChild(ueIcon("close"));
      head.appendChild(delBtn);
      frag.appendChild(head);
      if (!collapsed) {
        const bodyBox = domSvc.el("div", { class: "ue-pgroup-body" });
        b.items.forEach(function (p) { bodyBox.appendChild(presetRow(p)); });
        frag.appendChild(bodyBox);
      }
    });
    return frag;
  }

  function editPreset(pid: string): void {
    const list = presets.load();
    const p = list.find((x) => x.id === pid);
    if (!p) return;
    const slot = deps.dom.byId("uePresetEditor");
    if (!slot) return;
    const editor = domSvc.el("div", { class: "ue-editor-card" });
    const head = domSvc.el("div", { class: "ue-editor-head" });
    head.appendChild(ueIcon("pencil"));
    head.appendChild(domSvc.text(" 编辑：" + (p.name || "(未命名)")));
    editor.appendChild(head);
    const nameField = domSvc.el("label", { class: "ue-field" });
    nameField.appendChild(domSvc.el("span", {}, "名称"));
    nameField.appendChild(domSvc.el("input", { class: "ue-input", attrs: { id: "uePEName", value: p.name || "" } }));
    editor.appendChild(nameField);
    const contentField = domSvc.el("label", { class: "ue-field" });
    contentField.appendChild(domSvc.el("span", {}, "内容（追加到 system prompt 末层）"));
    contentField.appendChild(domSvc.el("textarea", { class: "ue-textarea", attrs: { id: "uePEContent", rows: 10 } }, p.content || ""));
    editor.appendChild(contentField);
    const foot = domSvc.el("div", { class: "ue-editor-foot" });
    foot.appendChild(domSvc.el("button", { class: "ue-btn ue-btn-primary", attrs: { id: "uePESave" } }, "保存修改"));
    foot.appendChild(domSvc.el("button", { class: "ue-btn", attrs: { id: "uePECancel" } }, "取消"));
    editor.appendChild(foot);
    domSvc.setHtml(slot, editor);
    slot.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const saveBtn = deps.dom.byId("uePESave");
    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        const nm = (deps.dom.input("uePEName") ? deps.dom.input("uePEName")?.value || "" : "").trim();
        if (!nm) {
          deps.ui.alert("名称不能为空");
          return;
        }
        const ct = (deps.dom.area("uePEContent") ? deps.dom.area("uePEContent")?.value || "" : "");
        const r = pePresetEdit(presets.load(), pid, nm, ct);
        if (!r.ok) return;
        presets.save(r.list);
        renderPresetTab();
      });
    }
    const cancelBtn = deps.dom.byId("uePECancel");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", function () {
        domSvc.clear(slot);
      });
    }
  }

  function deletePreset(pid: string): void {
    const list = presets.load();
    const p = list.find((x) => x.id === pid);
    if (!p) return;
    if (!deps.ui.confirm("删除 preset「" + p.name + "」？")) return;
    presets.save(pePresetRemove(list, pid));
    renderPresetTab();
  }

  function movePreset(pid: string, dir: number): void {
    const next = pePresetMove(presets.load(), pid, dir);
    if (!next) return;
    presets.save(next);
    renderPresetTab();
  }

  function dropPreset(fromId: string, targetId: string): void {
    presets.save(pePresetDrop(presets.load(), fromId, targetId));
    renderPresetTab();
  }

  function deleteGroup(group: string): void {
    const list = presets.load();
    const n = peGroupCount(list, group);
    if (!deps.ui.confirm("删除分组「" + group + "」下的全部 " + n + " 个 preset？")) return;
    presets.save(peGroupRemove(list, group));
    renderPresetTab();
  }

  function presetJsonEditor(): void {
    const slot = deps.dom.byId("uePresetEditor");
    if (!slot) return;
    const editor = domSvc.el("div", { class: "ue-editor-card" });
    const head = domSvc.el("div", { class: "ue-editor-head" });
    head.appendChild(ueIcon("code"));
    head.appendChild(domSvc.text(" JSON 源码模式（保存会覆盖全部 preset）"));
    editor.appendChild(head);
    editor.appendChild(
      domSvc.el("textarea", { class: "ue-textarea ue-mono", attrs: { id: "uePresetJsonText", rows: 16 } }, JSON.stringify(presets.load(), null, 2)),
    );
    const foot = domSvc.el("div", { class: "ue-editor-foot" });
    foot.appendChild(domSvc.el("button", { class: "ue-btn ue-btn-primary", attrs: { id: "uePJSave" } }, "保存 JSON"));
    foot.appendChild(domSvc.el("button", { class: "ue-btn", attrs: { id: "uePJCancel" } }, "取消"));
    editor.appendChild(foot);
    domSvc.setHtml(slot, editor);
    slot.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const saveBtn = deps.dom.byId("uePJSave");
    if (saveBtn) {
      saveBtn.addEventListener("click", function () {
        const s = (deps.dom.area("uePresetJsonText") ? deps.dom.area("uePresetJsonText")?.value || "" : "");
        const r = peNormalizeJsonSource(s, (i) => "preset-" + Date.now() + "-" + i);
        if (!r.ok) {
          deps.ui.alert(failureText(r));
          return;
        }
        if (!deps.ui.confirm("将用 " + r.value.length + " 个 preset 覆盖当前 " + presets.load().length + " 个。继续？")) return;
        presets.save(r.value);
        renderPresetTab();
      });
    }
    const cancelBtn = deps.dom.byId("uePJCancel");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", function () {
        domSvc.clear(slot);
      });
    }
  }

  function importPresetFile(text: string, fname: string): void {
    const r = peParsePresetImport(text, fname);
    if (!r.ok) {
      deps.ui.alert(failureText(r));
      return;
    }
    const next = peAppendImported(presets.load(), r.value, (i) => presets.uid() + "-" + i);
    presets.save(next);
    const group = r.value[0] && r.value[0].group ? r.value[0].group : "";
    if (group) state.collapsedGroups[group] = false;
    renderPresetTab();
    deps.ui.alert("已追加 " + r.value.length + " 个 preset" + (group ? "（分组「" + group + "」）" : ""));
  }

  function renderPresetTab(): void {
    const t = findTab("preset");
    const body = deps.dom.byId("ueBody");
    if (!t || !body) return;
    const list = peSortByOrder(presets.load());
    const panel = domSvc.el("div", { class: "ue-panel" });
    const panelHead = domSvc.el("div", { class: "ue-panel-head" });
    const panelIcon = domSvc.el("span", { class: "ue-panel-icon" });
    panelIcon.appendChild(ueIcon(t.icon));
    panelHead.appendChild(panelIcon);
    panelHead.appendChild(domSvc.el("span", { class: "ue-panel-name" }, t.label));
    panel.appendChild(panelHead);
    panel.appendChild(domSvc.el("p", { class: "ue-panel-desc" }, t.desc));
    const toolbar = domSvc.el("div", { class: "ue-toolbar" });
    const mkButton = function (cls: string, id: string, iconName: keyof typeof UE_A, label: string, title?: string): HTMLElement {
      const btn = domSvc.el("button", { class: cls, attrs: { id: id, title: title } });
      btn.appendChild(ueIcon(iconName));
      btn.appendChild(domSvc.text(" " + label));
      return btn;
    };
    toolbar.appendChild(mkButton("ue-btn ue-btn-primary", "uePresetNew", "plus", "新建"));
    toolbar.appendChild(
      mkButton("ue-btn", "uePresetReloadStarter", "reload", "从库重载", "从库（src/prompts/presets）重新拉取：同名覆盖、新条目追加；你自建的条目不动"),
    );
    toolbar.appendChild(mkButton("ue-btn", "uePresetJsonMode", "code", "JSON 源码"));
    toolbar.appendChild(mkButton("ue-btn", "uePresetUpload", "folder", "上传", "上传 .json（追加；兼容 SillyTavern 预设）"));
    toolbar.appendChild(domSvc.el("input", { attrs: { type: "file", id: "uePresetFile", accept: ".json,application/json" }, style: "display:none" }));
    toolbar.appendChild(mkButton("ue-btn", "uePresetExport", "exp", "导出"));
    toolbar.appendChild(domSvc.el("span", { class: "ue-toolbar-spacer" }));
    toolbar.appendChild(domSvc.el("span", { class: "ue-count" }, "共 " + list.length + " 条"));
    panel.appendChild(toolbar);
    const listBox = domSvc.el("div", { class: "ue-preset-list", attrs: { id: "uePresetList" } });
    listBox.appendChild(presetList(list));
    panel.appendChild(listBox);
    panel.appendChild(domSvc.el("div", { class: "ue-editor-slot", attrs: { id: "uePresetEditor" } }));
    domSvc.setHtml(body, panel);

    const newBtn = deps.dom.byId("uePresetNew");
    if (newBtn) {
      newBtn.addEventListener("click", function () {
        const made = pePresetCreate(presets.load(), presets.uid(), "新预设");
        presets.save(made.list);
        renderPresetTab();
        editPreset(made.created.id);
      });
    }

    const reloadBtn = deps.dom.byId("uePresetReloadStarter");
    if (reloadBtn) {
      reloadBtn.addEventListener("click", async function () {
        const pack = await library.fetchLibrary();
        if (!pack) {
          deps.ui.alert("从库加载失败：未解锁、未部署或网络异常。\n（库走 POST /api/presets，需要已解锁）");
          return;
        }
        const cur = presets.load();
        const touched = peLibraryOwnedCount(cur, pack);
        if (!deps.ui.confirm("从库重载 " + pack.length + " 条：\n· 同名条目将被库里的原文覆盖（" + touched + " 条会受影响，你的编辑会丢）\n· 库里新增的条目追加进来（默认关）\n· 你自建的条目完全不动\n\n继续？")) return;
        const r = peReloadFromLibrary(cur, pack);
        presets.save(r.list);
        try {
          deps.storage.set(LIB_VERSION_KEY, state.libraryVersion);
        } catch (e) {
          /* the marker is an optimisation */
        }
        renderPresetTab();
        deps.ui.alert("已从库重载：覆盖 " + r.overwritten + " 条，追加 " + r.added + " 条。");
      });
    }

    const jsonBtn = deps.dom.byId("uePresetJsonMode");
    if (jsonBtn) jsonBtn.addEventListener("click", presetJsonEditor);
    const exportBtn = deps.dom.byId("uePresetExport");
    if (exportBtn) {
      exportBtn.addEventListener("click", function () {
        const cur = presets.load();
        exporter.downloadJson(peExportName("presets", new Date().toISOString()), JSON.stringify(cur, null, 2), "已导出 " + cur.length + " 个 preset");
      });
    }

    const fileEl = deps.dom.input("uePresetFile");
    const upBtn = deps.dom.byId("uePresetUpload");
    if (upBtn) {
      upBtn.addEventListener("click", function () {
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
          importPresetFile(String(rd.result || ""), f.name);
        };
        rd.readAsText(f);
      });
    }

    const listEl = deps.dom.byId("uePresetList");
    if (!listEl) return;
    listEl.addEventListener("click", function (e) {
      const head = deps.dom.closest(e.target, ".ue-pgroup-head");
      if (head) {
        // The buttons hold SVG icons, so a click lands on <path>: test the closest button, not target.
        const gDel = deps.dom.closest(e.target, ".ue-pgroup-del");
        if (gDel) {
          deleteGroup(gDel.getAttribute("data-group") || "");
          return;
        }
        const g = head.getAttribute("data-group") || "";
        state.collapsedGroups[g] = !state.collapsedGroups[g];
        renderPresetTab();
        return;
      }
      const row = deps.dom.closest(e.target, ".ue-preset-row");
      if (!row) return;
      const pid = row.getAttribute("data-id") || "";
      // Same icon caveat: resolve the action from the button, then dispatch.
      const act = deps.dom.closest(e.target, ".ue-preset-edit,.ue-preset-del,.ue-preset-up,.ue-preset-down");
      if (!act) return;
      if (act.classList.contains("ue-preset-edit")) editPreset(pid);
      else if (act.classList.contains("ue-preset-del")) deletePreset(pid);
      else if (act.classList.contains("ue-preset-up")) movePreset(pid, -1);
      else if (act.classList.contains("ue-preset-down")) movePreset(pid, +1);
    });
    listEl.addEventListener("dragstart", function (e) {
      const row = deps.dom.closest(e.target, ".ue-preset-row");
      if (!row) return;
      state.dragId = row.getAttribute("data-id") || "";
      if (e.dataTransfer) {
        e.dataTransfer.effectAllowed = "move";
        try {
          e.dataTransfer.setData("text/plain", state.dragId);
        } catch (x) {
          /* a sandboxed drag has no data store */
        }
      }
      row.classList.add("dragging");
    });
    listEl.addEventListener("dragend", function (e) {
      const row = deps.dom.closest(e.target, ".ue-preset-row");
      if (row) row.classList.remove("dragging");
      listEl.querySelectorAll(".dragover").forEach(function (r) {
        r.classList.remove("dragover");
      });
      state.dragId = null;
    });
    listEl.addEventListener("dragover", function (e) {
      if (!state.dragId) return;
      e.preventDefault();
      const row = deps.dom.closest(e.target, ".ue-preset-row");
      listEl.querySelectorAll(".dragover").forEach(function (r) {
        if (r !== row) r.classList.remove("dragover");
      });
      if (row && row.getAttribute("data-id") !== state.dragId) row.classList.add("dragover");
    });
    listEl.addEventListener("drop", function (e) {
      e.preventDefault();
      const row = deps.dom.closest(e.target, ".ue-preset-row");
      if (!row || !state.dragId) return;
      const targetId = row.getAttribute("data-id") || "";
      if (targetId !== state.dragId) dropPreset(state.dragId, targetId);
    });
    listEl.addEventListener("change", function (e) {
      const target = deps.dom.target(e);
      if (!target || !target.classList.contains("ue-preset-chk")) return;
      const row = target.closest(".ue-preset-row");
      if (!row) return;
      const pid = row.getAttribute("data-id") || "";
      const checked = "checked" in target && !!target.checked;
      const next = pePresetToggle(presets.load(), pid, checked);
      presets.save(next);
      const p = next.find((x) => x.id === pid);
      if (p) row.classList.toggle("enabled", p.enabled);
    });
  }

  return { renderPresetTab: renderPresetTab };
}
