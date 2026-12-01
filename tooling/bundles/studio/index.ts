/* 创作工坊 · 页面入口 (studio/index.ts) — bundle 源（ESM）
 图文故事台：左故事底稿 / 右图文成稿 + 角色提取。
 纯前端：① 写故事 → 自动按段落排成图文稿 → 按段/全文配图（主站图像渠道）；② 次级流程：解析为
 角色卡(统一存储 chars 表，经 /api/data/tx) + 世界书(LS tavern_lorebook_v1)，角色卡可一键配立绘。
 复用 /api/chat（文本·服务端持密钥·流式）与 /img/v1/*（图像·需「图像工坊」标签内填入的 API Key）；
 模型下拉从 /config.js 下发的 window.APP_MODELS_* 动态生成，与聊天页一致。

 迁自 public/tools/studio/app.js：外层 IIFE（原本只为「不落全局」）由 ESM 模块作用域接替，
 顶层 var/function 的可观察行为不变；window.* 端口仍是同源前置脚本的显式契约。 */
import { chatStreamOf, messageOf, propOf } from "../page-ports.ts";
import type { ChatCallOpts } from "../page-ports.ts";

/** 页面 id 唯一，元素类型由调用点声明（与 lib.dom 的 querySelector 泛型同义）。 */
var $ = function <T extends Element = HTMLElement>(s: string): T | null { return document.querySelector<T>(s); };
var el = function (tag: string, cls?: string, html?: string): HTMLElement {
  var e = document.createElement(tag);
  if (cls) e.className = cls;
  if (html != null) e.innerHTML = html;
  return e;
};
var ESC_MAP: Record<string, string> = { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" };
var esc = function (s: unknown): string { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return ESC_MAP[c]; }); };
var SVG_USER = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="8" r="4"/><path d="M4 21a8 8 0 0 1 16 0"/></svg>';
var SVG_GLOBE = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M3 12h18"/><path d="M12 3c2.6 2.7 2.6 15.3 0 18c-2.6-2.7-2.6-15.3 0-18z"/></svg>';
var SVG_IMG = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round"><rect x="3" y="4.5" width="18" height="15" rx="2.2"/><circle cx="8.5" cy="10" r="1.7"/><path d="M4 17l5-4.5 3.5 3 3-2.5 4.5 4"/></svg>';

/** 事件目标上最近的匹配元素；非元素目标（文档节点）没有 closest。 */
function closestOf(target: EventTarget | null, selector: string): Element | null {
  return target instanceof Element ? target.closest(selector) : null;
}
/** data-i 一类数字属性；缺失时与原实现同样得到 NaN，由调用点的存在性判断挡掉。 */
function attrNum(target: Element, name: string): number {
  return parseInt(target.getAttribute(name) || "", 10);
}

interface ModelEntry {
  id: string;
  label: string;
}
interface ModelChoice {
  mode: string;
  model?: string;
}
type DataRow = Record<string, unknown>;
interface StudioData {
  characters: DataRow[];
  lorebook: DataRow[];
}
interface CharacterCard {
  id: string;
  name: string;
  gender: string;
  age: string;
  identity: string;
  scenario: string;
  spec: null;
  icon: string;
  avatar: string;
  enableAffection: boolean;
  personality: string;
  speakingStyle: string;
  rules: string[];
  openingLine: string;
  exampleQA: { user: string; character: string }[];
  affectionThresholds: unknown[];
}
interface LoreEntry {
  id: string;
  name: string;
  keywords: string[];
  content: string;
  alwaysOn: boolean;
  priority: number;
  scope: string;
  boundCardId: string;
  enabled: boolean;
  source: string;
}
interface TxStatement {
  sql: string;
  params: unknown[];
}
interface TxBody {
  ok?: boolean;
  error?: string;
}
/** 本页发出的图像生成请求：不传 model（渠道自己取默认），所以不能套共享的那份入参声明。 */
interface ImageGenRequest {
  prompt: string;
  n: number;
  size: string;
  channel?: unknown;
}
interface ImageDownload {
  ok: boolean;
  status?: number;
  blob(): Promise<Blob>;
}
interface ImageGenPort {
  getKey(): string;
  genImage(request: ImageGenRequest): Promise<string[] | null>;
  dlFetch(url: string): Promise<ImageDownload>;
}
interface FusePara {
  text: string;
  img: string;
}

var toastT: ReturnType<typeof setTimeout> | null = null;
// 统一反馈组件代理 —— feedbackSvc 在则转发,缺失回退 #toast 原实现
function toast(msg: string): void {
  if (window.feedbackSvc && window.feedbackSvc.toast) { window.feedbackSvc.toast(msg, { ms: 2800 }); return; }
  var t = $<HTMLElement>("#toast"); t.textContent = msg; t.hidden = false;
  clearTimeout(toastT); toastT = setTimeout(function () { t.hidden = true; }, 2800);
}

// ====== 模型下拉（与聊天页一致，可任选） ======
// /config.js 会下发 window.APP_MODELS_FREE / window.APP_MODELS_FAST；若未加载则用内置同步名单。
var FALLBACK_FREE: ModelEntry[] = [{ id: "deepseek-ai/deepseek-v4-pro", label: "deepseek-v4-pro" }, { id: "z-ai/glm-5.1", label: "glm-5.1" }, { id: "openai/gpt-oss-120b", label: "gpt-oss-120b" }];
var FALLBACK_FAST: ModelEntry[] = [{ id: "deepseek-v4-flash", label: "DeepSeek V4-Flash" }, { id: "deepseek-v4-pro", label: "DeepSeek V4-Pro" }];
var LS_MODEL = "cfw_studio_model_v1";

