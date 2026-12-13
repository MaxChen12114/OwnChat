/* l0-wiring-part: manager overlay for the shared IIFE; parsed as part of public/services/memory/kb-library.ts */
/**
 * l0/wiring/kb/20-ui.ts — the knowledge-base manager (list / create / detail).
 *
 * A full-screen overlay in the main document rather than a tool page: folder picking needs a user
 * gesture in the top frame, and the manager has to share the same `__charMemory` instance the chat
 * path injects from. The DOM is built once and re-rendered into `#kblBody`; event handling is one
 * delegated listener keyed on `data-kbl-act`, so a re-render can never orphan a handler.
 *
 * All user text goes through `window.escapeSvc.esc` (the repo's single escaper); paths and names are
 * untrusted — they come from a folder the user picked, not from us.
 */

var KB_STATE = {
  libs: [],
  filter: "",
  scope: "",
  view: "grid",
  openId: "",
  docs: [],
  docFilter: "",
  testHits: [],
  syncing: "",
  stop: false,
  detailSeq: 0,
  pending: null, // { source, handle, files } from the last folder pick
  dirty: true,
  toastTimer: 0,
};

function kbEsc(value) {
  try { return window.hostApi.service("escapeSvc").esc(value); } catch (e) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, function (c) {
      return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c];
    });
  }
}

function kbEl(id) { return document.getElementById(id); }

function kbFmtNum(n) {
  var v = Number(n) || 0;
  if (v >= 100000000) return (v / 100000000).toFixed(2) + " 亿";
  if (v >= 10000) return (v / 10000).toFixed(1) + " 万";
  return String(v);
}

function kbFmtTime(ts) {
  var n = Number(ts) || 0;
  if (!n) return "从未";
  var d = new Date(n);
  var pad = function (x) { return x < 10 ? "0" + x : String(x); };
  return (d.getMonth() + 1) + "-" + pad(d.getDate()) + " " + pad(d.getHours()) + ":" + pad(d.getMinutes());
}

function kbErrText(e) {
  var msg = e && typeof e === "object" && "message" in e ? String(e.message) : String(e || "");
  return msg || "未知错误";
}

function kbScopeLabel(lib) {
  return lib && lib.scope === "cards" ? "角色专属" : "共享";
}

function kbSourceLabel(source) {
  if (!source) return "未选择文件夹";
  if (source.kind === "native") return "本地文件夹 · " + source.name;
  if (source.kind === "handle") return "浏览器授权 · " + source.name;
  return "一次性导入 · " + source.name;
}

function kbIcons() {
  return {
    book: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 5.5A2.5 2.5 0 0 1 6.5 3H20v16H6.5A2.5 2.5 0 0 0 4 21.5z"/><path d="M8 7h8M8 11h6"/></svg>',
    folder: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M3.5 7.5A2 2 0 0 1 5.5 5.5h4l2 2h7a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/></svg>',
    sync: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M20 11a8 8 0 0 0-14.3-4.9L4 8"/><path d="M4 4v4h4"/><path d="M4 13a8 8 0 0 0 14.3 4.9L20 16"/><path d="M20 20v-4h-4"/></svg>',
    trash: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 7h16M9 7V5h6v2M6 7l1 13h10l1-13"/></svg>',
    plus: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M12 5v14M5 12h14"/></svg>',
    search: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg>',
    warn: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3.5L2.5 20.5h19z"/><path d="M12 10v4.5M12 17.5h.01"/></svg>',
  };
}

/* ── Shell ──────────────────────────────────────────────────────────────────────────────── */

