/* tooling/bundles/mobile-shell/capsule.ts
 * ─────────────────────────────────────────────────────────────────────
 * 顶栏状态胶囊：手机顶栏只留一枚胶囊（显示「模式 · 模型名」），点开才把免费/快速与模型下拉
 * 这两个控件露出来。
 *
 * 为什么搬而不复制：390px 宽下模型条吃掉 188px，顶栏永远像快溢出；但复制控件会让事件绑定与
 * app.js 的 applyMode / fitModelSelectWidth 失效。这里搬的是真节点（#modeToggle 与 .model-pill）
 * 进弹层，桌面 ≥1024px 自动搬回原位，桌面完全无感。
 *
 * 摘要文字跟随 DOM 变化：模型清单是异步拉的（「正在等待拉取」→ 真实名字），没有事件可听，
 * 只能盯 modeToggle 与 modelSel 的 MutationObserver。
 * ─────────────────────────────────────────────────────────────────────
 */
import { html, win } from "./env";
import { moveHome, moveTo } from "./relocate";
import { state } from "./state";

/** 摘要两段：档位（免费/快速）与模型名。模型名缺失时给占位，档位不省略。 */
function capsuleParts(): { tier: string; model: string } {
  const mode = document.getElementById("modeToggle");
  const selEl = document.getElementById("modelSel");
  const sel = selEl instanceof HTMLSelectElement ? selEl : null;
  let tier = "";
  if (mode) {
    const t = mode.querySelector(".btn-text");
    tier = ((t ? t.textContent : mode.textContent) || "").trim();
  }
  let model = "";
  try {
    if (sel && sel.selectedIndex >= 0 && sel.options[sel.selectedIndex]) {
      model = (sel.options[sel.selectedIndex].textContent || "").trim();
    }
  } catch (e) { swallow("bundles.mobile-shell.capsule", e); }
  if (!model) model = "选择模型";
  return { tier: tier, model: model };
}

/** 把两段摘要写到胶囊上；值没变不碰 DOM。 */
export function syncCapsule(): void {
  const btn = document.getElementById("shCapsule");
  if (!btn) return;
  const parts = capsuleParts();
  const tierEl = btn.querySelector(".sh-cap-tier");
  if (tierEl && tierEl.textContent !== parts.tier) tierEl.textContent = parts.tier;
  const modelEl = btn.querySelector(".sh-cap-model");
  if (modelEl && modelEl.textContent !== parts.model) modelEl.textContent = parts.model;
  const full = (parts.tier ? parts.tier + " · " : "") + parts.model;
  if (btn.title !== full) btn.title = full;
  btn.classList.toggle("is-fast", parts.tier.indexOf("快速") >= 0);
}

/** 手机态：把两个控件搬进弹层，胶囊插到原 modeToggle 的位置。 */
export function placeCapsule(): void {
  const inner = document.querySelector(".topbar-inner");
  if (!inner) return;
  let cap = document.getElementById("shCapsule");
  if (!cap) {
    cap = document.createElement("button");
    cap.id = "shCapsule";
    cap.className = "sh-capsule";
    cap.setAttribute("aria-haspopup", "dialog");
    cap.setAttribute("aria-expanded", "false");
    cap.innerHTML =
      '<span class="sh-cap-tier"></span>' +
      '<span class="sh-cap-sep" aria-hidden="true"></span>' +
      '<span class="sh-cap-model"></span>' +
      '<svg class="sh-cap-caret" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M6 9l6 6 6-6"/></svg>';
    cap.addEventListener("click", function () { setCapsule(!state.capOpen); });
  }
  if (cap.parentNode !== inner) {
    const anchor = document.getElementById("modeToggle");
    inner.insertBefore(cap, anchor && anchor.parentNode === inner ? anchor : inner.firstChild);
  }
  const body = document.getElementById("shCapsuleBody");
  const mode = document.getElementById("modeToggle");
  // querySelector 返回 Element，moveTo 要 HTMLElement —— 用 instanceof 收窄，别用断言
  const found = document.querySelector(".model-pill");
  const pill = found instanceof HTMLElement ? found : null;
  if (body && mode && mode.parentNode !== body) moveTo(mode, body);
  if (body && pill && pill.parentNode !== body) moveTo(pill, body);
  syncCapsule();
  // 模型清单是异步拉的（"正在等待拉取" → 真实名字），没有事件可听，只能盯 DOM
  if (!capObserver && win.MutationObserver) {
    capObserver = new MutationObserver(syncCapsule);
    if (mode) capObserver.observe(mode, { childList: true, subtree: true, characterData: true, attributes: true, attributeFilter: ["class", "title"] });
    const sel = document.getElementById("modelSel");
    if (sel) capObserver.observe(sel, { childList: true, subtree: true, characterData: true, attributes: true });
  }
}

/** 桌面态：两个控件搬回原位，停掉观察。 */
export function homeCapsule(): void {
  if (!state.built) return; // 桌面从未建壳：没搬过东西，也就不必为此建一份壳 DOM
  setCapsule(false);
  const found = document.querySelector(".model-pill");
  const pill = found instanceof HTMLElement ? found : null;
  const mode = document.getElementById("modeToggle");
  if (pill) moveHome(pill);
  if (mode) moveHome(mode);
  if (capObserver) { capObserver.disconnect(); capObserver = null; }
}

/** 弹层开合：桌面未建壳时不动；打开时把顶栏下沿算成弹层的 top。 */
export function setCapsule(open: boolean): void {
  if (!state.built) return;
  state.capOpen = !!open;
  html.classList.toggle("shell-cap-open", state.capOpen);
  const pop = document.getElementById("shCapPop");
  const btn = document.getElementById("shCapsule");
  if (pop) {
    pop.setAttribute("aria-hidden", state.capOpen ? "false" : "true");
    if (state.capOpen) {
      // 弹层贴着顶栏下沿：顶栏是 sticky 且高度会随字号变，硬编码会错位
      const bar = document.getElementById("topbar");
      const bottom = bar ? Math.round(bar.getBoundingClientRect().bottom) : 52;
      pop.style.top = Math.max(0, bottom) + "px";
      syncCapsule();
    }
  }
  if (btn) btn.setAttribute("aria-expanded", state.capOpen ? "true" : "false");
}

/** 唯一一份观察器；placeCapsule 建一次，homeCapsule 断开。 */
let capObserver: MutationObserver | null = null;