/** /config.js 的一条模型：只认对象 + 字符串 id，占位模型（`__*`）不是可选项。 */
function modelRow(raw: unknown): ModelEntry | null {
  if (!raw || typeof raw !== "object") return null;
  var id = propOf(raw, "id");
  if (typeof id !== "string" || id === "" || id.indexOf("__") === 0) return null;
  var label = propOf(raw, "label");
  return { id: id, label: label ? String(label) : id };
}
function modelList(which: "free" | "fast"): ModelEntry[] {
  var g: unknown = (which === "free") ? window.APP_MODELS_FREE : window.APP_MODELS_FAST;
  // /config.js 总会注入一条"请在设置里拉取"的**占位模型**,不过滤的话它会成为下拉里
  // 可选的假模型(选中发出去必然失败)。过滤后为空才回落到本页内置名单。
  var out: ModelEntry[] = [];
  if (Array.isArray(g)) {
    for (var i = 0; i < g.length; i++) {
      var row = modelRow(g[i]);
      if (row) out.push(row);
    }
  }
  if (out.length) return out;
  return which === "free" ? FALLBACK_FREE : FALLBACK_FAST;
}
function addGroup(sel: HTMLSelectElement, label: string, which: "free" | "fast"): void {
  var og = document.createElement("optgroup"); og.label = label;
  modelList(which).forEach(function (m) {
    var o = document.createElement("option");
    o.value = which + "::" + m.id;
    o.textContent = m.label || m.id;
    o.setAttribute("data-mode", which);
    o.setAttribute("data-model", m.id);
    og.appendChild(o);
  });
  sel.appendChild(og);
}
function buildModels(): void {
  var sel = $<HTMLSelectElement>("#model"); if (!sel) return;
  sel.innerHTML = "";
  addGroup(sel, "免费模式 · NVIDIA NIM", "free");
  addGroup(sel, "高速模式 · DeepSeek 官方", "fast");
  var saved = localStorage.getItem(LS_MODEL);
  if (saved) { for (var i = 0; i < sel.options.length; i++) { if (sel.options[i].value === saved) { sel.selectedIndex = i; break; } } }
  sel.addEventListener("change", function () { localStorage.setItem(LS_MODEL, sel.value); });
}
function selModel(): ModelChoice {
  var sel = $<HTMLSelectElement>("#model");
  var o = sel ? sel.options[sel.selectedIndex] : null;
  var mode = o ? o.getAttribute("data-mode") : null;
  if (o && mode) return { mode: mode, model: o.getAttribute("data-model") || undefined };
  return { mode: "free", model: undefined };
}

// ---- /api/chat 流式调用 ----
async function callChat(opts: ChatCallOpts): Promise<string> {
  // 统一走 services/data/chat-stream.ts 的产物 —— body/SSE/错误文案与 write/coding/flow 同源
  return chatStreamOf(window.chatStreamSvc).call({
    profile: "rp",
    mode: opts.mode,
    model: opts.model,
    system: opts.system,
    user: opts.user,
    signal: opts.signal,
    onDelta: opts.onDelta
  });
}
// ====== 提示词（默认值 + 可编辑持久化） ======
var DEF_STORY = "你是一位擅长人物塑造的中文小说作者。根据用户给的种子设定，写一段完整、有画面感的故事或设定稿，重点把出场人物的性格、说话方式、彼此关系和所处世界观写清楚，方便后续抽取成可聊天的角色卡。800-1500 字，可包含对话。直接输出正文，不要标题、不要解释。";
var DEF_EXTRACT = [
"你是一个「角色卡 + 世界书」抽取器。读用户给的故事，抽取其中适合做成可聊天角色的人物，以及适合长期记忆的世界观设定。",
"只输出一个 JSON 对象，禁止任何解释、前后缀或代码围栏。结构：",
'{"characters":[{"name":"","gender":"女/男/其他","age":"","identity":"一句话身份背景","personality":"性格关键词，逗号分隔","speakingStyle":"说话风格","rules":["铁则1","铁则2","铁则3"],"openingLine":"符合人设的开场白","exampleQA":[{"user":"","character":""},{"user":"","character":""}]}],"lorebook":[{"name":"设定名","keywords":["触发词"],"content":"设定内容","alwaysOn":false}]}',
"要求：",
"- 主要角色最多 4 个，信息尽量贴合故事，缺失之处合理补全；",
"- 世界书 3-8 条（地点/阵营/专有名词/世界规则等），核心世界观设 alwaysOn:true，其余给准确的 keywords；",
"- 每个角色 rules 给 2-3 条，exampleQA 给 1-2 组真实可用的对话；",
"- 全部用中文（专有名词可保留原文）。只返回 JSON。"
].join("\n");
var LS_STORY = "cfw_studio_sys_story_v1", LS_EXTRACT = "cfw_studio_sys_extract_v1";
function loadPrompts(): void {
  if ($("#sysStory")) $<HTMLTextAreaElement>("#sysStory").value = localStorage.getItem(LS_STORY) || DEF_STORY;
  if ($("#sysExtract")) $<HTMLTextAreaElement>("#sysExtract").value = localStorage.getItem(LS_EXTRACT) || DEF_EXTRACT;
}
function wirePrompts(): void {
  var map: [string, string][] = [["#sysStory", LS_STORY], ["#sysExtract", LS_EXTRACT]];
  map.forEach(function (p) { var e = $<HTMLTextAreaElement>(p[0]); if (e) e.addEventListener("input", function () { localStorage.setItem(p[1], e.value); }); });
  var rb = $<HTMLButtonElement>("#promptReset");
  if (rb) rb.addEventListener("click", function () { localStorage.removeItem(LS_STORY); localStorage.removeItem(LS_EXTRACT); loadPrompts(); if ($("#promptHint")) $<HTMLElement>("#promptHint").textContent = "已恢复默认提示词"; });
}
function storySys(): string { var e = $<HTMLTextAreaElement>("#sysStory"); return (e && e.value.trim()) || DEF_STORY; }
function extractSys(): string { var e = $<HTMLTextAreaElement>("#sysExtract"); return (e && e.value.trim()) || DEF_EXTRACT; }

