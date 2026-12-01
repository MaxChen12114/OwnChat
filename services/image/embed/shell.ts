/**
 * The workshop's shell: the self-injected CSS, the modal frame, the tab row, open / close / mode
 * switching, and the left-rail button that opens it.
 *
 * The frame is built once and reused; only the body is re-rendered per mode (forms.ts). Opening
 * resets the gallery panel's display because the two share the same overlay: reopening the workshop
 * while the gallery was left open would ghost it over the form.
 *
 * The CSS shares the prompt editor's design language (the accent is the `--ue-tab-accent` theme
 * variable, tabs are pills, icons are line SVGs) and uses `currentColor` so it follows either theme.
 * Once 清空 clearing and 取消轮询 are wired to the output and the poll flag, so no other module
 * needs a listener on the frame.
 * @module services/image/embed/shell
 */
import type { El, EmbedDeps } from "./deps";
import type { StudioOutput } from "./output";
import type { StudioState } from "./state";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;


/** The mask id; also the "already built" marker. */
const MASK_ID = "imageStudioMask";

/** The shell's collaborators. */
export interface ShellPorts {
  output: StudioOutput;
  /** Draw the current mode's form into #imgBody. */
  renderBody(): void;
}

/** The shell surface: what the product and the rail button call. */
export interface StudioShell {
  buildDom(): void;
  refreshTabs(): void;
  open(mode?: string): void;
  close(): void;
  switchMode(mode: string | null): void;
  /** Enable the left rail's image button at runtime, so the main HTML needs no change. */
  bindSidebarEntry(): void;
}

/**
 * @param deps - the resolved dependency object.
 * @param state - the workshop's shared state (mode + mask).
 * @param ports - the body renderer and the output surface.
 * @returns The shell.
 */
