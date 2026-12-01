/**
 * The skills settings card: the master switch, the per-skill rows, the four import paths (paste,
 * file, URL, starter library) and the ZIP pack chain.
 *
 * Everything here used to be the second half of `tooling/l0/wiring/skills.js`. The store logic and
 * the catalogue text stayed in services/agent/skills.ts (the host); this module owns the DOM — the
 * same ids (`skillSystemCard`, `skillList`, `skillGlobalToggle`, `skillPasteText`,
 * `skillImportStatus`, …) and the same copy, byte for byte, because the settings shell and the
 * i18n text pass both address them.
 *
 * Mounting goes through the slot registry's declareCard with an explicit id, and the body markup is
 * the verbatim `extra` string the old card passed to the shell — no field was reordered.
 * @module services/agent/skills/card
 */
import type { SkillsApi } from "../skills";
import type { SkillsDeps, SkillsEl } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** What the product publishes and the wiring mounts. */
export interface SkillsCard {
  /** Re-render the row list from the store (the store's onChange target). */
  renderList(): void;
  /** Declare the card into its settings slot (idempotent through the registry). */
  mountCard(): void;
}

/** Import receipt from the ZIP pack importer; only the three arrays are read. */
interface ZipImportResult {
  imported?: unknown[];
  skipped?: unknown[];
  errors?: Array<{ message?: unknown; code?: unknown }>;
}

/** `unknown` → record; scalars and arrays yield an empty record. */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  }
  return out;
}

/** `unknown` → the importer's three arrays, tolerating a malformed receipt. */
function zipResultOf(value: unknown): ZipImportResult {
  const rec = recOf(value);
  const imported = Array.isArray(rec.imported) ? rec.imported : [];
  const skipped = Array.isArray(rec.skipped) ? rec.skipped : [];
  const errors: Array<{ message?: unknown; code?: unknown }> = [];
  if (Array.isArray(rec.errors)) {
    for (let i = 0; i < rec.errors.length; i++) {
      const e = recOf(rec.errors[i]);
      errors.push({ message: e.message, code: e.code });
    }
  }
  return { imported: imported, skipped: skipped, errors: errors };
}

/** ZIP import result → one readable line; errors with nothing imported read as a failure. */
function zipResultText(result: ZipImportResult | null): string {
  if (!result) return "导入失败：无返回";
  const imported = result.imported || [];
  const skipped = result.skipped || [];
  const errors = result.errors || [];
  const n = imported.length;
  const s = skipped.length;
  const e = errors.length;
  const firstRec: Record<string, unknown> = e && errors[0] ? recOf(errors[0]) : {};
  const first = e && (firstRec.message || firstRec.code) ? String(firstRec.message || firstRec.code) : "";
  if (!n && e) return "导入失败：" + (first || "无法识别技能包");
  let text = "已导入 " + n + " 条，跳过 " + s + " 条" + (e ? "，错误 " + e + " 条" : "");
  if (e && first) text += "（" + first + "）";
  if (n) text += "。导入的技能默认未列入目录，请在上方勾选。";
  return text;
}

/** The card body markup, verbatim from the old wiring (field classes come from the shared CSS). */
const CARD_EXTRA =
  '<div class="rowline"><div class="toggle"><input type="checkbox" id="skillGlobalToggle"><label for="skillGlobalToggle">启用技能目录（总开关）</label></div></div>'
  + '<div id="skillList" style="display:flex;flex-direction:column;gap:6px;margin-top:8px;"></div>'
  + '<div style="margin-top:14px;"><div style="font-size:12px;color:var(--muted);margin-bottom:6px;">导入技能</div>'
  + '<textarea id="skillPasteText" rows="4" placeholder="粘贴 SKILL.md 内容…" class="field-input field-input--fluid field-input--pad-lg" style="resize:vertical;"></textarea>'
  + '<div class="rowline" style="margin-top:8px;"><div></div><div class="btns">'
  + '<button class="smallbtn" id="skillPasteBtn">从文本导入</button>'
  + '<button class="smallbtn" id="skillFileBtn">从文件导入</button>'
  + '<input type="file" id="skillFileInput" accept=".md,.markdown,.txt" style="display:none">'
  + '<button class="smallbtn" id="skillZipBtn">导入技能包（ZIP）</button>'
  + '<input type="file" id="skillZipInput" accept=".zip,application/zip" style="display:none">'
  + '<button class="smallbtn" id="skillSampleBtn">导入起始技能库</button>'
  + '</div></div>'
  + '<div class="rowline" style="margin-top:6px;align-items:center;gap:8px;"><input type="text" id="skillUrlInput" placeholder="GitHub raw 链接（raw.githubusercontent.com/…/SKILL.md）" class="field-input field-input--fluid field-input--pad-lg" style="flex:1;"><button class="smallbtn" id="skillUrlBtn">拉取</button></div>'
  + '<div id="skillImportStatus" style="font-size:11px;color:var(--muted);margin-top:8px;"></div></div>'
  + '<div class="settings-warn"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 9v4"/><path d="M12 17h.01"/><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/></svg><span>第三方 / 社区技能可能含提示词注入，<b>导入后默认不进目录</b>；请先阅读正文再手动列入。正文超过 6000 字会在加载时被工具结果裁剪；含 reference 的技能当前不加载附件（P1：等 agent 工作区成熟再做按需读）。</span></div>';

