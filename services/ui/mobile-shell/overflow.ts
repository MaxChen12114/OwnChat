/**
 * The topbar-overflow half of the mobile shell.
 *
 * On phones in dev mode the topbar's pause and dev entries collide with the model picker, so both
 * move into a "more" dropdown. The move is of the real nodes (event bindings survive), and each
 * original position keeps a comment node as the anchor to put them back on a wide viewport. An
 * anchor removed by a re-render leaves the node where it is rather than appending it somewhere
 * arbitrary.
 *
 * @module services/ui/mobile-shell/overflow
 */
import { msLayout, msMenuPosition, msMenuShouldClose } from "../mobile-shell";
import type { MobileShellDeps, MsEl } from "./deps";

/**
 * Build the "more" menu and move the two optional entries into it on narrow viewports.
 * @param deps - page ports.
 */
export function setupTopbarOverflow(deps: MobileShellDeps): void {
  const moreBtn = deps.byId("topbarMoreBtn");
  const pauseBtn = deps.byId("syncPauseBtn");
  const devBadge = deps.byId("devBadgeTopbar");
  if (!moreBtn || (!pauseBtn && !devBadge)) return;

  const pauseAnchor = pauseBtn ? deps.comment("pause-home") : null;
  const devAnchor = devBadge ? deps.comment("dev-home") : null;
  if (pauseBtn && pauseAnchor) pauseBtn.parentNode!.insertBefore(pauseAnchor, pauseBtn);
  if (devBadge && devAnchor) devBadge.parentNode!.insertBefore(devAnchor, devBadge);

  const menu = deps.make("div");
  menu.id = "topbarMoreMenu";
  menu.style.display = "none";
  deps.body()!.appendChild(menu);

  let open = false;
  function closeMenu(): void {
    open = false;
    menu.style.display = "none";
  }
  function openMenu(): void {
    open = true;
    menu.style.display = "flex";
    const pos = msMenuPosition(moreBtn!.getBoundingClientRect(), menu.offsetWidth, deps.scrollX(), deps.scrollY());
    menu.style.top = pos.top + "px";
    menu.style.left = pos.left + "px";
  }

  moreBtn.addEventListener("click", function (e: Event) {
    e.stopPropagation();
    if (open) closeMenu();
    else openMenu();
  });
  deps.onDoc("click", function (e: { target?: unknown }) {
    const insideMenu = menu.contains(e.target);
    const onButton = e.target === moreBtn || (moreBtn!.contains && moreBtn!.contains(e.target));
    if (msMenuShouldClose(open, !!insideMenu, !!onButton)) closeMenu();
  });

  const mq = deps.matchMedia("(max-width: 1023px)");
  function apply(): void {
    if (msLayout(mq!.matches) === "menu") {
      if (pauseBtn && pauseBtn.parentNode !== menu) menu.appendChild(pauseBtn);
      if (devBadge && devBadge.parentNode !== menu) menu.appendChild(devBadge);
    } else {
      // Put each entry back where its anchor sits; an anchor removed by a re-render means the
      // node stays where it is rather than being appended somewhere arbitrary.
      if (pauseBtn && pauseAnchor && pauseAnchor.parentNode) pauseAnchor.parentNode.insertBefore(pauseBtn, pauseAnchor);
      if (devBadge && devAnchor && devAnchor.parentNode) devAnchor.parentNode.insertBefore(devBadge, devAnchor);
      closeMenu();
    }
  }
  apply();
  // Older WebViews only have addListener; a missing change event leaves the initial apply() in force.
  if (mq!.addEventListener) mq!.addEventListener("change", apply);
  else if (mq!.addListener) mq!.addListener(apply);
}