// ====== Step 1: 写故事 ======
var genAbort: AbortController | null = null;
async function doGen(): Promise<void> {
  var seed = $<HTMLTextAreaElement>("#seed").value.trim();
  var sys = storySys();
  var user = seed ? ("种子设定：\n" + seed) : "自由发挥，写一个有记忆点的人物群像故事。";
  var m = selModel();
  var storyEl = $<HTMLTextAreaElement>("#story"); storyEl.value = "";
  $<HTMLButtonElement>("#gen").disabled = true; $("#stop").hidden = false;
  genAbort = new AbortController();
  try {
    await callChat({ mode: m.mode, model: m.model, system: sys, user: user, signal: genAbort.signal, onDelta: function (full) { storyEl.value = full; storyEl.scrollTop = storyEl.scrollHeight; } });
  } catch (e) {
    if (propOf(e, "name") !== "AbortError") toast("生成失败：" + messageOf(e));
  } finally {
    $<HTMLButtonElement>("#gen").disabled = false; $("#stop").hidden = true; genAbort = null;
    if (storyEl.value.trim()) enterFuse(true);
  }
}

// ====== Step 2: 解析 ======
function parseJSON(txt: unknown): unknown {
  if (!txt) return null;
  var s = String(txt).split(String.fromCharCode(96)).join("").trim();
  var a = s.indexOf("{"), b = s.lastIndexOf("}");
  if (a < 0 || b < 0 || b < a) return null;
  try { return JSON.parse(s.slice(a, b + 1)); } catch (e) { return null; }
}

var lastData: StudioData = { characters: [], lorebook: [] };
async function doExtract(): Promise<void> {
  var story = $<HTMLTextAreaElement>("#story").value.trim();
  if (!story) { toast("先写点故事再解析"); return; }
  var m = selModel();
  $<HTMLButtonElement>("#extract").disabled = true; $<HTMLElement>("#exhint").textContent = "解析中……";
  $<HTMLElement>("#result").innerHTML = ""; $<HTMLElement>("#savePanel").hidden = true;
  try {
    var raw = await callChat({ mode: m.mode, model: m.model, system: extractSys(), user: "故事原文：\n\n" + story });
    var data = parseJSON(raw);
    if (!data || typeof data !== "object" || (!Array.isArray(propOf(data, "characters")) && !Array.isArray(propOf(data, "lorebook")))) throw new Error("没解析出结构化结果，可重试或换高速模式");
    var chars = propOf(data, "characters"), lore = propOf(data, "lorebook");
    lastData = { characters: Array.isArray(chars) ? chars : [], lorebook: Array.isArray(lore) ? lore : [] };
    renderResult();
    $<HTMLElement>("#exhint").textContent = "解析完成，勾选要保存的项";
  } catch (e) { $<HTMLElement>("#exhint").textContent = ""; toast("解析失败：" + messageOf(e)); }
  finally { $<HTMLButtonElement>("#extract").disabled = false; }
}

function field(label: string, val: unknown, key: string, idx: number, multiline?: boolean): string {
  if (multiline) return '<div class="fld"><label>' + esc(label) + '</label><textarea data-k="' + key + '" data-i="' + idx + '" rows="2">' + esc(val) + '</textarea></div>';
  return '<div class="fld"><label>' + esc(label) + '</label><input data-k="' + key + '" data-i="' + idx + '" value="' + esc(val) + '" /></div>';
}

