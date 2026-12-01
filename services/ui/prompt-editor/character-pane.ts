/**
 * The 角色 pane: the card list, the inline editor, the SillyTavern/PNG import and the two exports.
 *
 * Why one module: the list and the editor share the same card record and the same three field-map
 * keys (`data-cf`); the import's report is built from the saves this pane performs. The PNG chunk
 * reader and the field→card mapping stay in services/ui/prompt-editor.ts — this file only owns the
 * DOM and the async save chain.
 * @module services/ui/prompt-editor/character-pane
 */
import type { PromptEditorDeps, EditorCharacterApi } from "./deps";
import type { EditorExport } from "./export";
import type { ImportReport } from "../prompt-editor";
import { peCardToV2, peCardsFromAny, peCardsWithBook, peCharSaveFields, peCharSummary, peExportName, peImportReportLines, pePngCardToJson } from "../prompt-editor";
import type { UE_A } from "./ui";
import { findTab, ueIcon } from "./ui";
import { arrOf, recordsOf } from "./values";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

const GENDER_PH = "女 / 男 / 双性 / 无性别 / 自定义";

export interface EditorCharacterPane {
  renderCharacterTab(): void;
}

function messageOf(e: unknown): string {
  if (e && typeof e === "object" && "message" in e) return String(e.message);
  return String(e);
}

/** The saved card's spec, or null when the save produced no record. */
function specOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || !("spec" in value)) return null;
  const spec = value.spec;
  return spec && typeof spec === "object" && !Array.isArray(spec) ? recordsOf([spec])[0] || null : null;
}

/**
 * Build the pane.
 * @param deps - platform ports.
 * @param exporter - the JSON exit.
 * @returns The one renderer the shell calls.
 */
