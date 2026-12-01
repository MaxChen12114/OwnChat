/**
 * The two panels' markup: the line icons, the character/scene card bodies, the mode bar and the
 * stylesheet. Pure string building except {@link ensureStyles}, which injects the stylesheet once.
 *
 * The panel markup is duplicated into two hosts on purpose: the desktop right sidebar and the mobile
 * tab render the same controls, and the binders are idempotent so a late re-injection is harmless.
 * @module services/image/quickgen/markup
 */
import type { QuickDom, QuickgenDeps } from "./deps";
import type { QuickKind } from "../quickgen";

/** One inline SVG; 4.62 replaced the emoji with line icons. */
export function svgIcon(paths: string): string {
  return '<svg class="qg-ic" viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">' + paths + "</svg>";
}

/** The six glyphs the panel uses, by role. */
export const QG_IC: Record<string, string> = {
  person: '<circle cx="12" cy="8" r="3.2"/><path d="M5.5 19a6.5 6.5 0 0 1 13 0"/>',
  scene: '<rect x="3" y="5" width="18" height="14" rx="2"/><circle cx="8.5" cy="10" r="1.5"/><path d="M5 17l4.5-4 3 2.5L16 11l3 3.5"/>',
  star: '<path d="M12 4.5l2.2 4.6 5 .7-3.6 3.5.9 5L12 15.9 7.6 18.3l.9-5L4.9 9.8l5-.7z"/>',
  pencil: '<path d="M4 20h4L19 9a2 2 0 0 0-3-3L5 17z"/><path d="M14 7l3 3"/>',
  pin: '<path d="M12 16.5v5"/><path d="M7.5 4h9l-1.4 6 2.4 2.3V14H6.5v-1.7L8.9 10z"/>',
  trash: '<path d="M4 7h16"/><path d="M9 7V5h6v2"/><path d="M6.5 7l1 13h9l1-13"/>',
};

/**
 * One card body: primary action on its own row, secondary actions in a 2-up grid.
 * @param kind - which panel.
 * @param label - the noun in the empty hint ("角色图" / "场景图").
 */
export function panelInner(kind: QuickKind, label: string): string {
  const holderId = kind === "character" ? "qgCharImg" : "qgSceneImg";
  const secondary =
    '<button data-qg="edit-' + kind + '" class="qg-btn">' + svgIcon(QG_IC.pencil) + "<span>改这张</span></button>" +
    '<button data-qg="fav-' + kind + '" class="qg-btn">' + svgIcon(QG_IC.star) + "<span>收藏</span></button>" +
    (kind === "character" ? '<button data-qg="setbase-character" class="qg-btn qg-btn-full">' + svgIcon(QG_IC.pin) + "<span>设为发图基准图</span></button>" : "") +
    '<button data-qg="clear-' + kind + '" class="qg-btn qg-btn-full">' + svgIcon(QG_IC.trash) + "<span>清空</span></button>";
  return '<div style="display:flex;flex-direction:column;gap:8px;">' +
    '<button data-qg="gen-' + kind + '" class="qg-btn qg-btn-primary">' + svgIcon(kind === "character" ? QG_IC.person : QG_IC.scene) + "<span>" + (kind === "character" ? "一键生角色图" : "一键生场景图") + "</span></button>" +
    '<div class="qg-actions">' + secondary + "</div>" +
    '<div id="' + holderId + '" class="qg-holder"><span class="qg-hint">尚未生成' + label + "</span></div>" +
    '<div data-qg="status-' + kind + '" class="qg-status"></div>' +
    "</div>";
}

/** The prompt-engine tier bar above the two cards. */
export function modeBar(): string {
  return '<div class="qg-modebar">' +
    '<span class="qg-modebar-label">提示词引擎</span>' +
    '<div class="qg-mode-grid">' +
    '<button data-qg-mode="free" class="qg-btn qg-mode-btn" title="免费档：默认 NVIDIA gpt-oss，连接最稳、零费用（渠道可在「设置→模型 API」改）">免费档</button>' +
    '<button data-qg-mode="fast" class="qg-btn qg-mode-btn" title="快速档：默认 DeepSeek 官方，稳定但计费（渠道可在「设置→模型 API」改）">快速档</button>' +
    "</div>" +
    "</div>";
}

/** The panel stylesheet, injected once per document. */
export function ensureStyles(dom: QuickDom): void {
  if (dom.byId("qgStyles")) return;
  const s = dom.make("style");
  s.id = "qgStyles";
  s.textContent = [
    ".qg-actions{display:grid;grid-template-columns:1fr 1fr;gap:6px;}",
    ".qg-modebar{display:flex;flex-direction:column;gap:6px;margin-bottom:10px;}",
    ".qg-mode-grid{display:grid;grid-template-columns:1fr 1fr;gap:6px;}",
    ".qg-modebar-label{font-size:11px;opacity:.55;letter-spacing:.02em;}",
    ".qg-mode-btn{font-size:11px;padding:6px 8px;}",
    ".qg-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;font-size:12px;padding:7px 10px;border:1px solid rgba(127,127,127,.22);border-radius:9px;background:transparent;color:inherit;cursor:pointer;opacity:.78;white-space:nowrap;transition:background .15s,border-color .15s,opacity .15s,transform .05s;}",
    ".qg-btn:hover{opacity:1;background:rgba(127,127,127,.10);border-color:rgba(127,127,127,.42);}",
    ".qg-btn:active{transform:translateY(1px);}",
    ".qg-btn .qg-ic{flex:0 0 auto;opacity:.85;}",
    ".qg-btn-full{grid-column:1 / -1;}",
    ".qg-btn-primary{width:100%;font-weight:600;padding:9px 10px;opacity:1;background:rgba(127,127,127,.12);border-color:rgba(127,127,127,.4);}",
    ".qg-btn-primary:hover{background:rgba(127,127,127,.2);border-color:currentColor;}",
    ".qg-holder{min-height:96px;border:1px solid rgba(127,127,127,.22);background:rgba(127,127,127,.05);border-radius:12px;display:flex;align-items:center;justify-content:center;padding:8px;overflow:hidden;}",
    ".qg-holder img{max-width:100%;border-radius:9px;cursor:zoom-in;box-shadow:0 2px 10px rgba(0,0,0,.18);transition:transform .15s;}",
    ".qg-holder img:hover{transform:scale(1.02);}",
    ".qg-hint{font-size:11px;opacity:.5;}",
    ".qg-status{font-size:11px;opacity:.7;min-height:14px;}",
    ".qg-sec{display:flex;align-items:center;gap:7px;font-size:12px;font-weight:600;opacity:.85;margin-bottom:8px;letter-spacing:.02em;}",
    ".qg-sec .qg-ic{opacity:.8;}"
  ].join("\n");
  const head = dom.head();
  if (head) head.appendChild(s);
}