function renderResult(): void {
  var R = $<HTMLElement>("#result"); R.innerHTML = "";
  if (lastData.characters.length) {
    R.appendChild(el("div", "grp-title", SVG_USER + "<span>角色（" + lastData.characters.length + "）</span>"));
    lastData.characters.forEach(function (c, idx) {
      var rules = Array.isArray(c.rules) ? c.rules.join("｜") : (c.rules || "");
      var qa: DataRow[] = Array.isArray(c.exampleQA) ? c.exampleQA : [];
      var q0: DataRow = qa[0] || {}, q1: DataRow = qa[1] || {};
      var box = el("div", "item char");
      box.innerHTML =
        '<div class="item-head"><input type="checkbox" class="inc-c" data-i="' + idx + '" checked /><span class="nm">' + esc(c.name || "未命名角色") + '</span></div>' +
        '<div class="fld two"><div>' + field("角色名", c.name || "", "name", idx) + '</div><div>' + field("性别", c.gender || "", "gender", idx) + '</div></div>' +
        field("年龄", c.age || "", "age", idx) +
        field("身份/背景", c.identity || "", "identity", idx) +
        field("性格关键词", c.personality || "", "personality", idx) +
        field("说话方式", c.speakingStyle || "", "speakingStyle", idx) +
        field("行为铁则（｜ 分隔）", rules, "rules", idx) +
        field("开场白", c.openingLine || "", "openingLine", idx, true) +
        '<div class="fld two"><div>' + field("示例·用户说", q0.user || "", "q0u", idx) + '</div><div>' + field("示例·角色回", q0.character || "", "q0c", idx) + '</div></div>' +
        '<div class="fld two"><div>' + field("示例2·用户说", q1.user || "", "q1u", idx) + '</div><div>' + field("示例2·角色回", q1.character || "", "q1c", idx) + '</div></div>' +
        '<div class="portrait-row"><button type="button" class="gen-portrait" data-i="' + idx + '">' + SVG_IMG + '<span>一键配图</span></button><span class="portrait-hint" data-i="' + idx + '"></span></div>' +
        '<div class="portrait-preview" data-i="' + idx + '"' + (c._portrait ? "" : " hidden") + '>' + (c._portrait ? ('<img alt="角色立绘" src="' + esc(c._portrait) + '" /><div class="portrait-actions"><button type="button" class="portrait-dl">下载</button><button type="button" class="portrait-regen" data-i="' + idx + '">重新生成</button></div>') : "") + '</div>';
      R.appendChild(box);
    });
  }
  if (lastData.lorebook.length) {
    R.appendChild(el("div", "grp-title", SVG_GLOBE + "<span>世界书（" + lastData.lorebook.length + "）</span>"));
    lastData.lorebook.forEach(function (w, idx) {
      var kw = Array.isArray(w.keywords) ? w.keywords.join("，") : (w.keywords || "");
      var box = el("div", "item lore");
      box.innerHTML =
        '<div class="item-head"><input type="checkbox" class="inc-w" data-i="' + idx + '" checked /><span class="nm">' + esc(w.name || "设定") + '</span><label class="chk"><input type="checkbox" class="lore-always" data-i="' + idx + '" ' + (w.alwaysOn ? "checked" : "") + ' /> 常驻</label></div>' +
        field("设定名", w.name || "", "lname", idx) +
        field("触发词（，分隔；常驻可空）", kw, "lkw", idx) +
        field("设定内容", w.content || "", "lcontent", idx, true);
      R.appendChild(box);
    });
  }
  R.querySelectorAll<HTMLInputElement>(".inc-c,.inc-w").forEach(function (cb) {
    var box = cb.closest(".item");
    cb.addEventListener("change", function () { box.classList.toggle("off", !cb.checked); });
  });
  $<HTMLElement>("#savePanel").hidden = !(lastData.characters.length || lastData.lorebook.length);
}

function readField(idx: number, key: string): string {
  var e = $<HTMLInputElement | HTMLTextAreaElement>('#result [data-k="' + key + '"][data-i="' + idx + '"]');
  return e ? e.value.trim() : "";
}

// ====== Step 3: 落地 ======
// 角色卡写进统一存储的 chars(id,name,data) 行（与主站同一张表、同一份数据）。
// 本页是独立页面不加载 character.js，行契约必须与 character.ts 的 saveCard 白名单保持一致——
// 改一处就得改两处。写入走 /api/data/tx（收集-提交；单条也走它，吃的是 tx 的请求体上限），
// Bearer 由 /services/auth/token.js 的 fetch 包装器注入，本页不另建鉴权。
var DATA_TX = "/api/data/tx";

/** 写库回执：本页只读 ok 与 error 两个字段（端点就是我们自己的）。 */
function isTxBody(value: unknown): value is TxBody {
  return !!value && typeof value === "object";
}

async function postTx(statements: TxStatement[], retried?: boolean): Promise<TxBody | null> {
  var res = await fetch(DATA_TX, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ statements: statements })
  });
  var body: TxBody | null = null;
  try {
    var raw: unknown = await res.json();
    body = isTxBody(raw) ? raw : null;
  } catch (e) { swallow("bundles.studio.index", e); }
  if (res.status === 401) {
    // 统一存储与 /sync 同一套访问码：没令牌就现场问一次，输对了重试一次——不静默失败。
    if (!retried && window.authSvc && window.authSvc.promptForPassword) {
      var pw;
      try {
        pw = await window.authSvc.promptForPassword({
          title: "保存角色卡",
          hint: "输入主站访问码（Cloudflare Secret <code>CHAT_PASSWORD</code> 的值）。输对后会自动重试保存。"
        });
      } catch (e) {
        throw new Error("未输入访问码，角色卡没有保存");
      }
      window.authSvc.setToken(pw);
      return postTx(statements, true);
    }
    throw new Error("需要访问码才能写入统一存储，请先输入主站访问码后重试");
  }
  if (res.status === 503) throw new Error("统一存储未启用（服务端未绑定数据库），请联系管理员");
  if (!res.ok || !body || body.ok !== true) throw new Error((body && body.error) || ("写入失败（HTTP " + res.status + "）"));
  return body;
}

// All checked cards in one transaction: either every row lands or none does, and one request
// keeps a 4M-character card far below the body cap.
async function saveCards(cards: CharacterCard[]): Promise<number> {
  if (!cards.length) return 0;
  var statements = cards.map(function (card) {
    return {
      sql: "INSERT INTO chars (id, name, data) VALUES (?, ?, ?) ON CONFLICT(id) DO UPDATE SET name = excluded.name, data = excluded.data",
      params: [card.id, card.name || "", JSON.stringify(card)]
    };
  });
  await postTx(statements, false);
  return cards.length;
}

function iconFor(gender: unknown): string { var g = String(gender || ""); if (/男|male|boy/i.test(g)) return "\ud83e\uddd1"; if (/女|female|girl/i.test(g)) return "\ud83d\udc69"; return "\ud83d\ude42"; }