function kbBuildShell() {
  if (kbEl("kbLibMask")) return;
  var icon = kbIcons();
  var mask = document.createElement("div");
  mask.id = "kbLibMask";
  mask.innerHTML = [
    '<div id="kbLib" role="dialog" aria-modal="true" aria-label="知识库">',
    '  <div class="kbl-head">',
    '    <div class="kbl-head-left">',
    '      <div class="kbl-title"><span class="kbl-title-ico">' + icon.book + "</span>知识库 <span class=\"kbl-sub\">AI 智能体随时调用</span></div>",
    '      <div class="kbl-desc">把文件夹变成知识库：递归索引文本文件，按话题自动命中注入，Agent 也能用 kb_search 深挖。</div>',
    "    </div>",
    '    <div class="kbl-head-right">',
    '      <label class="kbl-search"><span>' + icon.search + '</span><input id="kbSearch" placeholder="搜索知识库"></label>',
    '      <button class="kbl-btn kbl-btn-primary" data-kbl-act="new">' + icon.plus + " 新建知识库</button>",
    '      <button class="kbl-icon" data-kbl-act="close" title="关闭（Esc）" aria-label="关闭">✕</button>',
    "    </div>",
    "  </div>",
    '  <div class="kbl-toolbar">',
    '    <div class="kbl-filters">',
    '      <select id="kbScopeFilter" class="kbl-select" aria-label="按可见范围筛选"><option value="">全部</option><option value="all">共享</option><option value="cards">角色专属</option></select>',
    '      <span class="kbl-count" id="kbCount"></span>',
    "    </div>",
    '    <div class="kbl-viewtoggle">',
    '      <button class="kbl-mini active" data-kbl-act="view" data-view="grid" title="卡片视图">▦</button>',
    '      <button class="kbl-mini" data-kbl-act="view" data-view="list" title="列表视图">☰</button>',
    "    </div>",
    "  </div>",
    '  <div class="kbl-body" id="kbBody"></div>',
    '  <div class="kbl-foot">',
    '    <span class="kbl-foot-hint">知识库保存在本机（IndexedDB），不进云同步；索引只读，文件夹里的原文件不会被改动。</span>',
    '    <button class="kbl-btn" data-kbl-act="close">关闭</button>',
    "  </div>",
    '  <div class="kbl-toast" id="kbToast" hidden></div>',
    '  <div class="kbl-create-mask" id="kbCreateMask" hidden>',
    '    <div class="kbl-create" role="dialog" aria-modal="true" aria-label="创建知识库">',
    '      <div class="kbl-create-head"><h3>创建知识库</h3><button class="kbl-icon" data-kbl-act="create-cancel" aria-label="取消">✕</button></div>',
    '      <div class="kbl-create-body">',
    '        <label class="kbl-field"><span class="kbl-label">名称 <em id="kbNameCount">0/50</em></span>',
    '          <input id="kbCreateName" maxlength="50" placeholder="例如：工程手册"></label>',
    '        <div class="kbl-field"><span class="kbl-label">关联文件夹（可选）</span>',
    '          <div class="kbl-pickrow"><button class="kbl-btn" data-kbl-act="create-pick">' + icon.folder + ' 选择文件夹</button>',
    '            <span class="kbl-pickstate" id="kbPickState">未选择。创建后也可以在详情里选择。</span></div></div>',
    '        <label class="kbl-field"><span class="kbl-label">说明（可选）</span>',
    '          <input id="kbCreateDesc" maxlength="200" placeholder="一句话说明这个知识库放什么"></label>',
    '        <div class="kbl-field"><span class="kbl-label">谁能用</span>',
    '          <label class="kbl-radio"><input type="radio" name="kbCreateScope" value="all" checked> 所有对话与角色（共享）</label>',
    '          <label class="kbl-radio"><input type="radio" name="kbCreateScope" value="cards"> 仅指定角色</label>',
    '          <div class="kbl-cards" id="kbCreateCards" hidden></div></div>',
    '        <p class="kbl-hint">索引范围：.md / .txt / .json / .csv / 代码等文本文件（装了 DOCX/XLSX 解析器时也认这两种）；跳过隐藏文件、node_modules 等依赖目录。单库最多 800 个文件、单文件 512 KB、本次同步最多 2 万字符。</p>',
    '        <p class="kbl-error" id="kbCreateError" hidden></p>',
    "      </div>",
    '      <div class="kbl-create-foot"><button class="kbl-btn" data-kbl-act="create-cancel">取消</button>',
    '        <button class="kbl-btn kbl-btn-primary" data-kbl-act="create-ok">创建知识库</button></div>',
    "    </div>",
    "  </div>",
    "</div>",
  ].join("");
  document.body.appendChild(mask);

  mask.addEventListener("click", function (e) {
    if (e.target === mask) { kbCloseManager(); return; }
    var hit = e.target.closest ? e.target.closest("[data-kbl-act]") : null;
    if (!hit) return;
    kbAction(hit.getAttribute("data-kbl-act"), hit);
  });
  mask.addEventListener("input", function (e) {
    var t = e.target;
    if (!t || !t.id) return;
    if (t.id === "kbSearch") { KB_STATE.filter = t.value; kbRenderList(); }
    if (t.id === "kbDocFilter") { KB_STATE.docFilter = t.value; kbRenderDocs(); }
    if (t.id === "kbCreateName") {
      var n = kbEl("kbNameCount");
      if (n) n.textContent = String(Array.from(t.value).length) + "/50";
    }
  });
  mask.addEventListener("change", function (e) {
    var t = e.target;
    if (!t) return;
    if (t.id === "kbScopeFilter") { KB_STATE.scope = t.value; kbRenderList(); }
    if (t.name === "kbCreateScope") {
      var wrap = kbEl("kbCreateCards");
      if (wrap) wrap.hidden = t.value !== "cards";
    }
    if (t.name === "kbEditScope") {
      var wrap2 = kbEl("kbEditCards");
      if (wrap2) wrap2.hidden = t.value !== "cards";
    }
  });
  document.addEventListener("keydown", function (e) {
    if (e.key !== "Escape") return;
    var create = kbEl("kbCreateMask");
    if (create && !create.hidden) { kbCloseCreate(); return; }
    var m = kbEl("kbLibMask");
    if (m && m.classList.contains("open")) kbCloseManager();
  });
}