/**
 * Build the skills card.
 * @param deps - page ports resolved by the adapter.
 * @param api - the store (created first with this card's renderList as onChange).
 * @returns The row renderer and the slot declaration.
 */
export function createSkillsCard(deps: SkillsDeps, api: SkillsApi): SkillsCard {
  const dom = deps.dom;

  function renderList(): void {
    const box = dom.byId("skillList");
    if (!box) return;
    const arr = api.getAll().slice().sort(function (a, b) { return Number(a.order ?? 0) - Number(b.order ?? 0); }).filter(Boolean);
    if (!arr.length) {
      domSvc.setHtml(box, domSvc.htmlRaw('<div style="font-size:12px;color:var(--muted);">暂无技能。可从下方导入 SKILL.md 或技能包。</div>'));
      return;
    }
    // Master switch off dims the whole column but keeps the checkboxes: what is off is the catalogue,
    // not the individual selections.
    const off = !api.isGlobalEnabled();
    const frag = domSvc.frag();
    for (const s of arr) {
      const id = String(s.id || "");
      const name = String(s.name || "未命名技能").trim() || "未命名技能";
      let desc = String(s.description || "").replace(/\s+/g, " ").trim();
      desc = desc ? desc : "（未写描述）";
      const src = String(s.source || "import");
      const len = String(s.content || "").length;
      const row = domSvc.el("div", {
        style: "display:flex;gap:8px;align-items:flex-start;padding:6px 0;border-bottom:1px solid var(--border,#2a2a2a);" + (off ? "opacity:.55;" : ""),
      });
      row.appendChild(
        domSvc.el("input", {
          attrs: { type: "checkbox", "data-act": "toggle", "data-id": id, checked: s.enabled ? true : undefined, title: "列入 agent 技能目录" },
          style: "margin-top:2px;flex:0 0 auto;",
        }),
      );
      const bodyBox = domSvc.el("div", { style: "flex:1;min-width:0;" });
      bodyBox.appendChild(domSvc.el("div", { style: "font-size:13px;word-break:break-word;" }, name));
      bodyBox.appendChild(domSvc.el("div", { style: "font-size:11px;color:var(--muted);word-break:break-word;" }, desc));
      bodyBox.appendChild(
        domSvc.el(
          "div",
          { style: "font-size:10px;color:var(--muted);" },
          "来源 " + src + " · 正文 " + len + " 字" + (len > api.bodyWarn ? " · 超过 " + api.bodyWarn + "：加载时会被工具结果裁剪，建议精简" : ""),
        ),
      );
      row.appendChild(bodyBox);
      row.appendChild(domSvc.el("button", { class: "smallbtn", attrs: { "data-act": "del", "data-id": id }, style: "flex:0 0 auto;" }, "删除"));
      frag.appendChild(row);
    }
    domSvc.setHtml(box, frag);
  }

  function setMsg(status: SkillsEl | null, text: string): void {
    if (status) status.textContent = text || "";
  }

  function wireCard(card: SkillsEl): void {
    const status = dom.q(card, "#skillImportStatus");

    const gt = dom.q(card, "#skillGlobalToggle");
    if (gt) { gt.checked = api.isGlobalEnabled(); gt.addEventListener("change", function () { api.setGlobalEnabled(gt.checked); }); }

    const listEl = dom.q(card, "#skillList");
    if (listEl) {
      listEl.addEventListener("change", function (e) {
        const t = dom.closest(e.target, 'input[data-act="toggle"]');
        if (!t) return;
        api.setEnabled(t.getAttribute("data-id"), t.checked);
      });
      listEl.addEventListener("click", async function (e) {
        const b = dom.closest(e.target, 'button[data-act="del"]');
        if (!b) return;
        const ok = await deps.confirmDelete();
        if (!ok) return;
        api.remove(b.getAttribute("data-id"));
        renderList();
      });
    }

    const pasteBtn = dom.q(card, "#skillPasteBtn"), pasteText = dom.q(card, "#skillPasteText");
    if (pasteBtn && pasteText) pasteBtn.addEventListener("click", function () {
      try {
        const s = api.importFromText(pasteText.value, "paste");
        pasteText.value = "";
        renderList();
        setMsg(status, "已导入「" + s.name + "」" + api.sizeHint(s) + "（默认未列入目录，请在上方勾选）");
      } catch (e) {
        setMsg(status, "导入失败：" + (e && e.message || e));
      }
    });

    const fileBtn = dom.q(card, "#skillFileBtn"), fileInput = dom.q(card, "#skillFileInput");
    if (fileBtn && fileInput) {
      fileBtn.addEventListener("click", function () { fileInput.click(); });
      fileInput.addEventListener("change", function (e) {
        const target = dom.of(e.target);
        const f = target && target.files && target.files[0];
        if (!f) return;
        const reader = deps.fileReader();
        if (!reader) { setMsg(status, "读取文件失败"); return; }
        reader.onload = function () {
          try {
            const s = api.importFromText(String(reader.result), f.name);
            renderList();
            setMsg(status, "已从文件导入「" + s.name + "」" + api.sizeHint(s));
          } catch (err) {
            setMsg(status, "导入失败：" + (err && err.message || err));
          }
        };
        reader.onerror = function () { setMsg(status, "读取文件失败"); };
        reader.readAsText(f);
        fileInput.value = "";
      });
    }

    const urlBtn = dom.q(card, "#skillUrlBtn"), urlInput = dom.q(card, "#skillUrlInput");
    if (urlBtn && urlInput) urlBtn.addEventListener("click", async function () {
      urlBtn.disabled = true;
      setMsg(status, "拉取中…");
      try {
        const s = await api.importFromUrl(urlInput.value);
        urlInput.value = "";
        renderList();
        setMsg(status, "已从链接导入「" + s.name + "」" + api.sizeHint(s) + "（外部内容：建议先读一遍再列入目录）");
      } catch (e) {
        setMsg(status, "拉取失败：" + (e && e.message || e));
      }
      urlBtn.disabled = false;
    });

    const sampleBtn = dom.q(card, "#skillSampleBtn");
    if (sampleBtn) sampleBtn.addEventListener("click", async function () {
      sampleBtn.disabled = true;
      setMsg(status, "拉取起始技能库…");
      try {
        const n = await api.importStarterLibrary();
        renderList();
        setMsg(status, n ? ("已导入起始技能库 " + n + " 条（默认未列入目录，逐条阅读后再勾）。") : "起始技能库已全部导入过，无新增。");
      } catch (e) {
        setMsg(status, "导入失败：" + (e && e.message || e));
      }
      sampleBtn.disabled = false;
    });

    const zipBtn = dom.q(card, "#skillZipBtn"), zipInput = dom.q(card, "#skillZipInput");
    if (zipBtn && zipInput) {
      zipBtn.addEventListener("click", function () { zipInput.click(); });
      zipInput.addEventListener("change", async function (e) {
        const target = dom.of(e.target);
        const f = target && target.files && target.files[0];
        if (!f) { zipInput.value = ""; return; }
        zipBtn.disabled = true;
        setMsg(status, "读取技能包…");
        try {
          const buf = new Uint8Array(await f.arrayBuffer());
          if (!deps.zipReadReady()) await deps.loadScriptOnce("/shared/lib/zip-read.js");
          if (!deps.hasSkillsImport()) await deps.loadScriptOnce("/services/agent/skills-import.js");
          const skillsImport = deps.skillsImport();
          if (!skillsImport || typeof skillsImport.importZipBytes !== "function") throw new Error("技能包模块未就绪");
          const r = await skillsImport.importZipBytes(buf, { onConflict: "skip" });
          renderList();
          setMsg(status, zipResultText(zipResultOf(r)));
        } catch (err) {
          setMsg(status, "导入失败：" + (err && err.message || err));
        }
        zipBtn.disabled = false;
        zipInput.value = "";
      });
    }
  }

  function mountCard(): void {
    // 2026-11-28 card-shell batch 2: shell + declareCard; the guard id already sat on the card
    // element. The trailing settings-warn block is not a settings-tip, so it rides in extra
    // verbatim — no tip field. wireCard/renderList keep working on the same ids.
    deps.declareCard({
      id: "skillSystemCard",
      slotId: "setSkillSlot",
      build: function (slot) {
        // Field material lives in the shared .field-input classes (styles-controls.css); the inline
        // string this used to carry was byte-equal to field-input--fluid + field-input--pad-lg.
        const card = deps.createCardShell({
          id: "skillSystemCard",
          title: "Skill 系统",
          desc: '导入 <b>SKILL.md</b>（纯 Markdown + YAML frontmatter）。技能走<b>三级渐进披露</b>：只有「名称 + 描述」这一行目录挂在 <b>agent 模式</b>的系统提示里，正文由 agent 需要时自己调 <code>load_skill</code> 取 —— 这是 Anthropic Agent Skills / DeepSeek Harness / ZCode 的通行做法（摘要常驻、正文按需）。<b>普通对话不挂技能。</b>随云同步、跨设备可用。',
          extra: CARD_EXTRA,
        });
        deps.dom.append(slot, card);
        wireCard(card);
        renderList();
        return card;
      },
    });
  }

  return { renderList: renderList, mountCard: mountCard };
}