function buildCard(idx: number): CharacterCard | null {
  var name = readField(idx, "name"); if (!name) return null;
  var rules = readField(idx, "rules").split(/[｜|]/).map(function (s) { return s.trim(); }).filter(Boolean).slice(0, 3);
  while (rules.length < 3) rules.push("");
  var qa = [{ user: readField(idx, "q0u"), character: readField(idx, "q0c") }, { user: readField(idx, "q1u"), character: readField(idx, "q1c") }];
  var gender = readField(idx, "gender");   // 不再强写 female —— 字段缺失就该是空的（参见 AGENTS.md 角色卡格式）
  var portrait = (lastData.characters[idx] && lastData.characters[idx]._portrait) || "";
  return {
    id: "u_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 5),
    // 字段契约见 AGENTS.md「角色卡格式」：本页是独立页面（不加载 character.js），写卡字段必须与
    // character.js 的 saveCard 白名单保持一致 —— 改一处就得改两处。
    name: name, gender: gender, age: readField(idx, "age"), identity: readField(idx, "identity"),
    scenario: "", spec: null,
    icon: iconFor(gender), avatar: String(portrait), enableAffection: true,
    personality: readField(idx, "personality"), speakingStyle: readField(idx, "speakingStyle"),
    rules: rules, openingLine: readField(idx, "openingLine"),
    exampleQA: qa, affectionThresholds: []
  };
}

function buildLore(idx: number): LoreEntry | null {
  var content = readField(idx, "lcontent"); if (!content) return null;
  var always = !!$<HTMLInputElement>('#result .lore-always[data-i="' + idx + '"]:checked');
  var kws = readField(idx, "lkw").split(/[,，;；\n]/).map(function (s) { return s.trim(); }).filter(Boolean);
  return {
    id: "lb_" + Date.now().toString(36) + Math.random().toString(36).slice(2, 6),
    name: readField(idx, "lname"), keywords: kws, content: content,
    alwaysOn: always, priority: 0, scope: "global", boundCardId: "", enabled: true, source: "studio"
  };
}

function saveLore(entries: LoreEntry[]): void {
  if (!entries.length) return;
  var raw: unknown[] = [];
  try { var parsed: unknown = JSON.parse(localStorage.getItem("tavern_lorebook_v1") || "[]"); raw = Array.isArray(parsed) ? parsed : []; } catch (e) { raw = []; }
  raw = raw.concat(entries);
  localStorage.setItem("tavern_lorebook_v1", JSON.stringify(raw));
  try { window.dispatchEvent(new Event("lorebook:changed")); } catch (e) { swallow("bundles.studio.index", e); }
}

async function doSave(): Promise<void> {
  var R = $<HTMLElement>("#result"); if (!R) return;
  var cards: CharacterCard[] = [], lores: LoreEntry[] = [];
  R.querySelectorAll<HTMLInputElement>(".inc-c").forEach(function (cb) { if (cb.checked) { var card = buildCard(attrNum(cb, "data-i")); if (card) cards.push(card); } });
  R.querySelectorAll<HTMLInputElement>(".inc-w").forEach(function (cb) { if (cb.checked) { var w = buildLore(attrNum(cb, "data-i")); if (w) lores.push(w); } });
  if (!cards.length && !lores.length) { toast("没有勾选任何项"); return; }
  $<HTMLButtonElement>("#save").disabled = true; $<HTMLElement>("#savehint").textContent = "保存中……";
  try {
    var nC = await saveCards(cards);
    saveLore(lores);
    var nW = lores.length;
    $<HTMLElement>("#savehint").textContent = "已保存 " + nC + " 个角色、" + nW + " 条世界书 —— 回酒馆即可使用";
    toast("已保存 " + nC + " 个角色 / " + nW + " 条世界书");
  } catch (e) { $<HTMLElement>("#savehint").textContent = ""; toast("保存失败：" + messageOf(e)); }
  finally { $<HTMLButtonElement>("#save").disabled = false; }
}