async function kbOpenManager(id) {
  kbBuildShell();
  var mask = kbEl("kbLibMask");
  mask.classList.add("open");
  document.body.classList.add("kbl-open");
  if (id) {
    await kbOpenDetail(String(id));
    // The detail view owns the body; still refresh the header count so "0 / 0" never shows after a
    // create. Awaited so a caller can safely start a sync right after (the report element exists).
    await kbRefreshCount();
  } else {
    KB_STATE.openId = "";
    await kbRefresh();
  }
}

function kbCloseManager() {
  var mask = kbEl("kbLibMask");
  if (mask) mask.classList.remove("open");
  document.body.classList.remove("kbl-open");
}

function kbToast(msg, bad) {
  var el = kbEl("kbToast");
  if (!el) return;
  el.textContent = String(msg || "");
  el.classList.toggle("bad", !!bad);
  el.hidden = false;
  if (KB_STATE.toastTimer) clearTimeout(KB_STATE.toastTimer);
  KB_STATE.toastTimer = setTimeout(function () { if (el) el.hidden = true; }, bad ? 8000 : 4200);
}

function kbMarkDirty() {
  KB_STATE.dirty = true;
  var mask = kbEl("kbLibMask");
  if (!mask || !mask.classList.contains("open") || KB_STATE.openId) return;
  kbRefresh();
}

/* ── List ───────────────────────────────────────────────────────────────────────────────── */

async function kbRefresh() {
  var body = kbEl("kbBody");
  if (!body) return;
  try {
    KB_STATE.libs = await api.list();
    KB_STATE.dirty = false;
  } catch (e) {
    body.innerHTML = '<div class="kbl-empty"><div class="kbl-empty-ico">' + kbIcons().warn + "</div><p>读取知识库失败：" + kbEsc(kbErrText(e)) + "</p></div>";
    return;
  }
  if (KB_STATE.openId) return kbOpenDetail(KB_STATE.openId);
  kbRenderList();
}

/** Reload the list state without repainting the body (the detail view owns it right now). */
async function kbRefreshCount() {
  try {
    KB_STATE.libs = await api.list();
    KB_STATE.dirty = false;
  } catch (e) {
    return;
  }
  var count = kbEl("kbCount");
  if (count) count.textContent = kbFilteredLibs().length + " / " + KB_STATE.libs.length + " 个知识库";
}

function kbFilteredLibs() {
  var q = KB_STATE.filter.trim().toLowerCase();
  var scope = KB_STATE.scope;
  return KB_STATE.libs.filter(function (lib) {
    if (scope && lib.scope !== scope) return false;
    if (!q) return true;
    var hay = (lib.name + " " + (lib.desc || "") + " " + (lib.source ? lib.source.name : "")).toLowerCase();
    return hay.indexOf(q) >= 0;
  });
}

function kbRenderList() {
  var body = kbEl("kbBody");
  if (!body) return;
  var list = kbFilteredLibs();
  var count = kbEl("kbCount");
  if (count) count.textContent = list.length + " / " + KB_STATE.libs.length + " 个知识库";
  var tog = document.querySelectorAll("[data-kbl-act='view']");
  for (var i = 0; i < tog.length; i++) tog[i].classList.toggle("active", tog[i].getAttribute("data-view") === KB_STATE.view);

  if (!KB_STATE.libs.length) {
    body.innerHTML = '<div class="kbl-empty"><div class="kbl-empty-ico">' + kbIcons().book + "</div>"
      + "<h4>还没有知识库</h4><p>新建一个，把文件夹（比如你的笔记、项目文档、资料库）交给 AI 随时检索。</p>"
      + '<button class="kbl-btn kbl-btn-primary" data-kbl-act="new">' + kbIcons().plus + " 新建知识库</button></div>";
    return;
  }
  if (!list.length) {
    body.innerHTML = '<div class="kbl-empty kbl-empty-sm"><p>没有匹配的知识库。</p></div>';
    return;
  }
  if (KB_STATE.view === "list") body.innerHTML = kbListRows(list);
  else body.innerHTML = '<div class="kbl-grid">' + list.map(kbCard).join("") + "</div>";
}

