/**
 * The scene text the prompt engine reads: the last few bubbles of the active conversation, with the
 * stored prior summary prepended when there is one.
 *
 * The cap (eight bubbles, then 2000 characters) is deliberate: the prompt engine only needs the
 * current situation, and an unbounded transcript would overflow the small free-tier context. The
 * fallback sentence keeps the button working in an empty chat.
 * @module services/image/quickgen/scene
 */
import type { QuickgenDeps } from "./deps";

/** @returns The scene text, never empty. */
export function gatherScene(deps: QuickgenDeps): string {
  const rows = deps.dom.all(deps.dom.doc(), "#chat .row");
  const arr: string[] = [];
  rows.forEach(function (r) {
    const b = deps.dom.q(r, ".bubble");
    if (!b || b.classList.contains("wechat-typing")) return;
    const meta = deps.dom.q(r, ".meta");
    const who = r.classList.contains("user") ? "用户" : (meta ? meta.textContent : "角色");
    const tx = (b.textContent || "").trim();
    if (tx) arr.push(who + ":" + tx);
  });
  let txt = arr.slice(-8).join("\n");
  let sum = "";
  try {
    const app = deps.services.app;
    const id = app && app.getActiveConvId ? app.getActiveConvId() : "";
    const summary = deps.services.summary;
    sum = summary && summary.load && id ? summary.load(id) : "";
  } catch (e) { swallow("image.quickgen.scene", e); }
  if (sum) txt = "[剧情摘要]" + sum + "\n" + txt;
  txt = txt.slice(-2000);
  return txt || "一个安静的室内场景";
}