// ====== 角色一键配图（z-image 立绘 -> 写入角色卡 avatar）======
function portraitPrompt(idx: number): string {
  var gender = readField(idx, "gender"), age = readField(idx, "age"), identity = readField(idx, "identity"), personality = readField(idx, "personality");
  var who = []; if (gender) who.push(gender); if (age) who.push(age + "岁");
  var parts = []; if (who.length) parts.push(who.join("")); if (identity) parts.push(identity); if (personality) parts.push("性格气质：" + personality);
  return parts.filter(Boolean).join("，");
}
async function expandPortraitPrompt(idx: number): Promise<string> {
  var base = portraitPrompt(idx);
  try {
    var sys = "你是文生图提示词师。根据角色信息写一段「半身立绘」提示词，聚焦外貌、发型、服饰、神态、光影、画风，单人、看向镜头、干净背景。只输出提示词本身，60-120 字，不分点、不解释。";
    var out = await callChat({ mode: "free", model: undefined, system: sys, user: "角色信息：" + base });
    out = (out || "").trim();
    if (out.length >= 10) return out + "，single character, half-body portrait, looking at viewer, clean background, masterpiece, best quality, ultra detailed";
  } catch (e) { swallow("bundles.studio.index", e); }
  return base + "，半身立绘，单人，看向镜头，干净背景，masterpiece, best quality";
}
function activeImageChannel() {
  try { return window.imageChannelsSvc ? window.imageChannelsSvc.getActive() : null; }
  catch (e) { return null; }
}
function isImageGen(value: unknown): value is ImageGenPort {
  if (!value || typeof value !== "object") return false;
  return typeof propOf(value, "genImage") === "function";
}
function blobToDataUrl(blob: Blob): Promise<string> {
  return new Promise(function (res, rej) {
    var fr = new FileReader();
    fr.onload = function () { var r = fr.result; res(typeof r === "string" ? r : String(r)); };
    fr.onerror = function () { rej(fr.error); };
    fr.readAsDataURL(blob);
  });
}
async function genViaChannel(prompt: string, size: string, maxPx: number): Promise<string> {
  var IC: unknown = window.imageCommonSvc;
  if (!isImageGen(IC)) throw new Error("图像模块未加载，请刷新页面");
  var ch = activeImageChannel();
  if (ch && ch.kind === "openai" && ch.transport === "site" && !IC.getKey()) throw new Error("缺少图像 API Key：先到主站 设置 → 模型 API → 图像渠道 填写当前渠道 Key");
  var urls = await IC.genImage({ prompt: prompt, n: 1, size: size, channel: ch || undefined });
  var u = urls && urls[0];
  if (!u) throw new Error("接口未返回图片");
  var full;
  if (/^data:/i.test(u)) full = u;
  else { var r = await IC.dlFetch(u); if (!r.ok) throw new Error("图片下载失败 " + r.status); full = await blobToDataUrl(await r.blob()); }
  return await shrinkDataUrl(full, maxPx || 1024, 0.85);
}
function shrinkDataUrl(dataUrl: string, maxPx: number, quality: number): Promise<string> {
  return new Promise(function (res) {
    var img = new Image();
    img.onload = function () {
      var w = img.naturalWidth || img.width, h = img.naturalHeight || img.height, scale = Math.min(1, maxPx / Math.max(w, h));
      var cw = Math.max(1, Math.round(w * scale)), ch = Math.max(1, Math.round(h * scale));
      var cv = document.createElement("canvas"); cv.width = cw; cv.height = ch;
      try { cv.getContext("2d").drawImage(img, 0, 0, cw, ch); res(cv.toDataURL("image/jpeg", quality || 0.85)); } catch (e) { res(dataUrl); }
    };
    img.onerror = function () { res(dataUrl); };
    img.src = dataUrl;
  });
}
async function genPortrait(prompt: string): Promise<string> {
  return genViaChannel(prompt, "768x1024", 768);
}
function dlDataUrl(dataUrl: string, filename: string): void { var a = document.createElement("a"); a.href = dataUrl; a.download = filename; document.body.appendChild(a); a.click(); a.remove(); }
async function runPortrait(idx: number, box: Element | null): Promise<void> {
  if (!box) return;
  var btn = box.querySelector<HTMLButtonElement>(".gen-portrait"), hint = box.querySelector<HTMLElement>(".portrait-hint"), prev = box.querySelector<HTMLElement>(".portrait-preview");
  if (btn) btn.disabled = true;
  try {
    if (hint) hint.textContent = "构思画面…";
    var p = await expandPortraitPrompt(idx);
    if (hint) hint.textContent = "出图中（约 10-30 秒）…";
    var dataUrl = await genPortrait(p);
    if (lastData.characters[idx]) lastData.characters[idx]._portrait = dataUrl;
    if (prev) { prev.hidden = false; prev.innerHTML = '<img alt="角色立绘" src="' + dataUrl + '" /><div class="portrait-actions"><button type="button" class="portrait-dl">下载</button><button type="button" class="portrait-regen" data-i="' + idx + '">重新生成</button></div>'; }
    if (hint) hint.textContent = "已生成 · 保存角色时会一并写入";
  } catch (e) { if (hint) hint.textContent = ""; toast("配图失败：" + messageOf(e)); }
  finally { if (btn) btn.disabled = false; }
}
function wirePortrait(): void {
  var R = $<HTMLElement>("#result"); if (!R) return;
  R.addEventListener("click", function (e) {
    var g = closestOf(e.target, ".gen-portrait");
    if (g) { runPortrait(attrNum(g, "data-i"), g.closest(".item")); return; }
    var re = closestOf(e.target, ".portrait-regen");
    if (re) { runPortrait(attrNum(re, "data-i"), re.closest(".item")); return; }
    var dl = closestOf(e.target, ".portrait-dl");
    if (dl) { var img = dl.closest(".item").querySelector(".portrait-preview img"); if (img) dlDataUrl(img.getAttribute("src"), "portrait_" + Date.now() + ".jpg"); return; }
  });
}
function injectPortraitStyle(): void {
  var css = ".portrait-row{display:flex;align-items:center;gap:10px;margin-top:8px;flex-wrap:wrap}.gen-portrait{display:inline-flex;align-items:center;gap:6px;padding:6px 12px;border-radius:8px;border:1px solid rgba(127,127,127,.35);background:rgba(127,127,127,.08);color:inherit;cursor:pointer;font-size:13px}.gen-portrait:hover{background:rgba(127,127,127,.16)}.gen-portrait:disabled{opacity:.5;cursor:default}.gen-portrait svg{width:15px;height:15px}.portrait-hint{font-size:12px;opacity:.72}.portrait-preview{margin-top:8px}.portrait-preview img{max-width:220px;border-radius:10px;display:block;border:1px solid rgba(127,127,127,.25)}.portrait-actions{display:flex;gap:8px;margin-top:6px}.portrait-actions button{font-size:12px;padding:4px 10px;border-radius:7px;border:1px solid rgba(127,127,127,.35);background:transparent;color:inherit;cursor:pointer}.portrait-actions button:hover{background:rgba(127,127,127,.12)}";
  var s = document.createElement("style"); s.textContent = css; document.head.appendChild(s);
}