function kbCard(lib) {
  var icon = kbIcons();
  var synced = lib.lastSyncAt ? "同步于 " + kbFmtTime(lib.lastSyncAt) : "未同步";
  return '<div class="kbl-card" data-kbl-act="open" data-id="' + kbEsc(lib.id) + '" title="打开 ' + kbEsc(lib.name) + '">'
    + '<div class="kbl-card-top"><span class="kbl-ico">' + icon.book + "</span>"
    + '<span class="kbl-name">' + kbEsc(lib.name) + "</span>"
    + '<span class="kbl-chip">' + kbScopeLabel(lib) + "</span></div>"
    + '<div class="kbl-folder">' + icon.folder + "<span>" + kbEsc(kbSourceLabel(lib.source)) + "</span></div>"
    + '<div class="kbl-stats">' + (lib.files || 0) + " 篇 · " + kbFmtNum(lib.stats ? lib.stats.chars : 0) + " 字 · " + kbEsc(synced) + "</div>"
    + '<div class="kbl-card-actions">'
    + '<button class="kbl-mini" data-kbl-act="sync" data-id="' + kbEsc(lib.id) + '" title="立即同步">' + icon.sync + "</button>"
    + '<button class="kbl-mini kbl-mini-danger" data-kbl-act="delete" data-id="' + kbEsc(lib.id) + '" title="删除知识库">' + icon.trash + "</button>"
    + "</div></div>";
}

function kbListRows(list) {
  var icon = kbIcons();
  return '<div class="kbl-rows">' + list.map(function (lib) {
    var synced = lib.lastSyncAt ? "同步于 " + kbFmtTime(lib.lastSyncAt) : "未同步";
    return '<div class="kbl-row" data-kbl-act="open" data-id="' + kbEsc(lib.id) + '">'
      + '<span class="kbl-ico kbl-ico-sm">' + icon.book + "</span>"
      + '<span class="kbl-row-name">' + kbEsc(lib.name) + '<small>' + kbEsc(kbSourceLabel(lib.source)) + "</small></span>"
      + '<span class="kbl-chip">' + kbScopeLabel(lib) + "</span>"
      + '<span class="kbl-row-stats">' + (lib.files || 0) + " 篇 · " + kbFmtNum(lib.stats ? lib.stats.chars : 0) + " 字</span>"
      + '<span class="kbl-row-time">' + kbEsc(synced) + "</span>"
      + '<span class="kbl-card-actions"><button class="kbl-mini" data-kbl-act="sync" data-id="' + kbEsc(lib.id) + '" title="立即同步">' + icon.sync + "</button>"
      + '<button class="kbl-mini kbl-mini-danger" data-kbl-act="delete" data-id="' + kbEsc(lib.id) + '" title="删除知识库">' + icon.trash + "</button></span>"
      + "</div>";
  }).join("") + "</div>";
}

/* ── Detail ─────────────────────────────────────────────────────────────────────────────── */

async function kbOpenDetail(id) {
  var body = kbEl("kbBody");
  if (!body) return;
  KB_STATE.openId = String(id || "");
  var seq = ++KB_STATE.detailSeq;
  var lib;
  var docs;
  try {
    lib = await api.get(KB_STATE.openId);
    docs = lib ? await api.docs(KB_STATE.openId) : [];
  } catch (e) {
    kbToast("读取知识库失败：" + kbErrText(e), true);
    return;
  }
  if (seq !== KB_STATE.detailSeq) return; // a newer open won
  if (!lib) { KB_STATE.openId = ""; kbRenderList(); return; }
  KB_STATE.docs = docs;
  KB_STATE.docFilter = "";
  KB_STATE.testHits = [];
  var icon = kbIcons();
  var synced = lib.lastSyncAt ? "上次同步 " + kbFmtTime(lib.lastSyncAt) : "还没有同步过";
  body.innerHTML = '<div class="kbl-detail">'
    + '<div class="kbl-detail-head">'
    + '<button class="kbl-back" data-kbl-act="back">← 全部知识库</button>'
    + '<div class="kbl-detail-title"><h3 id="kbDetailName">' + kbEsc(lib.name) + "</h3>"
    + '<button class="kbl-mini" data-kbl-act="rename" title="重命名">✎</button>'
    + '<span class="kbl-chip">' + kbScopeLabel(lib) + "</span></div>"
    + '<div class="kbl-detail-folder">' + icon.folder + "<span>" + kbEsc(kbSourceLabel(lib.source)) + "</span></div>"
    + '<div class="kbl-detail-actions">'
    + '<button class="kbl-btn kbl-btn-primary" data-kbl-act="sync">' + icon.sync + " 立即同步</button>"
    + '<button class="kbl-btn" data-kbl-act="pick">' + icon.folder + " 更换文件夹</button>"
    + '<button class="kbl-btn kbl-btn-danger" data-kbl-act="delete">' + icon.trash + " 删除知识库</button>"
    + "</div></div>"
    + '<div class="kbl-syncbar" id="kbSyncBar" hidden><div class="kbl-progress"><i id="kbSyncFill"></i></div>'
    + '<span id="kbSyncText" class="kbl-sync-text"></span><button class="kbl-mini" data-kbl-act="stop">停止</button></div>'
    + '<p class="kbl-report" id="kbReport" hidden></p>'
    + '<div class="kbl-statrow">'
    + '<span><b id="kbStatDocs">' + (lib.files || 0) + "</b> 篇文档</span>"
    + '<span><b id="kbStatChunks">' + kbFmtNum(lib.stats ? lib.stats.chunks : 0) + "</b> 段</span>"
    + '<span><b id="kbStatChars">' + kbFmtNum(lib.stats ? lib.stats.chars : 0) + "</b> 字</span>"
    + '<span class="kbl-muted" id="kbStatAt">' + kbEsc(synced) + "</span>"
    + "</div>"
    + '<div class="kbl-section"><div class="kbl-section-head"><h4>文档 <span class="kbl-muted" id="kbDocCount"></span></h4>'
    + '<input class="kbl-input" id="kbDocFilter" placeholder="按路径筛选"></div><div id="kbDocs"></div></div>'
    + '<div class="kbl-section"><div class="kbl-section-head"><h4>检索测试</h4></div>'
    + '<div class="kbl-testrow"><input class="kbl-input" id="kbTestQ" placeholder="输入关键词，看看 Agent 会命中什么">'
    + '<button class="kbl-btn" data-kbl-act="test">检索</button></div><div id="kbTestHits"></div></div>'
    + '<div class="kbl-section"><div class="kbl-section-head"><h4>可见范围</h4></div><div id="kbScopeEditor"></div></div>'
    + "</div>";
  kbRenderDocs();
  await kbRenderScopeEditor(lib);
  var testQ = kbEl("kbTestQ");
  if (testQ) {
    testQ.addEventListener("keydown", function (e) {
      if (e.key === "Enter") { e.preventDefault(); kbAction("test", testQ); }
    });
  }
}