export function createCharacterPane(deps: PromptEditorDeps, exporter: EditorExport): EditorCharacterPane {
  function charApi(): EditorCharacterApi | null {
    return deps.services.character;
  }

  function charList(cards: Array<Record<string, unknown>>, activeId: string): DocumentFragment {
    const frag = domSvc.frag();
    if (!cards.length) {
      frag.appendChild(
        domSvc.el("div", { class: "ue-empty" }, "还没有角色卡。点上方「新建角色卡」创建；也可以「导入」网上找的 SillyTavern V2 卡或 PNG 卡。"),
      );
      return frag;
    }
    cards.forEach(function (c) {
      const on = c.id === activeId;
      const sub = peCharSummary(c);
      const row = domSvc.el("div", { class: "ue-preset-row" + (on ? " enabled" : ""), attrs: { "data-id": String(c.id == null ? "" : c.id) } });
      const tog = domSvc.el("label", { class: "ue-preset-tog", attrs: { title: on ? "当前使用 · 点击卸下（改为非角色模式）" : "点击设为当前角色" } });
      tog.appendChild(domSvc.el("input", { class: "ue-preset-chk ue-char-chk", attrs: { type: "checkbox", checked: on ? true : undefined } }));
      row.appendChild(tog);
      const name = domSvc.el("span", { class: "ue-preset-name" });
      const line = domSvc.el("span", { class: "ue-char-line" });
      line.appendChild(domSvc.el("span", { class: "ue-char-ava" }, String(c.icon || "🙂")));
      line.appendChild(domSvc.text(String(c.name || "(未命名)")));
      if (on) {
        line.appendChild(domSvc.text(" "));
        line.appendChild(domSvc.el("span", { class: "ue-char-cur" }, "当前"));
      }
      name.appendChild(line);
      row.appendChild(name);
      const prev = domSvc.el("div", { class: "ue-preset-preview" });
      const summary = String(sub == null ? "" : sub);
      if (summary) prev.appendChild(domSvc.text(summary));
      else prev.appendChild(domSvc.el("em", {}, "（无描述）"));
      row.appendChild(prev);
      const ops = domSvc.el("div", { class: "ue-preset-ops" });
      const editBtn = domSvc.el("button", { class: "ue-mini ue-char-edit", attrs: { title: "编辑" } });
      editBtn.appendChild(ueIcon("pencil"));
      ops.appendChild(editBtn);
      const delBtn = domSvc.el("button", { class: "ue-mini danger ue-char-del", attrs: { title: "删除" } });
      delBtn.appendChild(ueIcon("close"));
      ops.appendChild(delBtn);
      row.appendChild(ops);
      frag.appendChild(row);
    });
    return frag;
  }

  function pngPorts(): { fromBase64(b64: string): Uint8Array; decodeBytes(bytes: Uint8Array): string } {
    return {
      fromBase64(b64: string) {
        const bin = atob(b64);
        const out = new Uint8Array(bin.length);
        for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
        return out;
      },
      decodeBytes(bytes: Uint8Array) {
        return new TextDecoder().decode(bytes);
      },
    };
  }

  function editCharById(id: string): void {
    const api = charApi();
    if (!api) return;
    Promise.resolve(api.getAllCards()).then(function (raw) {
      const cards = recordsOf(raw);
      const c = cards.find((x) => x.id === id);
      editChar(c || null);
    });
  }

  function deleteChar(id: string): void {
    const api = charApi();
    if (!api) return;
    Promise.resolve(api.getAllCards()).then(function (raw) {
      const cards = recordsOf(raw);
      const c = cards.find((x) => x.id === id);
      if (!deps.ui.confirm("删除角色卡「" + ((c && c.name) || id) + "」？此操作不可撤销。")) return;
      const del = api.deleteCard;
      if (!del) return;
      Promise.resolve(del.call(api, id)).then(function () {
        renderCharacterTab();
      });
    });
  }

  function editChar(card: Record<string, unknown> | null): void {
    const slot = deps.dom.byId("ueCharEditor");
    if (!slot) return;
    const isNew = !card || !card.id;
    const c = card || {};
    const rules: unknown[] = Array.isArray(c.rules) ? c.rules.slice() : [];
    while (rules.length < 3) rules.push("");
    const qa: Array<Record<string, unknown>> = Array.isArray(c.exampleQA) ? c.exampleQA.filter((x): x is Record<string, unknown> => !!x && typeof x === "object" && !Array.isArray(x)) : [];
    while (qa.length < 2) qa.push({ user: "", character: "" });
    const F = function (lb: string, k: string, v: unknown, ph?: string): HTMLElement {
      const wrap = domSvc.el("label", { class: "ue-field" });
      wrap.appendChild(domSvc.el("span", {}, lb));
      wrap.appendChild(
        domSvc.el("input", {
          class: "ue-input",
          attrs: { "data-cf": k, value: String(v == null ? "" : v), placeholder: ph || "" },
        }),
      );
      return wrap;
    };
    const I = function (k: string, v: unknown, ph?: string, mb?: number): HTMLElement {
      const attrs: Record<string, string | number | boolean> = { "data-cf": k, value: String(v == null ? "" : v), placeholder: ph || "" };
      if (mb) attrs.style = "margin-bottom:6px;";
      return domSvc.el("input", { class: "ue-input", attrs: attrs });
    };
    const editor = domSvc.el("div", { class: "ue-editor-card" });
    const head = domSvc.el("div", { class: "ue-editor-head" });
    head.appendChild(ueIcon(isNew ? "plus" : "pencil"));
    head.appendChild(domSvc.text(isNew ? " 新建角色卡" : " 编辑：" + String(c.name || "")));
    editor.appendChild(head);
    editor.appendChild(F("角色名 *", "name", c.name, "角色名称"));
    const grid2 = domSvc.el("div", { class: "ue-char-grid2" });
    grid2.appendChild(F("性别", "gender", c.gender, GENDER_PH));
    grid2.appendChild(F("年龄", "age", c.age, "如：18 / 二十出头（影响立绘）"));
    editor.appendChild(grid2);
    editor.appendChild(F("身份/背景", "identity", c.identity, "如：高中生 / 修仙者（可空）"));
    editor.appendChild(F("场景", "scenario", c.scenario, "如：雨夜的旧书店（对应 ST 的 scenario；可空）"));
    editor.appendChild(F("头像 emoji", "icon", c.icon, "🙂"));
    editor.appendChild(F("性格关键词", "personality", c.personality, "如：包容、耐心"));
    editor.appendChild(F("说话方式", "speakingStyle", c.speakingStyle, "如：轻声细语"));
    const rulesField = domSvc.el("label", { class: "ue-field" });
    rulesField.appendChild(domSvc.el("span", {}, "行为铁则（最多 3 条）"));
    rulesField.appendChild(I("r0", rules[0], "铁则 1", 1));
    rulesField.appendChild(I("r1", rules[1], "铁则 2", 1));
    rulesField.appendChild(I("r2", rules[2], "铁则 3"));
    editor.appendChild(rulesField);
    editor.appendChild(F("开场白", "opening", c.openingLine, "第一句话"));
    const qaField1 = domSvc.el("label", { class: "ue-field" });
    qaField1.appendChild(domSvc.el("span", {}, "示例对话 1"));
    qaField1.appendChild(I("q0u", qa[0].user, "用户说", 1));
    qaField1.appendChild(I("q0c", qa[0].character, "角色回"));
    editor.appendChild(qaField1);
    const qaField2 = domSvc.el("label", { class: "ue-field" });
    qaField2.appendChild(domSvc.el("span", {}, "示例对话 2"));
    qaField2.appendChild(I("q1u", qa[1].user, "用户说", 1));
    qaField2.appendChild(I("q1c", qa[1].character, "角色回"));
    editor.appendChild(qaField2);
    const foot = domSvc.el("div", { class: "ue-editor-foot" });
    foot.appendChild(domSvc.el("button", { class: "ue-btn ue-btn-primary", attrs: { id: "ueCharSave" } }, isNew ? "新建" : "保存修改"));
    foot.appendChild(domSvc.el("button", { class: "ue-btn", attrs: { id: "ueCharCancel" } }, "取消"));
    editor.appendChild(foot);
    domSvc.setHtml(slot, editor);
    slot.scrollIntoView({ behavior: "smooth", block: "nearest" });
    const cancelBtn = deps.dom.byId("ueCharCancel");
    if (cancelBtn) {
      cancelBtn.addEventListener("click", function () {
        domSvc.clear(slot);
      });
    }
    const saveBtn = deps.dom.byId("ueCharSave");
    if (saveBtn) {
      saveBtn.addEventListener("click", async function () {
        const api = charApi();
        if (!api) return;
        const read = function (k: string): string {
          const el = slot.querySelector('[data-cf="' + k + '"]');
          return deps.dom.value(el).trim();
        };
        const keys = ["name", "gender", "age", "identity", "scenario", "icon", "personality", "speakingStyle", "r0", "r1", "r2", "opening", "q0u", "q0c", "q1u", "q1c"];
        const fields: Record<string, string> = {};
        for (const k of keys) fields[k] = read(k);
        const merged = peCharSaveFields(card || null, fields);
        if (!merged.ok) {
          deps.ui.alert("角色名不能为空");
          return;
        }
        try {
          const save = api.saveCard;
          if (!save) throw new TypeError("saveCard is not a function");
          await Promise.resolve(save.call(api, merged.card));
          renderCharacterTab();
        } catch (e) {
          deps.ui.alert("保存失败：" + messageOf(e));
        }
      });
    }
  }

  /**
   * Import a card file. Cards are saved one after another so a single failure does not abort the
   * batch, and the report is built from what actually landed — including the asset count read back
   * from the stored card, which the data layer's quota may have trimmed.
   */
  function importCharFile(text: unknown, fname: string, isBinaryPng?: boolean): void {
    const api = charApi();
    if (!api) {
      deps.ui.alert("角色卡模块未就绪（character.js 未加载），请刷新页面后重试。");
      return;
    }
    let data: unknown;
    if (isBinaryPng) data = text; // the caller already decoded the PNG
    else {
      try {
        data = JSON.parse(String(text));
      } catch (e) {
        deps.ui.alert("JSON 解析失败：" + messageOf(e));
        return;
      }
    }
    const pack = peCardsFromAny(data);
    if (!pack.cards.length) {
      deps.ui.alert("未识别到角色卡（支持 SillyTavern V1/V2/V3 单卡或多卡数组、PNG 卡、本应用导出）" + (pack.rejected ? "；被拒 " + pack.rejected + " 个" : ""));
      return;
    }
    let saved = 0;
    let chain: Promise<unknown> = Promise.resolve();
    // `savedSpecs` stays index-aligned with `reports`: a failed save pushes null so the two lists can
    // still be read in parallel.
    const savedSpecs: Array<Record<string, unknown> | null> = [];
    for (const c of pack.cards) {
      chain = chain.then(function () {
        const save = api.saveCard;
        if (!save) throw new TypeError("saveCard is not a function");
        return Promise.resolve(save.call(api, c));
      });
      chain = chain.then(
        function (sc) {
          saved++;
          savedSpecs.push(specOf(sc));
        },
        function () {
          savedSpecs.push(null);
        },
      );
    }
    // An embedded world book is only merged for a single card: with a pack there is no way to tell
    // which book belongs to which card, so the count is reported instead of guessed.
    let loreImported = 0;
    let loreSkipped = 0;
    const lore = deps.services.lorebook;
    if (!pack.isArray && lore && lore.parseSillyTavernBook) {
      const book = arrOf(lore.parseSillyTavernBook(data, (pack.cards[0] && pack.cards[0].name) || "import"));
      if (book.length) loreImported = lore.importAll ? lore.importAll(book, { merge: true }) : 0;
    } else if (pack.isArray) {
      loreSkipped = peCardsWithBook(data);
    }
    chain.then(function () {
      renderCharacterTab();
      const reports: ImportReport[] = pack.reports;
      const lines = peImportReportLines({
        saved: saved,
        reports: reports,
        savedSpecs: savedSpecs,
        loreImported: loreImported,
        loreSkipped: loreSkipped,
        rejected: pack.rejected,
      });
      deps.ui.alert(lines.join("\n"));
    });
  }

  function renderCharacterTab(): void {
    const t = findTab("character");
    const body = deps.dom.byId("ueBody");
    if (!t || !body) return;
    const api = charApi();
    if (!api) {
      const panel = domSvc.el("div", { class: "ue-panel" });
      const head = domSvc.el("div", { class: "ue-panel-head" });
      const icon = domSvc.el("span", { class: "ue-panel-icon" });
      icon.appendChild(ueIcon(t.icon));
      head.appendChild(icon);
      head.appendChild(domSvc.el("span", { class: "ue-panel-name" }, t.label));
      panel.appendChild(head);
      panel.appendChild(domSvc.el("div", { class: "ue-empty" }, "角色卡模块尚未就绪（character.js 未加载）,请刷新页面后重试。"));
      domSvc.setHtml(body, panel);
      return;
    }
    let cards: Array<Record<string, unknown>> = [];
    Promise.resolve(api.getAllCards())
      .then(
        function (raw) {
          cards = recordsOf(raw);
        },
        function () {
          cards = [];
        },
      )
      .then(function () {
        let activeId = "";
        try {
          activeId = deps.storage.get("tavern_active_char_id") || "";
        } catch (e) {
          /* a storage-less context has no active card */
        }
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
        toolbar.appendChild(mkButton("ue-btn ue-btn-primary", "ueCharNew", "plus", "新建角色卡"));
        toolbar.appendChild(
          mkButton(
            "ue-btn",
            "ueCharImport",
            "imp",
            "导入",
            "导入角色卡：SillyTavern V1/V2 JSON、PNG 卡（内嵌 tEXt）、本应用导出数组；内嵌世界书一并导入",
          ),
        );
        toolbar.appendChild(domSvc.el("input", { attrs: { type: "file", id: "ueCharFile", accept: ".json,application/json,.png,image/png" }, style: "display:none" }));
        toolbar.appendChild(
          mkButton(
            "ue-btn",
            "ueCharExport",
            "exp",
            "导出 V2",
            "导出为 SillyTavern Card V2（可被 ST 等工具直接读取；内部扩展挂 data.extensions.ownchat(并双写旧键 omnigent 兼容老导出)；卡内 V3 assets 一并带回）",
          ),
        );
        toolbar.appendChild(
          mkButton("ue-btn", "ueCharExportRaw", "file", "内部 JSON", "本应用内部格式（含好感度阈值等本平台专有字段，仅供本应用回导/备份）"),
        );
        toolbar.appendChild(domSvc.el("span", { class: "ue-toolbar-spacer" }));
        toolbar.appendChild(domSvc.el("span", { class: "ue-count" }, "共 " + cards.length + " 条"));
        panel.appendChild(toolbar);
        const listBox = domSvc.el("div", { class: "ue-preset-list", attrs: { id: "ueCharList" } });
        listBox.appendChild(charList(cards, activeId));
        panel.appendChild(listBox);
        panel.appendChild(domSvc.el("div", { class: "ue-editor-slot", attrs: { id: "ueCharEditor" } }));
        domSvc.setHtml(body, panel);

        const newBtn = deps.dom.byId("ueCharNew");
        if (newBtn) newBtn.addEventListener("click", function () { editChar(null); });
        const exportBtn = deps.dom.byId("ueCharExport");
        if (exportBtn) {
          exportBtn.addEventListener("click", function () {
            const lb = deps.services.lorebook;
            const lore = lb ? recordsOf(lb.getAll()) : [];
            const v2 = cards.map(function (c) {
              return peCardToV2(c, lore.filter(function (e) {
                return e && e.scope === "perCard" && e.boundCardId === c.id;
              }));
            });
            exporter.downloadJson(
              peExportName("chars-v2", new Date().toISOString()),
              JSON.stringify(v2.length === 1 ? v2[0] : v2, null, 2),
              "已导出 " + v2.length + " 张（V2 标准格式，含内嵌世界书）",
            );
          });
        }
        const exportRaw = deps.dom.byId("ueCharExportRaw");
        if (exportRaw) {
          exportRaw.addEventListener("click", function () {
            exporter.downloadJson(peExportName("chars-internal", new Date().toISOString()), JSON.stringify(cards, null, 2), "已导出 " + cards.length + " 张（本应用内部格式）");
          });
        }

        const fileEl = deps.dom.input("ueCharFile");
        const impBtn = deps.dom.byId("ueCharImport");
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
            const isPng = /\.png$/i.test(f.name) || f.type === "image/png";
            // PNG cards carry base64 JSON in a tEXt chunk and must be read as bytes: a text read destroys
            // the chunk layout, which is why the old version reported "JSON 解析失败" on every PNG.
            rd.onload = function () {
              if (isPng) {
                const buf = rd.result;
                try {
                  const bytes = buf instanceof ArrayBuffer ? new Uint8Array(buf) : new Uint8Array(0);
                  importCharFile(pePngCardToJson(bytes, pngPorts()), f.name, true);
                } catch (e) {
                  deps.ui.alert("PNG 角色卡解析失败：" + messageOf(e));
                }
              } else {
                importCharFile(String(rd.result || ""), f.name);
              }
            };
            if (isPng) rd.readAsArrayBuffer(f);
            else rd.readAsText(f);
          });
        }

        const listEl = deps.dom.byId("ueCharList");
        if (!listEl) return;
        listEl.addEventListener("click", function (e) {
          const row = deps.dom.closest(e.target, ".ue-preset-row");
          if (!row) return;
          const id = row.getAttribute("data-id") || "";
          const act = deps.dom.closest(e.target, ".ue-char-edit,.ue-char-del");
          if (!act) return;
          if (act.classList.contains("ue-char-edit")) editCharById(id);
          else if (act.classList.contains("ue-char-del")) deleteChar(id);
        });
        listEl.addEventListener("change", function (e) {
          const target = deps.dom.target(e);
          if (!target || !target.classList.contains("ue-char-chk")) return;
          const row = target.closest(".ue-preset-row");
          if (!row) return;
          const apiNow = charApi();
          if (!apiNow) return;
          const setActive = apiNow.setActiveId;
          // '' detaches the card: checked means "in use", and this single-select column can be cleared.
          if (setActive) {
            try {
              const checked = "checked" in target && !!target.checked;
              setActive.call(apiNow, checked ? row.getAttribute("data-id") || "" : "");
            } catch (x) {
              /* a failing active-card write must not block the repaint */
            }
          }
          renderCharacterTab();
        });
      });
  }

  return { renderCharacterTab: renderCharacterTab };
}