export function createStudioShell(deps: EmbedDeps, state: StudioState, ports: ShellPorts): StudioShell {
  const dom = deps.dom;
  const output = ports.output;
  const renderBody = ports.renderBody;

  function close(): void {
    if (!state.mask) return;
    state.mask.classList.remove("open");
    const body = dom.body();
    if (body) body.classList.remove("img-open");
  }

  function switchMode(mode: string | null): void {
    if (mode !== "z" && mode !== "edit") return;
    state.mode = mode;
    refreshTabs();
    renderBody();
  }

  // The modal shell is built once and reused; only the body is re-rendered per mode.
  function buildDom(): void {
    if (dom.byId(MASK_ID)) return;
    ensureStyles();
    const mask = dom.make("div");
    mask.id = MASK_ID;
    mask.className = "img-mask";
    domSvc.setHtml(mask, domSvc.htmlRaw(`<div class="img-studio" role="dialog" aria-modal="true" aria-label="图像工坊"><div class="img-header"><div class="img-title"><svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="4.5" width="17" height="15" rx="2.2"/><circle cx="8.5" cy="9.5" r="1.8"/><path d="M4 17.5l5-5 3.2 3.2 3.2-3.8 4.1 5"/></svg>图像工坊 <span class="img-badge-ver">生图 / 改图</span></div><button class="img-close" id="imgCloseBtn" title="关闭(ESC)" aria-label="关闭"><svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg></button></div><div class="img-tabs" role="tablist"><button class="img-tab" data-mode="z" role="tab"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.4 5.1 5.1 1.4-5.1 1.4L12 16l-1.4-5.1L5.5 9.5l5.1-1.4z"/><path d="M19 15.5l.5 1.8 1.8.5-1.8.5-.5 1.8-.5-1.8-1.8-.5 1.8-.5.5-1.8z"/></svg><span>文生图</span></button><button class="img-tab" data-mode="edit" role="tab"><svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 20h4.5L20 8.5a2.1 2.1 0 0 0-3-3L5.5 17 4 20z"/><path d="M13.5 6.5l3 3"/></svg><span>改图</span></button></div><div class="img-scroll"><div class="img-body" id="imgBody"></div><div class="img-statusbar"><span class="img-badge" id="imgStatusBadge">准备就绪</span><button class="img-btn img-btn-ghost" id="imgAbortBtn">取消轮询</button></div><div class="img-output-head">输出 <button class="img-btn img-btn-ghost" id="imgClearOut">清空</button></div><div class="img-output" id="imgOutput"></div></div></div>`));
    const body = dom.body();
    if (body) body.appendChild(mask);
    state.mask = mask;
    dom.on(mask, "click", function (e) {
      if (e.target === mask) close();
    });
    dom.on(dom.byId("imgCloseBtn"), "click", close);
    dom.on(dom.byId("imgClearOut"), "click", output.clearOutput);
    dom.on(dom.byId("imgAbortBtn"), "click", function () {
      state.poll.aborted = true;
      output.setStatus("已请求取消…", "info");
    });
    dom.on(dom.q(mask, ".img-tabs"), "click", function (e) {
      const t: El | null = e.target;
      const b = t && t.closest ? t.closest(".img-tab") : null;
      if (b) switchMode(b.getAttribute("data-mode"));
    });
    dom.onDoc("keydown", function (e) {
      if (e.key === "Escape" && state.mask && state.mask.classList.contains("open")) close();
    });
  }

  function refreshTabs(): void {
    if (!state.mask) return;
    dom.all(state.mask, ".img-tab").forEach(function (b) {
      // The gallery tab has no data-mode: it is a panel toggle, not a mode, and must stay lit.
      if (!b.getAttribute("data-mode")) return;
      b.classList.toggle("active", b.getAttribute("data-mode") === state.mode);
    });
  }

  function open(mode?: string): void {
    buildDom();
    if (mode === "z" || mode === "edit") state.mode = mode;
    refreshTabs();
    renderBody();
    state.mask.classList.add("open");
    const body = dom.body();
    if (body) body.classList.add("img-open");
    // Same overlay: reopening the workshop while the gallery was left open would ghost it over the
    // form, so every open resets it.
    const gp = dom.byId("galPanel");
    if (gp) gp.style.display = "none";
  }

  // Enable the left rail's image button at runtime, so the main HTML needs no change.
  function bindSidebarEntry(): void {
    const btns = dom.all(dom.doc, ".sidebar-btn");
    let target: El | null = null;
    btns.forEach(function (b) {
      const lbl = dom.q(b, ".sidebar-btn-label");
      if (lbl && /图像/.test(lbl.textContent || "")) target = b;
    });
    if (!target || target.__imgBound) return;
    target.__imgBound = true;
    target.removeAttribute("disabled");
    target.classList.remove("sidebar-btn-disabled");
    target.title = "🎨 图像工坊：文生图 / 改图";
    dom.on(target, "click", function (e) {
      e.preventDefault();
      open();
    });
  }

  // Self-injected CSS, sharing the prompt editor's design language: the accent is the
  // --ue-tab-accent theme variable, tabs are pills, icons are line SVGs, the header fades the accent
  // across, and the focus ring uses the same soft accent.
  function ensureStyles(): void {
    if (dom.byId("imgStudioStyles")) return;
    const s = dom.make("style");
    s.id = "imgStudioStyles";
    s.textContent = [
      '.img-mask{position:fixed;inset:0;z-index:40;display:none;align-items:center;justify-content:center;background:rgba(8,8,12,.66);backdrop-filter:blur(5px);-webkit-backdrop-filter:blur(5px);overflow:auto;padding:20px;}',
      '.img-mask.open{display:flex;}',
      '.img-studio{--img-accent:var(--ue-tab-accent,rgba(180,180,180,.75));--img-accent-soft:color-mix(in srgb,var(--ue-tab-accent,rgba(180,180,180,.75)) 16%,transparent);display:flex;flex-direction:column;width:100%;max-width:min(880px,96vw);max-height:90vh;background:var(--bg,#0f0f12);color:inherit;border:1px solid rgba(127,127,127,.3);border-radius:18px;box-shadow:0 30px 80px rgba(0,0,0,.6);overflow:hidden;}',
      '@keyframes imgPopIn{from{opacity:0;transform:translateY(14px) scale(.985);}to{opacity:1;transform:none;}}',
      '.img-mask.open .img-studio{animation:imgPopIn .22s ease;}',
      '.img-header{display:flex;align-items:center;justify-content:space-between;gap:12px;padding:14px 16px;flex-shrink:0;border-bottom:1px solid rgba(127,127,127,.2);background:linear-gradient(135deg,var(--img-accent-soft),transparent 72%);}',
      '.img-title{font-size:16px;font-weight:700;letter-spacing:.01em;display:flex;align-items:center;gap:8px;}',
      '.img-title svg{color:var(--img-accent);flex:0 0 auto;}',
      '.img-badge-ver{font-size:11px;font-weight:500;opacity:.7;padding:2px 8px;border:1px solid currentColor;border-radius:999px;}',
      '.img-close{width:32px;height:32px;border-radius:8px;border:1px solid rgba(127,127,127,.3);background:transparent;color:inherit;cursor:pointer;line-height:1;flex:0 0 auto;display:inline-flex;align-items:center;justify-content:center;transition:background .15s,color .15s,border-color .15s;}',
      '.img-close:hover{background:rgba(255,80,80,.14);color:#ff7777;border-color:#ff7777;}',
      '.img-tabs{display:flex;flex-wrap:nowrap;flex-shrink:0;gap:6px;padding:14px 16px 12px;overflow-x:auto;border-bottom:1px solid rgba(127,127,127,.15);-webkit-overflow-scrolling:touch;scrollbar-width:none;}',
      '.img-tabs::-webkit-scrollbar{display:none;}',
      '.img-tab{display:inline-flex;align-items:center;justify-content:center;gap:6px;flex:0 0 auto;white-space:nowrap;padding:8px 16px;border:1px solid transparent;border-radius:10px;background:rgba(127,127,127,.07);color:inherit;cursor:pointer;font-size:13px;line-height:1.2;opacity:.6;transition:background .15s,opacity .15s,border-color .15s,box-shadow .15s;font-family:inherit;}',
      '.img-tab:hover{opacity:1;background:rgba(127,127,127,.1);}',
      '.img-tab.active{opacity:1;border-color:var(--img-accent);background:var(--img-accent-soft);color:var(--img-accent);font-weight:600;box-shadow:0 2px 10px rgba(0,0,0,.12);}',
      '.img-tab svg{flex:0 0 auto;}',
      '.img-scroll{flex:1;min-height:0;overflow-y:auto;padding:16px 24px 24px;}',
      /* Content stays centred at a readable width inside the 880px panel. !important is on the
         horizontal margins only: a component's own shorthand (e.g. .img-statusbar's "16px 0 0")
         would otherwise reset auto to 0 and knock the column out of alignment. */
      '.img-scroll > *{max-width:720px;margin-left:auto !important;margin-right:auto !important;}',
      '.img-body{min-height:0;padding:0 0 8px;}',
      '.img-lab{display:block;font-size:12px;opacity:.65;margin:12px 0 5px;font-weight:500;}',
      '.img-input,.img-textarea{width:100%;box-sizing:border-box;padding:8px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.35);background:rgba(0,0,0,.15);color:inherit;font:inherit;transition:border-color .15s,box-shadow .15s;}',
      '.img-input:focus,.img-textarea:focus{outline:none;border-color:var(--img-accent);box-shadow:0 0 0 3px var(--img-accent-soft);}',
      '.img-textarea{resize:vertical;min-height:80px;line-height:1.5;}',
      '.img-grid2{display:grid;grid-template-columns:1fr 1fr;gap:12px;margin-top:6px;}',
      '.img-checks{display:flex;flex-wrap:wrap;gap:8px;margin:6px 0;}',
      '.img-chk{font-size:12.5px;display:flex;align-items:center;gap:5px;cursor:pointer;padding:5px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.25);transition:border-color .15s,background .15s;}',
      '.img-chk:hover{background:rgba(127,127,127,.10);}',
      '.img-row{margin-top:16px;}',
      '.img-btn{display:inline-flex;align-items:center;gap:5px;padding:6px 12px;border-radius:9px;border:1px solid rgba(127,127,127,.3);background:rgba(127,127,127,.06);color:inherit;cursor:pointer;font-size:13px;line-height:1.3;opacity:.92;text-decoration:none;transition:opacity .15s,background .15s,transform .1s;font-family:inherit;}',
      '.img-btn:hover{opacity:1;background:rgba(127,127,127,.12);}',
      '.img-btn:active{transform:translateY(1px);}',
      '.img-btn-primary{width:100%;justify-content:center;border:1px solid var(--img-accent);background:var(--img-accent);color:#fff;font-weight:600;font-size:14px;padding:11px 16px;opacity:1;}',
      '.img-btn-primary:hover{background:var(--btn-bg-hover,var(--img-accent));}',
      '.img-btn-ghost{border-color:rgba(127,127,127,.28);font-size:12px;padding:5px 11px;}',
      '.img-statusbar{display:flex;align-items:center;gap:10px;margin:16px 0 0;padding-top:12px;border-top:1px solid rgba(127,127,127,.14);}',
      '.img-statusbar .img-btn-ghost{padding:5px 11px;}', /* matches the 28px badge height */
      '.img-badge{font-size:12px;padding:5px 11px;border-radius:8px;border:1px solid rgba(127,127,127,.25);background:rgba(127,127,127,.06);opacity:.85;flex:1;}',
      '.img-badge-ok{border-color:rgba(37,194,160,.6);background:rgba(37,194,160,.10);}',
      '.img-badge-err{border-color:rgba(255,84,112,.6);background:rgba(255,84,112,.10);}',
      '.img-badge-info{border-color:var(--img-accent);background:var(--img-accent-soft);}',
      '.img-output-head{display:flex;align-items:center;justify-content:space-between;font-size:12.5px;opacity:.65;font-weight:600;margin:12px 0 8px;}',
      '.img-output{display:flex;flex-direction:column;gap:10px;}',
      '.img-item{border:1px solid rgba(127,127,127,.18);border-radius:12px;padding:12px;background:rgba(127,127,127,.04);}',
      '.img-item h4{margin:0 0 4px;font-size:13px;}',
      '.img-item-meta{font-size:11px;opacity:.55;margin-bottom:8px;word-break:break-all;}',
      '.img-out-img{max-width:100%;border-radius:10px;display:block;}',
      '.img-item-row{margin-top:10px;display:flex;gap:8px;}',
      '@media(max-width:640px){.img-grid2{grid-template-columns:1fr;}.img-studio{max-width:96vw;}}'
    ].join("\n");
    const head = dom.head();
    if (head) head.appendChild(s);
  }

  return {
    buildDom: buildDom,
    refreshTabs: refreshTabs,
    open: open,
    close: close,
    switchMode: switchMode,
    bindSidebarEntry: bindSidebarEntry,
  };
}