function kbRenderDocs() {
  var host = kbEl("kbDocs");
  if (!host) return;
  var rows = KB_STATE.docs;
  var count = kbEl("kbDocCount");
  if (count) count.textContent = "（" + rows.length + "）";
  if (!rows.length) {
    host.innerHTML = '<div class="kbl-empty-small">还没有索引任何文件。先关联文件夹，再点「立即同步」。</div>';
    return;
  }
  var q = (kbEl("kbDocFilter") ? kbEl("kbDocFilter").value : KB_STATE.docFilter).trim().toLowerCase();
  var list = rows.filter(function (r) { return !q || r.relPath.toLowerCase().indexOf(q) >= 0; });
  if (!list.length) { host.innerHTML = '<div class="kbl-empty-small">没有匹配的路径。</div>'; return; }
  host.innerHTML = '<table class="kbl-table"><thead><tr><th>文件路径</th><th>段</th><th>字</th><th></th></tr></thead><tbody>'
    + list.map(function (r) {
      return "<tr><td class=\"kbl-path\" title=\"" + kbEsc(r.relPath) + "\">" + kbEsc(r.relPath) + "</td>"
        + "<td>" + (Number(r.chunks) || 0) + "</td><td>" + kbFmtNum(r.chars) + "</td>"
        + '<td class="kbl-right"><button class="kbl-mini kbl-mini-danger" data-kbl-act="rm-doc" data-rel="'
        + kbEsc(r.relPath) + '" title="从索引里移除">✕</button></td></tr>';
    }).join("") + "</tbody></table>";
}

function kbCardsForPicker(selected) {
  var cards = [];
  try {
    var svc = window.hostApi.service("characterSvc");
    if (svc && typeof svc.listAllCards === "function") cards = svc.listAllCards() || [];
  } catch (e) { cards = []; }
  if (!cards.length) return '<div class="kbl-empty-small">还没有角色卡。共享知识库不需要选角色。</div>';
  return cards.map(function (c) {
    var id = String(c && c.id ? c.id : "");
    if (!id) return "";
    var on = selected && selected.indexOf(id) >= 0;
    return '<label class="kbl-check"><input type="checkbox" value="' + kbEsc(id) + '"' + (on ? " checked" : "") + ">"
      + "<span>" + kbEsc(c.name || "未命名角色") + "</span></label>";
  }).join("");
}

function kbCheckedValues(hostId) {
  var host = kbEl(hostId);
  if (!host) return [];
  var out = [];
  var boxes = host.querySelectorAll('input[type="checkbox"]');
  for (var i = 0; i < boxes.length; i++) if (boxes[i].checked) out.push(String(boxes[i].value));
  return out;
}

async function kbRenderScopeEditor(lib) {
  var host = kbEl("kbScopeEditor");
  if (!host) return;
  var all = lib.scope !== "cards";
  host.innerHTML = '<div class="kbl-scope">'
    + '<label class="kbl-radio"><input type="radio" name="kbEditScope" value="all"' + (all ? " checked" : "") + "> 所有对话与角色（共享）</label>"
    + '<label class="kbl-radio"><input type="radio" name="kbEditScope" value="cards"' + (all ? "" : " checked") + "> 仅指定角色</label>"
    + '<div class="kbl-cards" id="kbEditCards"' + (all ? " hidden" : "") + ">" + kbCardsForPicker(lib.cardIds) + "</div>"
    + '<div class="kbl-scope-foot"><button class="kbl-btn" data-kbl-act="save-scope">保存可见范围</button></div></div>';
}