// ====== 图文成稿（按段落排版 + 配图）======
var fuseState: FusePara[] = []; // [{text,img}]
var fuseBatch = false;
var fuseBatchStop = false;
var LS_FUSE_STYLE = "cfw_studio_fuse_style_v1";
function splitParas(txt: unknown): string[] { return String(txt || "").split(/\n\s*\n/).map(function (s) { return s.trim(); }).filter(Boolean); }
function renderFuse(): void {
  var V = $<HTMLElement>("#fuseView"); if (!V) return;
  V.innerHTML = "";
  if (!fuseState.length) { V.innerHTML = '<div class="fuse-empty">生成故事后会自动按段落排版；也可以点「排版配图」手动整理。</div>'; return; }
  fuseState.forEach(function (p, idx) {
    var block = el("div", "fuse-para");
    var imgHtml = p.img ? ('<div class="fuse-img"><img alt="配图" src="' + esc(p.img) + '" /><div class="fuse-img-actions"><button type="button" class="fuse-regen" data-i="' + idx + '">重配</button><button type="button" class="fuse-dl" data-i="' + idx + '">下载</button><button type="button" class="fuse-rm" data-i="' + idx + '">移除图</button></div></div>') : "";
    block.innerHTML =
      '<div class="fuse-txt">' + esc(p.text).split("\n").join("<br>") + '</div>' +
      '<div class="fuse-ctrl"><button type="button" class="fuse-gen" data-i="' + idx + '">' + SVG_IMG + '<span>' + (p.img ? "换张图" : "为这段配图") + '</span></button><span class="fuse-phint" data-i="' + idx + '"></span></div>' +
      imgHtml;
    V.appendChild(block);
  });
}
function enterFuse(silent?: boolean): void {
  var story = $<HTMLTextAreaElement>("#story").value.trim();
  if (!story) { if (!silent) toast("先写点故事再排版"); return; }
  var paras = splitParas(story);
  if (!paras.length) { if (!silent) toast("没识别到段落"); return; }
  var prev: Record<string, string> = {}; fuseState.forEach(function (p) { if (p.img) prev[p.text] = p.img; });
  fuseState = paras.map(function (t) { return { text: t, img: prev[t] || "" }; });
  renderFuse();
  if ($("#fuseCopy")) $<HTMLElement>("#fuseCopy").hidden = false;
  if ($("#fuseExport")) $<HTMLElement>("#fuseExport").hidden = false;
  if ($("#fuseHint")) $<HTMLElement>("#fuseHint").textContent = "共 " + paras.length + " 段 · 给想配图的段落点「为这段配图」，或点「全文配图」";
}
function currentFuseStyle(): string { var e = $<HTMLSelectElement>("#fuseStyle"); return e ? e.value : ""; }
function loadFuseStyle(): void {
  try {
    var e = $<HTMLSelectElement>("#fuseStyle"); if (!e) return;
    e.value = localStorage.getItem(LS_FUSE_STYLE) || "";
    e.addEventListener("change", function () { try { localStorage.setItem(LS_FUSE_STYLE, e.value); } catch (err) { swallow("bundles.studio.index", err); } });
  } catch (e) { swallow("bundles.studio.index", e); }
}
async function fuseScenePrompt(text: string): Promise<string> {
  var style = currentFuseStyle();
  try {
    var sys = "你是文生图提示词师。根据给定的小说段落，提炼最适合作为这段配图的画面，写一段文生图提示词，聚焦场景、人物动作神态、光影氛围、画风。" +
      (style ? ("统一画风：" + style + "。") : "") +
      "只输出提示词本身，60-120 字，不分点、不解释。";
    var out = await callChat({ mode: "free", model: undefined, system: sys, user: "段落：\n" + text.slice(0, 600) });
    out = (out || "").trim();
    var tail = style ? ("，" + style) : "";
    if (out.length >= 10) return out + tail + "，cinematic, detailed background, masterpiece, best quality, ultra detailed";
  } catch (e) { swallow("bundles.studio.index", e); }
  var fallback = currentFuseStyle();
  return text.slice(0, 120) + "，场景插画" + (fallback ? ("，" + fallback) : "") + "，cinematic, masterpiece, best quality";
}
async function genSceneImage(prompt: string): Promise<string> {
  return genViaChannel(prompt, "1024x768", 1024);
}
async function runFusePara(idx: number, opts?: { batch?: boolean }): Promise<boolean> {
  if (fuseBatch && !(opts && opts.batch)) return false;
  var p = fuseState[idx]; if (!p) return false;
  var hint = $<HTMLElement>('#fuseView .fuse-phint[data-i="' + idx + '"]');
  var btn = $<HTMLButtonElement>('#fuseView .fuse-gen[data-i="' + idx + '"]');
  if (btn) btn.disabled = true;
  try {
    if (hint) hint.textContent = "构思画面…";
    var prompt = await fuseScenePrompt(p.text);
    if (hint) hint.textContent = "出图中（约 10-30 秒）…";
    var img = await genSceneImage(prompt);
    fuseState[idx].img = img;
    renderFuse();
    return true;
  } catch (e) {
    if (hint) hint.textContent = "";
    if (!(opts && opts.batch)) toast("配图失败：" + messageOf(e));
    return false;
  }
  finally { if (btn) btn.disabled = false; }
}
async function runFuseAll(): Promise<void> {
  if (fuseBatch) return;
  if (!fuseState.length) enterFuse(true);
  if (!fuseState.length) return;
  var todo: number[] = [];
  fuseState.forEach(function (p, i) { if (!p.img) todo.push(i); });
  if (!todo.length) { toast("每段都已经有图了"); return; }
  if (!confirm("将为 " + todo.length + " 段生成配图，每段一次计费调用。继续？")) return;
  fuseBatch = true; fuseBatchStop = false;
  var allBtn = $<HTMLButtonElement>("#fuseAll"), stopBtn = $<HTMLButtonElement>("#fuseStop"), fuseBtn = $<HTMLButtonElement>("#fuse"), styleEl = $<HTMLSelectElement>("#fuseStyle");
  if (allBtn) allBtn.disabled = true; if (fuseBtn) fuseBtn.disabled = true; if (styleEl) styleEl.disabled = true;
  if (stopBtn) stopBtn.hidden = false;
  var done = 0, fail = 0;
  for (var k = 0; k < todo.length; k++) {
    if (fuseBatchStop) break;
    if ($("#fuseHint")) $<HTMLElement>("#fuseHint").textContent = "正在配图 " + (k + 1) + "/" + todo.length + "（当前这张完成后才能停）";
    var ok = await runFusePara(todo[k], { batch: true });
    if (ok) done++; else fail++;
  }
  if ($("#fuseHint")) $<HTMLElement>("#fuseHint").textContent = "配图结束 · 成功 " + done + (fail ? (" / 失败 " + fail) : "") + (fuseBatchStop ? "（已停止）" : "");
  fuseBatch = false; fuseBatchStop = false;
  if (allBtn) allBtn.disabled = false; if (fuseBtn) fuseBtn.disabled = false; if (styleEl) styleEl.disabled = false;
  if (stopBtn) stopBtn.hidden = true;
}
function fuseToHtml(): string {
  return '<article>' + fuseState.map(function (p) {
    var t = '<p>' + esc(p.text).split("\n").join("<br>") + '</p>';
    var im = p.img ? ('<p><img src="' + esc(p.img) + '" style="max-width:100%;border-radius:10px" /></p>') : "";
    return t + im;
  }).join("\n") + '</article>';
}
function wireFuse(): void {
  var fb = $<HTMLButtonElement>("#fuse"); if (fb) fb.addEventListener("click", function () { enterFuse(false); });
  var fa = $<HTMLButtonElement>("#fuseAll"); if (fa) fa.addEventListener("click", runFuseAll);
  var fs = $<HTMLButtonElement>("#fuseStop"); if (fs) fs.addEventListener("click", function () { fuseBatchStop = true; if ($("#fuseHint")) $<HTMLElement>("#fuseHint").textContent = "正在停止（当前这张完成后停）…"; });
  var V = $<HTMLElement>("#fuseView");
  if (V) V.addEventListener("click", function (e) {
    var g = closestOf(e.target, ".fuse-gen"); if (g) { runFusePara(attrNum(g, "data-i")); return; }
    var rg = closestOf(e.target, ".fuse-regen"); if (rg) { runFusePara(attrNum(rg, "data-i")); return; }
    var dl = closestOf(e.target, ".fuse-dl"); if (dl) { var i = attrNum(dl, "data-i"); if (fuseState[i] && fuseState[i].img) dlDataUrl(fuseState[i].img, "scene_" + i + "_" + Date.now() + ".jpg"); return; }
    var rm = closestOf(e.target, ".fuse-rm"); if (rm) { var k = attrNum(rm, "data-i"); if (fuseState[k]) { fuseState[k].img = ""; renderFuse(); } return; }
  });
  var cp = $<HTMLButtonElement>("#fuseCopy");
  if (cp) cp.addEventListener("click", function () {
    var hasImg = fuseState.some(function (p) { return p.img; });
    var text = fuseState.map(function (p) { return p.text + (p.img ? "\n[配图]" : ""); }).join("\n\n");
    try { navigator.clipboard.writeText(text); toast(hasImg ? "已复制文字（图片请用「导出 HTML」保留）" : "已复制文字"); } catch (e) { toast("复制失败，请手动选择"); }
  });
  var ex = $<HTMLButtonElement>("#fuseExport");
  if (ex) ex.addEventListener("click", function () {
    var html = '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>图文成稿</title><style>body{max-width:760px;margin:32px auto;padding:0 18px;font-family:system-ui,sans-serif;line-height:1.8;color:#1a1a1a}img{display:block;margin:14px 0}p{margin:0 0 14px}</style></head><body>' + fuseToHtml() + '</body></html>';
    var blob = new Blob([html], { type: "text/html;charset=utf-8" });
    var url = URL.createObjectURL(blob);
    var a = document.createElement("a"); a.href = url; a.download = "图文成稿_" + Date.now() + ".html"; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(function () { URL.revokeObjectURL(url); }, 2000);
    toast("已导出 HTML（含图）");
  });
}

// ---- wire ----
buildModels();
loadPrompts();
wirePrompts();
$<HTMLButtonElement>("#gen").addEventListener("click", doGen);
$<HTMLButtonElement>("#stop").addEventListener("click", function () { if (genAbort) genAbort.abort(); });
$<HTMLButtonElement>("#extract").addEventListener("click", doExtract);
$<HTMLButtonElement>("#save").addEventListener("click", doSave);
injectPortraitStyle();
wirePortrait();
loadFuseStyle();
wireFuse();
renderFuse();
