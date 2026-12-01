/* tooling/bundles/mobile-shell/relocate.ts
 * ─────────────────────────────────────────────────────────────────────
 * 节点搬家：把桌面已有的真实节点临时搬进壳里，再按记录搬回原位。
 *
 * 搬的是**真节点**，不是复制 —— 事件绑定、app.js / channel-mode.js 里的引用与外部状态全部
 * 保持有效。原位记录放在 WeakMap 里：节点生命周期不变、也不进 DOM 序列化；用 WeakMap 而不是
 * 给 HTMLElement 加 expando，是为了不引入类型断言。
 *
 * 两处搬家共用这一份实现：顶栏状态胶囊（#modeToggle / .model-pill）与控制台抽屉
 * （桌面右栏 #rightSidebar）。
 * ─────────────────────────────────────────────────────────────────────
 */

/** 搬走前的原位：父节点与后继兄弟（insertBefore 需要这两样才能精确回位）。 */
export interface HomeSlot {
  parent: Node | null;
  next: Node | null;
}

const HOMES: WeakMap<HTMLElement, HomeSlot> = new WeakMap();

/** 第一次搬动时记下原位；重复搬动不会覆盖成「已经在壳里」的位置。 */
export function remember(el: HTMLElement): void {
  if (!HOMES.has(el)) HOMES.set(el, { parent: el.parentNode, next: el.nextSibling });
}

/** 搬进 host，并保住滚动位置（搬动会重排容器，长列表的可视位置不该跳）。 */
export function moveTo(el: HTMLElement, host: HTMLElement): void {
  remember(el);
  const y = el.scrollTop;
  host.appendChild(el);
  if (y) requestAnimationFrame(function () { el.scrollTop = y; });
}

/** 搬回原位；没有记录（从未搬过）就什么也不做。 */
export function moveHome(el: HTMLElement): void {
  const home = HOMES.get(el);
  if (!home || !home.parent) return;
  const y = el.scrollTop;
  home.parent.insertBefore(el, home.next);
  if (y) requestAnimationFrame(function () { el.scrollTop = y; });
}