/* ── Create ─────────────────────────────────────────────────────────────────────────────── */

function kbOpenCreate() {
  kbBuildShell();
  var mask = kbEl("kbCreateMask");
  if (!mask) return;
  KB_STATE.pending = null;
  var name = kbEl("kbCreateName");
  var desc = kbEl("kbCreateDesc");
  if (name) name.value = "";
  if (desc) desc.value = "";
  var cnt = kbEl("kbNameCount");
  if (cnt) cnt.textContent = "0/50";
  var state = kbEl("kbPickState");
  if (state) state.textContent = "未选择。创建后也可以在详情里选择。";
  var all = document.querySelector('input[name="kbCreateScope"][value="all"]');
  if (all) all.checked = true;
  var cards = kbEl("kbCreateCards");
  if (cards) { cards.hidden = true; cards.innerHTML = kbCardsForPicker([]); }
  var err = kbEl("kbCreateError");
  if (err) { err.hidden = true; err.textContent = ""; }
  mask.hidden = false;
  if (name) setTimeout(function () { try { name.focus(); } catch (e) { /* detached */ } }, 30);
}

function kbCloseCreate() {
  var mask = kbEl("kbCreateMask");
  if (mask) mask.hidden = true;
  KB_STATE.pending = null;
}

function kbCreateError(msg) {
  var el = kbEl("kbCreateError");
  if (el) { el.hidden = false; el.textContent = String(msg || ""); }
}

async function kbCreatePick() {
  var state = kbEl("kbPickState");
  try {
    var picked = await pickFolder();
    if (!picked) return;
    KB_STATE.pending = picked;
    if (state) {
      var extra = picked.files ? "（" + picked.files.length + " 个文件，一次性导入）" : "（创建后会立即索引）";
      state.textContent = kbSourceLabel(picked.source) + extra;
    }
  } catch (e) {
    kbCreateError("选择文件夹失败：" + kbErrText(e));
  }
}

async function kbCreateSubmit() {
  var nameEl = kbEl("kbCreateName");
  var check = kbNormalizeName(nameEl ? nameEl.value : "");
  if (!check.ok) { kbCreateError(check.error); return; }
  var scopeEl = document.querySelector('input[name="kbCreateScope"]:checked');
  var scope = scopeEl && scopeEl.value === "cards" ? "cards" : "all";
  var cardIds = scope === "cards" ? kbCheckedValues("kbCreateCards") : [];
  if (scope === "cards" && !cardIds.length) { kbCreateError("选「仅指定角色」时至少要选一个角色。"); return; }
  var descEl = kbEl("kbCreateDesc");
  var pending = KB_STATE.pending;
  var lib;
  try {
    lib = await api.create({
      name: check.name,
      desc: descEl ? descEl.value : "",
      scope: scope,
      cardIds: cardIds,
      source: pending ? pending.source : null,
    });
  } catch (e) {
    kbCreateError("创建失败：" + kbErrText(e));
    return;
  }
  if (pending) {
    try {
      await kbApplySource(lib.id, pending);
    } catch (e) {
      kbToast("文件夹绑定失败（知识库已创建，可在详情里重选）：" + kbErrText(e), true);
    }
  }
  kbCloseCreate();
  // Await the detail render: kbRunSync looks up #kbReport and would otherwise run against the
  // previous view (the report line then never appears).
  await kbOpenManager(lib.id);
  if (pending) kbRunSync(lib.id);
  else kbToast("知识库已创建。点「更换文件夹」选一个文件夹开始索引。");
}

/* ── Actions ────────────────────────────────────────────────────────────────────────────── */

async function kbApplySource(libId, picked) {
  await api.setSource(libId, picked.source);
  if (picked.handle) await saveHandle(libId, picked.handle);
  else await forgetHandle(libId);
  if (picked.files) rememberSnapshot(libId, picked.files);
  else _snapshotFiles.delete(String(libId));
}

function kbSyncSummary(report) {
  var bits = [];
  if (report.aborted) bits.push("已停止");
  bits.push("新增 " + report.added);
  bits.push("更新 " + report.updated);
  bits.push("移除 " + report.removed);
  bits.push("未变 " + report.unchanged);
  var tail = "共 " + report.docs + " 篇 / " + kbFmtNum(report.chars) + " 字";
  var extra = [];
  if (report.skipped && report.skipped.length) extra.push("跳过 " + report.skipped.length);
  if (report.failed && report.failed.length) extra.push("失败 " + report.failed.length);
  var ms = Number(report.elapsedMs) || 0;
  var took = ms < 1000 ? ms + " 毫秒" : (ms / 1000).toFixed(1) + " 秒";
  return bits.join(" · ") + "（" + tail + (extra.length ? "，" + extra.join("、") : "") + "，" + took + "）";
}

