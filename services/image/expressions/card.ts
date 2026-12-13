/**
 * The expression-pack settings card: the stylesheet, the per-expression buttons, the "生成全套"
 * button, the status line and the thumbnail strip.
 *
 * The card ships with the slice because it has no other consumer. It reads its controls by document
 * id and is declared through `slotRegistry.declareCard`; the newest thumbnail is inserted first,
 * which is what the old wiring's `insertBefore(fig, wrap.firstChild)` did.
 *
 * @module services/image/expressions/card
 */
import type { Copy, Expressions } from "../expressions";
import type { ExpressionsDeps, ExpressionsEl } from "./deps";

export interface ExpressionsCard {
  /** Bind the expressions product the buttons drive; called once by the host assembly. */
  bind(expressions: Expressions): void;
  /** Progress text under the buttons. */
  setStatus(msg: Copy): void;
  /** Prepend one finished thumbnail to the strip. */
  addResult(key: string, imageUrl: string): void;
  /** Declare the card into its settings slot (deferred to DOMContentLoaded when still parsing). */
  mount(): void;
}

/**
 * Build the expression card over one page.
 * @param deps - page ports (document handles, slot registry, card shell).
 */
export function createExpressionsCard(deps: ExpressionsDeps): ExpressionsCard {
  const dom = deps.dom;
  let expressions: Expressions | null = null;

  function setStatus(msg: Copy): void {
    const el = dom.byId("imgExprStatus");
    if (el) el.textContent = deps.tCopy(msg);
  }

  function addResult(key: string, imageUrl: string): void {
    const wrap = dom.byId("imgExprResults");
    if (!wrap) return;
    const fig = dom.make("div");
    fig.className = "expr-thumb";
    const img = dom.make("img");
    img.src = imageUrl;
    img.alt = key;
    img.title = key;
    dom.onEl(img, "click", function () {
      dom.open(imageUrl);
    });
    const cap = dom.make("div");
    cap.className = "expr-cap";
    cap.textContent = key;
    fig.appendChild(img);
    fig.appendChild(cap);
    wrap.insertBefore(fig, wrap.firstChild);
  }

  function ensureStyles(): void {
    if (dom.byId("exprStyles")) return;
    const s = dom.make("style");
    s.id = "exprStyles";
    s.textContent = [
      ".expr-btns{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0;}",
      ".expr-btns button{font-size:12px;padding:4px 10px;border-radius:8px;border:1px solid rgba(127,127,127,.4);background:transparent;color:inherit;cursor:pointer;}",
      ".expr-btns button:hover{background:rgba(127,127,127,.15);}",
      ".expr-results{display:flex;flex-wrap:wrap;gap:8px;margin-top:8px;}",
      ".expr-thumb{width:96px;}",
      ".expr-thumb img{width:96px;height:120px;object-fit:cover;border-radius:8px;display:block;cursor:zoom-in;}",
      ".expr-cap{font-size:11px;opacity:.7;text-align:center;margin-top:2px;}",
    ].join("");
    dom.head()!.appendChild(s);
  }

  function injectCard(): void {
    // 2026-11-28 card-shell batch 2: shell + declareCard (the old guard checked #settings and its
    // own id by hand; declareCard owns the mount-once probe and the root fallback). The wiring
    // below is unchanged — it reads its controls by document id.
    deps.slotRegistry()!.declareCard({
      id: "imgExprCard",
      slotId: "settingsImageSlot",
      build: function (slot: unknown) {
        ensureStyles();
        const btns = expressions!.list
          .map(function (e) {
            return '<button data-expr="' + e.key + '">' + e.key + "</button>";
          })
          .join("");
        const shell = deps.cardShell()!.createCardShell({
          id: "imgExprCard",
          title:
            '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M8.5 15c.8-1.2 2-2 3.5-2s2.7.8 3.5 2"/><circle cx="9" cy="9.5" r=".9"/><circle cx="15" cy="9.5" r=".9"/></svg>表情差分包',
          desc: '基于当前角色的发图基准图，只改表情、其余（姿势/穿着/背景）不变。当前角色：<b id="imgExprWho"></b>。生成的图自动存入本地画廊。',
          extra:
            '<div class="expr-btns">' +
            btns +
            '<button data-expr="__all__" style="font-weight:600;">生成全套</button></div>' +
            '<div id="imgExprStatus" style="font-size:12px;opacity:.75;min-height:16px;"></div>' +
            '<div class="expr-results" id="imgExprResults"></div>',
        });
        const card = dom.of(shell.card)!;
        dom.of(slot)!.appendChild(card);
        const who = dom.byId("imgExprWho");
        if (who) who.textContent = deps.activeCharName();
        card.querySelectorAll(".expr-btns button").forEach(function (b) {
          dom.onEl(b, "click", function () {
            const k = b.getAttribute("data-expr");
            if (k === "__all__") expressions!.generateAll();
            else expressions!.generate(k);
          });
        });
        dom.onWin("character:changed", function () {
          const w = dom.byId("imgExprWho");
          if (w) w.textContent = deps.activeCharName();
        });
        return card;
      },
    });
  }

  return {
    bind: function (x: Expressions): void {
      expressions = x;
    },
    setStatus: setStatus,
    addResult: addResult,
    mount: function (): void {
      dom.whenReady(injectCard);
    },
  };
}