function kbSyncStatus(progress) {
  var bar = kbEl("kbSyncBar");
  var fill = kbEl("kbSyncFill");
  var text = kbEl("kbSyncText");
  if (!bar || !fill || !text) return;
  var total = Number(progress.total) || 0;
  var done = Number(progress.done) || 0;
  var pct = progress.phase === "scan" ? 0 : total ? Math.min(100, Math.round((done / total) * 100)) : 100;
  fill.style.width = pct + "%";
  if (progress.phase === "scan") text.textContent = "正在扫描文件夹…";
  else if (progress.phase === "cleanup") text.textContent = "正在清理已删除的文件… " + done + " / " + total;
  else if (progress.phase === "done") text.textContent = "同步完成";
  else text.textContent = "正在索引 " + done + " / " + total + (progress.relPath ? " · " + progress.relPath : "");
}

async function kbRunSync(libId) {
  if (KB_STATE.syncing) { kbToast("已有同步在进行中"); return; }
  var lib = await api.get(libId);
  if (!lib) { kbToast("知识库不存在", true); return; }
  if (!lib.source) { kbToast("还没有关联文件夹：先点「更换文件夹」", true); return; }
  KB_STATE.syncing = libId;
  KB_STATE.stop = false;
  var bar = kbEl("kbSyncBar");
  var reportEl = kbEl("kbReport");
  if (bar) bar.hidden = false;
  if (reportEl) reportEl.hidden = true;
  kbSyncStatus({ phase: "scan", done: 0, total: 0 });
  try {
    var report = await api.sync(libId, {
      onProgress: kbSyncStatus,
      shouldStop: function () { return KB_STATE.stop; },
    });
    if (reportEl) {
      reportEl.hidden = false;
      reportEl.textContent = (report.error ? "同步失败：" + report.error + "。" : "") + kbSyncSummary(report);
      reportEl.classList.toggle("bad", !!report.error || (report.failed && report.failed.length > 0));
    }
    if (report.error) kbToast(report.error, true);
  } catch (e) {
    if (bar) bar.hidden = true;
    kbToast("同步失败：" + kbErrText(e), true);
  } finally {
    KB_STATE.syncing = "";
    if (bar) bar.hidden = true;
    if (KB_STATE.openId === String(libId)) {
      var fresh = await api.get(libId);
      if (fresh) {
        var sd = kbEl("kbStatDocs"), sc = kbEl("kbStatChunks"), sch = kbEl("kbStatChars"), sa = kbEl("kbStatAt");
        if (sd) sd.textContent = String(fresh.files || 0);
        if (sc) sc.textContent = kbFmtNum(fresh.stats ? fresh.stats.chunks : 0);
        if (sch) sch.textContent = kbFmtNum(fresh.stats ? fresh.stats.chars : 0);
        if (sa) sa.textContent = fresh.lastSyncAt ? "上次同步 " + kbFmtTime(fresh.lastSyncAt) : "还没有同步过";
        KB_STATE.docs = await api.docs(libId);
        kbRenderDocs();
      }
    }
    KB_STATE.dirty = true;
  }
}

async function kbDeleteLib(libId) {
  var lib = await api.get(libId);
  if (!lib) return;
  var msg = "删除知识库「" + lib.name + "」？\n会同时删除它索引的 " + (lib.files || 0) + " 篇文档（原文件夹里的文件不受影响）。";
  if (typeof confirm === "function" && !confirm(msg)) return;
  try {
    var res = await api.remove(libId);
    KB_STATE.openId = "";
    await kbRefresh();
    kbToast(res.removedDocs ? "已删除知识库，移除 " + res.removedDocs + " 篇文档" : "已删除知识库");
  } catch (e) {
    kbToast("删除失败：" + kbErrText(e), true);
  }
}

async function kbRename(libId) {
  var lib = await api.get(libId);
  if (!lib) return;
  var next = typeof prompt === "function" ? prompt("知识库名称（最多 50 字）", lib.name) : lib.name;
  if (next === null || next === undefined) return;
  var check = kbNormalizeName(next);
  if (!check.ok) { kbToast(check.error, true); return; }
  try {
    await api.rename(libId, check.name);
    await kbOpenDetail(libId);
  } catch (e) {
    kbToast("重命名失败：" + kbErrText(e), true);
  }
}

async function kbRemoveDoc(libId, rel) {
  if (typeof confirm === "function" && !confirm("把「" + rel + "」从索引里移除？（原文件不动，下次同步会重新加回来）")) return;
  try {
    await api.removeDoc(libId, rel);
    KB_STATE.docs = await api.docs(libId);
    kbRenderDocs();
    kbToast("已从索引移除：" + rel);
  } catch (e) {
    kbToast("移除失败：" + kbErrText(e), true);
  }
}

async function kbRunTest(libId) {
  var input = kbEl("kbTestQ");
  var host = kbEl("kbTestHits");
  if (!input || !host) return;
  var q = String(input.value || "").trim();
  if (!q) return;
  host.innerHTML = '<div class="kbl-empty-small">检索中…</div>';
  try {
    var hits = await api.search(libId, q, 8);
    KB_STATE.testHits = hits;
    if (!hits.length) {
      host.innerHTML = '<div class="kbl-empty-small">没有命中。试试更短的关键词（中文用两三个字更容易中）。</div>';
      return;
    }
    host.innerHTML = hits.map(function (h, i) {
      return '<div class="kbl-hit"><div class="kbl-hit-top"><b>' + kbEsc(h.title) + "</b>"
        + '<span class="kbl-muted">第 ' + (Number(h.chunkOrd) + 1) + " 段 · 分 " + Number(h.score || 0).toFixed(3) + "</span>"
        + '<button class="kbl-mini" data-kbl-act="read-doc" data-docid="' + kbEsc(h.docId) + '" data-idx="' + i + '">读全文</button></div>'
        + '<div class="kbl-hit-text">' + kbEsc(String(h.text || "").slice(0, 320)) + "</div></div>";
    }).join("");
  } catch (e) {
    host.innerHTML = '<div class="kbl-empty-small">检索失败：' + kbEsc(kbErrText(e)) + "</div>";
  }
}

async function kbReadDoc(docId, idx) {
  var host = kbEl("kbTestHits");
  if (!host) return;
  var card = host.querySelector('[data-idx="' + String(idx) + '"]');
  var container = card && card.closest ? card.closest(".kbl-hit") : null;
  if (!container) return;
  var existing = container.querySelector(".kbl-pre");
  if (existing) { existing.remove(); return; }
  try {
    var got = await kbEngine().getDocText(docId);
    if (!got) { kbToast("找不到该文档", true); return; }
    var pre = document.createElement("pre");
    pre.className = "kbl-pre";
    pre.textContent = String(got.text || "");
    container.appendChild(pre);
  } catch (e) {
    kbToast("读取失败：" + kbErrText(e), true);
  }
}

async function kbSaveScope(libId) {
  var scopeEl = document.querySelector('input[name="kbEditScope"]:checked');
  var scope = scopeEl && scopeEl.value === "cards" ? "cards" : "all";
  var cards = scope === "cards" ? kbCheckedValues("kbEditCards") : [];
  if (scope === "cards" && !cards.length) { kbToast("选「仅指定角色」时至少要选一个角色", true); return; }
  try {
    await api.setScope(libId, scope, cards);
    await kbOpenDetail(libId);
    kbToast("可见范围已保存");
  } catch (e) {
    kbToast("保存失败：" + kbErrText(e), true);
  }
}

function kbAction(act, el) {
  var id = el && el.getAttribute ? String(el.getAttribute("data-id") || "") : "";
  var current = KB_STATE.openId;
  if (act === "close") { kbCloseManager(); return; }
  if (act === "new") { kbOpenCreate(); return; }
  if (act === "view") {
    var v = el.getAttribute("data-view");
    KB_STATE.view = v === "list" ? "list" : "grid";
    KB_STATE.openId = "";
    KB_STATE.detailSeq++;
    kbRenderList();
    return;
  }
  if (act === "open") { kbOpenDetail(id); return; }
  if (act === "back") { KB_STATE.openId = ""; KB_STATE.detailSeq++; kbRefresh(); return; }
  if (act === "sync") { kbRunSync(id || current); return; }
  if (act === "delete") { kbDeleteLib(id || current); return; }
  if (act === "rename") { kbRename(current); return; }
  if (act === "stop") { KB_STATE.stop = true; kbToast("停止请求已发出，正在收尾当前文件…"); return; }
  if (act === "rm-doc") { kbRemoveDoc(current, el.getAttribute("data-rel")); return; }
  if (act === "test") { kbRunTest(current); return; }
  if (act === "read-doc") { kbReadDoc(el.getAttribute("data-docid"), el.getAttribute("data-idx")); return; }
  if (act === "save-scope") { kbSaveScope(current); return; }
  if (act === "create-cancel") { kbCloseCreate(); return; }
  if (act === "create-pick") { kbCreatePick(); return; }
  if (act === "create-ok") { kbCreateSubmit(); return; }
  if (act === "pick") {
    (async function () {
      try {
        var picked = await pickFolder();
        if (!picked) return;
        await kbApplySource(current, picked);
        await kbOpenDetail(current);
        kbRunSync(current);
      } catch (e) {
        kbToast("选择文件夹失败：" + kbErrText(e), true);
      }
    })();
  }
}
