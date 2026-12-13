/**
 * The 编排图 pane: the merged orchestration surface (owner's 2026-12-12 ruling).
 *
 * The old 工作室协作 page and the old 编排图 page asked two halves of one question — in what order
 * do these agents run, and how does data move between them. Keeping them on two tabs made the
 * owner ask "工作室协作 and 编排图 are the same thing, aren't they?". They are: this page now draws
 * the canvas on wide screens, then the reporting chain, then the director checkboxes, then the
 * live claims — the chain and director bits at every width, the canvas only at ≥900px.
 *
 * The four authorities stay apart:
 *   · cards      — services/agent/agent-cards.ts (identity, model, capability, scope)
 *   · chain      — `cfw_agent_chain_v1` (the reporting order; index 0 is the supervisor)
 *   · director   — `cfw_director_convs_v1` (a per-conversation permission bit, never the chain)
 *   · this graph — services/agent/agent-graph.ts (node coordinates + drawn edges, per conversation)
 *
 * The projection that merges them ({@link projectAgentGraph}) lives in the graph module, so this
 * file only moves pixels and buttons. When the conversation has no drawn edges, the projection
 * falls back to the chain and reports `derived: true`; the canvas then shows the two-character
 * status mark 按汇报链 instead of an explanatory sentence.
 * @module services/ui/agent-control/flow-pane
 */
import type { AgentControlDeps } from "./deps";
import type { AgentCardRow, ClaimRow, ConversationRow } from "./rules";
import { agentCardRows, agentChainIds, claimRows, conversationRows, directorIds, moveInChain, orderByChain } from "./rules";
import { note, paneHead } from "./fields";
import { autoLayout, createFlowCanvas, FLOW_NODE_HEIGHT, parseEdgeId } from "./flow-canvas";
import type { CanvasNode, FlowCanvas } from "./flow-canvas";

import type { AgentGraph, AgentGraphEdgeKind, ProjectedGraph } from "../../agent/agent-graph";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/**
 * The graph module's pure projection, bridged onto globalThis by emit's export bridge. Declared
 * (not imported) for the same reason the console reads `agentCardsSvc` through deps: an emitted
 * slice and an emitted service are separate IIFEs, and the bridge is the only seam between them.
 */
declare const projectAgentGraph: typeof import("../../agent/agent-graph.ts")["projectAgentGraph"];
declare const sanitizeAgentGraph: typeof import("../../agent/agent-graph.ts")["sanitizeAgentGraph"];

export interface FlowPane {
  renderFlowTab(): void;
}

/** The gap under the last known row for cards that arrive after the first layout. */
const NEW_ROW_GAP = 48;

/** A tap target has to survive a phone: both chain arrows are 44px in each direction. */
const HIT_PX = 44;

/** Below this width the phone gets the reporting chain and no canvas (owner's 2026-12-12 ruling). */
const CANVAS_MIN_WIDTH = 900;

/**
 * Build the pane.
 * @param deps - platform ports (the card store, the chain reader and the graph store are getters).
 * @returns The one renderer the shell calls.
 */
export function createFlowPane(deps: AgentControlDeps): FlowPane {
  let canvas: FlowCanvas | null = null;
  /** A connect drag that ended on a node, waiting for the owner to pick its kind. */
  let pending: { from: string; to: string } | null = null;
  /** The selected edge, as `edgeIdOf` names it (JSON [from, to, kind]). */
  let selectedEdge: string | null = null;
  /** The short status mark painted on the canvas ("按汇报链" / "未打开会话"). */
  let statusMark: HTMLElement | null = null;

  /** The conversation this graph belongs to (`""` when no work conversation is open). */
  function activeConvId(): string {
    const app = deps.services.app;
    if (!app || typeof app.getActiveConvId !== "function") return "";
    try {
      return app.getActiveConvId() || "";
    } catch (e) {
      return "";
    }
  }

  function currentGraph(): AgentGraph {
    const store = deps.services.agentGraph;
    if (!store) return { nodes: [], edges: [] };
    try {
      // The store is the parser; this normalizes the `unknown` the port hands back into the
      // graph module's own shape (idempotent, so the console keeps no second parser).
      return sanitizeAgentGraph(store.readAgentGraph(activeConvId()));
    } catch (e) {
      return { nodes: [], edges: [] };
    }
  }

  /** Persist one graph for the active conversation; a quota failure leaves the next action to retry. */
  function saveGraph(graph: AgentGraph): void {
    const store = deps.services.agentGraph;
    if (!store) return;
    try {
      store.writeAgentGraph(activeConvId(), graph);
    } catch (e) {
      /* quota: the re-render below still reflects this call's intent */
    }
  }

  function moveNode(id: string, x: number, y: number): void {
    const graph = currentGraph();
    const nodes = graph.nodes.filter(function (n) { return n.id !== id; });
    nodes.push({ id: id, x: x, y: y });
    saveGraph({ nodes: nodes, edges: graph.edges });
    renderFlowTab();
  }

  function addEdge(from: string, to: string, kind: AgentGraphEdgeKind): void {
    const graph = currentGraph();
    let exists = false;
    for (let i = 0; i < graph.edges.length; i++) {
      const e = graph.edges[i];
      if (e.from === from && e.to === to && e.kind === kind) exists = true;
    }
    if (!exists) graph.edges.push({ from: from, to: to, kind: kind });
    saveGraph({ nodes: graph.nodes, edges: graph.edges });
  }

  function removeEdge(edge: { from: string; to: string; kind: AgentGraphEdgeKind }): void {
    const graph = currentGraph();
    saveGraph({
      nodes: graph.nodes,
      edges: graph.edges.filter(function (e) {
        return !(e.from === edge.from && e.to === edge.to && e.kind === edge.kind);
      }),
    });
  }

  function clearEdges(): void {
    const graph = currentGraph();
    saveGraph({ nodes: graph.nodes, edges: [] });
  }

  /** The canvas instance, created once; every render hands it fresh data at the end of the pane. */
  function ensureCanvas(): FlowCanvas {
    if (!canvas) {
      canvas = createFlowCanvas({
        doc: deps.dom.doc,
        nodes: [],
        edges: [],
        onMove: function (id, x, y) { moveNode(id, x, y); },
        onConnect: function (from, to) {
          pending = { from: from, to: to };
          selectedEdge = null;
          renderFlowTab();
        },
        onSelect: function (kind, id) {
          selectedEdge = kind === "edge" ? id : null;
          pending = null;
          renderFlowTab();
        },
      });
    }
    return canvas;
  }

  /**
   * Place nodes that were never dragged. New cards go in a row BELOW the last known row so a late
   * arrival never lands on top of a hand-placed node; the very first layout uses autoLayout's own
   * origin. The row maths is autoLayout's, not this file's.
   */
  function positioned(projected: ProjectedGraph, subById: ReadonlyMap<string, string>): CanvasNode[] {
    const known: CanvasNode[] = [];
    const missing: Array<{ id: string; name: string; sub?: string; isLead: boolean; x: number; y: number }> = [];
    for (let i = 0; i < projected.nodes.length; i++) {
      const node = projected.nodes[i];
      const sub = subById.get(node.id);
      if (node.x !== null && node.y !== null) {
        known.push({ id: node.id, name: node.name, sub: sub, x: node.x, y: node.y, isLead: node.isLead });
      } else {
        missing.push({ id: node.id, name: node.name, sub: sub, x: 0, y: 0, isLead: node.isLead });
      }
    }
    let laid: CanvasNode[] = missing;
    if (missing.length) {
      let originY: number | undefined;
      if (known.length) {
        let bottom = 0;
        for (let i = 0; i < known.length; i++) {
          const edgeY = known[i].y + FLOW_NODE_HEIGHT;
          if (edgeY > bottom) bottom = edgeY;
        }
        originY = bottom + NEW_ROW_GAP;
      }
      laid = autoLayout(missing, originY === undefined ? undefined : { originY: originY });
    }
    const byId = new Map<string, CanvasNode>();
    for (let i = 0; i < laid.length; i++) byId.set(laid[i].id, laid[i]);
    const out: CanvasNode[] = known.slice();
    for (let i = 0; i < missing.length; i++) {
      const row = byId.get(missing[i].id);
      if (row) out.push(row);
    }
    return out;
  }

  /**
   * Paint (or clear) the one short status mark on the canvas. It is a data marker, not a sentence:
   * "按汇报链" says the edges are derived from the chain; "未打开会话" says the graph is read-only.
   * @param host - the canvas container.
   * @param text - the mark, or "" to remove it.
   */
  function paintStatus(host: HTMLElement, text: string): void {
    if (!text) {
      if (statusMark && statusMark.parentNode) statusMark.parentNode.removeChild(statusMark);
      return;
    }
    if (!statusMark) {
      statusMark = deps.dom.make("span");
      statusMark.className = "flow-derived";
      statusMark.style.position = "absolute";
      statusMark.style.top = "10px";
      statusMark.style.left = "12px";
      statusMark.style.fontSize = "12px";
      statusMark.style.color = "var(--muted)";
      statusMark.style.pointerEvents = "none";
    }
    statusMark.textContent = text;
    if (statusMark.parentNode !== host) host.appendChild(statusMark);
  }

  /** One 44px square arrow button, disabled at the ends of the list. */
  function arrowButton(glyph: string, label: string, disabled: boolean, onClick: () => void): HTMLButtonElement {
    const btn = domSvc.el("button", {
      attrs: { type: "button", "aria-label": label, title: label },
      style: "min-width:" + HIT_PX + "px;min-height:" + HIT_PX + "px;border-radius:8px;border:1px solid var(--border,#333);background:transparent;color:inherit;font-size:16px;line-height:1;cursor:pointer;flex:none;",
    }, glyph);
    btn.disabled = disabled;
    if (disabled) btn.style.opacity = "0.35";
    deps.dom.on(btn, "click", onClick);
    return btn;
  }

  /**
   * The reporting chain: an ordered list of the agent CARDS.
   *
   * The projection is total: a chain naming a deleted card loses that name and nothing else, and
   * every live card always gets a row. That is what makes a stale stored chain harmless instead of
   * a way to hide a participant. The rows are cards, not conversations, because this is exactly the
   * list `chainToWorkflow` compiles into workflow steps.
   * @param cards - the live agent-card rows.
   * @param activeConv - the storage scope ("" when no conversation is open).
   */
  function chainBox(cards: AgentCardRow[], activeConv: string): HTMLElement {
    const at = deps.services.settingsAgentTools;
    const box = domSvc.el("div", { style: "margin-top:14px;padding-top:10px;border-top:1px solid var(--border,#333);" });
    box.appendChild(domSvc.el("div", { style: "font-size:13px;font-weight:600;" }, "汇报链"));
    const rowsBox = domSvc.el("div", { style: "display:flex;flex-direction:column;margin-top:4px;" });
    box.appendChild(rowsBox);

    function paint(): void {
      domSvc.clear(rowsBox);
      if (!at) return;
      let chain: string[] = [];
      try {
        chain = agentChainIds(at.readAgentChain(activeConv));
      } catch (e) {
        chain = [];
      }
      const ids: string[] = [];
      const byId = new Map<string, AgentCardRow>();
      for (let i = 0; i < cards.length; i++) {
        ids.push(cards[i].id);
        byId.set(cards[i].id, cards[i]);
      }
      const order = orderByChain(chain, ids);
      // Writing the full projection (not just the moved pair) is what adopts the live list into the
      // chain on the first tap, so a never-before-ordered studio persists its current order too.
      function move(index: number, delta: number): void {
        if (!at) return;
        const next = moveInChain(order, index, delta);
        at.writeAgentChain(activeConv, next);
        paint();
      }
      for (let i = 0; i < order.length; i++) {
        const row = byId.get(order[i]);
        if (!row) continue;
        const line = domSvc.el("div", { style: "display:flex;align-items:center;gap:6px;min-height:" + HIT_PX + "px;padding:2px 0;border-bottom:1px solid var(--border,#333);" });
        // The index is its own node: the dictionary matches a whole rendered node, so a number must
        // never sit inside a translated sentence.
        line.appendChild(domSvc.el("span", { style: "width:22px;text-align:right;font-size:12px;color:var(--muted);font-variant-numeric:tabular-nums;flex:none;" }, String(i + 1)));
        line.appendChild(domSvc.el("span", { style: "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;font-size:12.5px;" }, row.model ? row.name + " · " + row.model : row.name));
        if (i === 0) {
          // The supervisor badge. Whole-node text, so the dictionary key is just the two characters.
          line.appendChild(domSvc.el("span", { style: "flex:none;font-size:11px;padding:1px 7px;border-radius:999px;border:1px solid currentColor;opacity:.85;" }, "主管"));
        }
        line.appendChild(arrowButton("↑", "上移", i === 0, function () { move(i, -1); }));
        line.appendChild(arrowButton("↓", "下移", i === order.length - 1, function () { move(i, 1); }));
        rowsBox.appendChild(line);
      }
    }

    paint();
    return box;
  }

  /**
   * The director checkboxes. Kept as its own section because it answers a different question than
   * the chain above — permission to force-take, not order of reporting.
   * @param convs - the live rows.
   */
  function directorBox(convs: ConversationRow[]): HTMLElement | null {
    const at = deps.services.settingsAgentTools;
    if (!at) return null;
    const box = domSvc.el("div", { style: "margin-top:12px;padding-top:10px;border-top:1px solid var(--border,#333);" });
    box.appendChild(domSvc.el("div", { style: "font-size:13px;font-weight:600;" }, "总监"));
    const listBox = domSvc.el("div", { style: "display:flex;flex-direction:column;margin-top:2px;" });
    const badge = domSvc.el("span", { style: "font-size:11px;color:var(--muted);" });
    function paint(): void {
      const n = directorIds(at.readDirectorConvs()).length;
      domSvc.clear(badge);
      if (!n) {
        badge.appendChild(domSvc.text("未设总监"));
        return;
      }
      // The count is its own node. The dictionary matches a whole rendered node, so a translated
      // sentence must not carry the number inside it — otherwise the translation is a regex rule
      // and the source literal is a fragment that no key can ever cover.
      badge.appendChild(domSvc.text("已设置总监："));
      badge.appendChild(domSvc.el("span", { style: "margin-left:4px;font-variant-numeric:tabular-nums;" }, String(n)));
    }
    for (let i = 0; i < convs.length; i++) {
      const c = convs[i];
      // The label is the hit area: 44px tall means the checkbox is tappable with a thumb, and the
      // row still wraps nothing at 375px (name is the only flexible cell).
      const row = domSvc.el("label", { style: "display:flex;align-items:center;gap:8px;font-size:12px;cursor:pointer;min-height:" + HIT_PX + "px;" });
      const input = domSvc.el("input", { attrs: { "data-director": c.convId } });
      input.type = "checkbox";
      input.checked = at.isDirectorConv(c.convId);
      deps.dom.on(input, "change", function () {
        at.writeDirectorConv(c.convId, input.checked);
        paint();
      });
      row.appendChild(input);
      row.appendChild(domSvc.el("span", { style: "flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" }, c.name + (c.charName ? " · " + c.charName : "")));
      listBox.appendChild(row);
    }
    box.appendChild(listBox);
    box.appendChild(badge);
    paint();
    return box;
  }

  /** The live claim table, read-only: claims belong to the agents' own turn, never to a human edit. */
  function claimsBox(): HTMLElement {
    const box = domSvc.el("div", { style: "margin-top:10px;padding-top:10px;border-top:1px solid var(--border,#333);" });
    box.appendChild(domSvc.el("div", { style: "font-size:13px;font-weight:600;margin-bottom:6px;" }, "当前认领"));
    const contract = deps.services.claims;
    let raw: unknown = [];
    if (contract) {
      try {
        raw = contract.create().list();
      } catch (e) {
        raw = [];
      }
    }
    const view = claimRows(raw, 20);
    if (!view.rows.length) {
      box.appendChild(note("无认领"));
      return box;
    }
    for (let i = 0; i < view.rows.length; i++) {
      const row: ClaimRow = view.rows[i];
      // Three whole nodes per row: the scope/agent id is data (never translated), while the
      // takeover marker, the expiry label and the minute unit are dictionary entries on their own.
      // Concatenating them into one string would need a regex rule instead of a key.
      const line = domSvc.el("div", { style: "font-size:12px;padding:3px 0;display:flex;flex-wrap:wrap;gap:4px;align-items:baseline;" });
      line.appendChild(domSvc.el("span", {}, row.scope + " — " + row.convId + (row.agentKey ? "#" + row.agentKey : "")));
      if (row.forced) line.appendChild(domSvc.el("span", {}, "（总监接管）"));
      line.appendChild(domSvc.el("span", {}, "距自动失效"));
      line.appendChild(domSvc.el("span", { style: "font-variant-numeric:tabular-nums;" }, String(row.remainMin)));
      line.appendChild(domSvc.el("span", {}, "分钟"));
      box.appendChild(line);
    }
    if (view.hidden > 0) {
      const more = note("");
      more.appendChild(domSvc.text("未显示的认领："));
      more.appendChild(domSvc.el("span", { style: "margin-left:4px;font-variant-numeric:tabular-nums;" }, String(view.hidden)));
      box.appendChild(more);
    }
    return box;
  }

  /** The canvas block: mount the persistent canvas, hand it data, then its action controls. */
  function renderCanvas(cards: AgentCardRow[], convId: string): void {
    const root = deps.dom.byId("acBody");
    if (!root) return;
    const at = deps.services.settingsAgentTools;
    const graph = currentGraph();
    const chain = agentChainIds(at ? at.readAgentChain(convId) : null);
    const projected = projectAgentGraph({
      cards: cards.map(function (card) { return { id: card.id, name: card.name }; }),
      chain: chain,
      graph: graph,
    });
    // Node sub-line: the card's model, when it has one. A blank model already renders nothing,
    // so the canvas never repeats "跟随会话" on every node.
    const subById = new Map<string, string>();
    for (let i = 0; i < cards.length; i++) {
      if (cards[i].model) subById.set(cards[i].id, cards[i].model);
    }

    const view = ensureCanvas();
    root.appendChild(view.el);

    const footer = domSvc.el("div", { style: "display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:10px;" });

    if (pending) {
      const ask = domSvc.el("div", { style: "display:flex;align-items:center;gap:6px;flex-wrap:wrap;" });
      ask.appendChild(domSvc.el("span", { style: "font-size:12px;color:var(--muted);" }, "把这条连线设成哪一种？"));
      const dataBtn = domSvc.el("button", { class: "ue-btn", attrs: { type: "button" } }, "数据流");
      deps.dom.on(dataBtn, "click", function () {
        const pair = pending;
        pending = null;
        if (pair) addEdge(pair.from, pair.to, "data");
        renderFlowTab();
      });
      ask.appendChild(dataBtn);
      const controlBtn = domSvc.el("button", { class: "ue-btn", attrs: { type: "button" } }, "控制流");
      deps.dom.on(controlBtn, "click", function () {
        const pair = pending;
        pending = null;
        if (pair) addEdge(pair.from, pair.to, "control");
        renderFlowTab();
      });
      ask.appendChild(controlBtn);
      const cancelBtn = domSvc.el("button", { class: "ue-btn-ghost", attrs: { type: "button" } }, "取消");
      deps.dom.on(cancelBtn, "click", function () {
        pending = null;
        renderFlowTab();
      });
      ask.appendChild(cancelBtn);
      footer.appendChild(ask);
    }

    if (selectedEdge) {
      const edge = parseEdgeId(selectedEdge);
      let drawn = false;
      if (edge) {
        for (let i = 0; i < graph.edges.length; i++) {
          const e = graph.edges[i];
          if (e.from === edge.from && e.to === edge.to && e.kind === edge.kind) drawn = true;
        }
      }
      if (edge && drawn) {
        footer.appendChild(domSvc.el(
          "span",
          { style: "font-size:12px;color:var(--muted);" },
          edge.kind === "data" ? "已选中一条数据流连线。" : "已选中一条控制流连线。",
        ));
        const del = domSvc.el("button", { class: "ue-btn", attrs: { type: "button" } }, "删除这条边");
        deps.dom.on(del, "click", function () {
          if (edge) removeEdge(edge);
          selectedEdge = null;
          renderFlowTab();
        });
        footer.appendChild(del);
      } else {
        selectedEdge = null;
      }
    }

    if (graph.edges.length) {
      const clear = domSvc.el("button", { class: "ue-btn-ghost", attrs: { type: "button" } }, "清除全部连线");
      deps.dom.on(clear, "click", function () {
        clearEdges();
        selectedEdge = null;
        renderFlowTab();
      });
      footer.appendChild(clear);
    }

    if (footer.children.length) root.appendChild(footer);

    // The data goes in last: the canvas measures its own content and the holder already exists.
    view.render({
      nodes: positioned(projected, subById),
      edges: projected.edges,
      readonly: !convId,
      onMove: function (id, x, y) { moveNode(id, x, y); },
      onConnect: function (from, to) {
        pending = { from: from, to: to };
        selectedEdge = null;
        renderFlowTab();
      },
      onSelect: function (kind, id) {
        selectedEdge = kind === "edge" ? id : null;
        pending = null;
        renderFlowTab();
      },
    });

    // One short status mark, never a sentence: derived edges say 按汇报链, a missing scope says so.
    paintStatus(view.el, !convId ? "未打开会话" : projected.nodes.length && projected.derived ? "按汇报链" : "");
  }

  function renderFlowTab(): void {
    const root = deps.dom.byId("acBody");
    if (!root) return;
    domSvc.clear(root);
    root.appendChild(paneHead("flow", "编排图", "智能体的执行顺序与数据流向。"));

    const at = deps.services.settingsAgentTools;
    const app = deps.services.app;
    if (!at) {
      root.appendChild(note("设置服务还没加载：等页面启动完成后再打开这个窗口。"));
      return;
    }
    if (!app) {
      root.appendChild(note("聊天引擎还没加载：等页面启动完成后再打开这个窗口。"));
      return;
    }

    let raw: unknown = [];
    try {
      raw = app.listConversations();
    } catch (e) {
      raw = [];
    }
    const convs = conversationRows(raw);
    const convId = activeConvId();

    let cards: AgentCardRow[] = [];
    const cardsApi = deps.services.agentCards;
    if (cardsApi) {
      try {
        cards = agentCardRows(cardsApi.readAgentCards());
      } catch (e) {
        cards = [];
      }
    }
    const canvasReady = !!cardsApi && !!deps.services.agentGraph;

    // Wide screens: canvas first, then the ordered list. Phones skip the canvas and keep the list —
    // the same page, no hidden tab and no width fallback.
    if (deps.win.width() >= CANVAS_MIN_WIDTH) {
      if (canvasReady) renderCanvas(cards, convId);
      else root.appendChild(note("智能体服务还没加载：等页面启动完成后再打开这个窗口。"));
    }

    if (!cards.length) {
      // The wide canvas already draws the same short empty mark; don't repeat it under it.
      if (cardsApi && !(deps.win.width() >= CANVAS_MIN_WIDTH && canvasReady)) root.appendChild(note("还没有智能体卡片"));
    } else {
      root.appendChild(chainBox(cards, convId));
    }

    if (!convs.length) {
      root.appendChild(note("还没有会话"));
    } else {
      const directors = directorBox(convs);
      if (directors) root.appendChild(directors);
    }

    root.appendChild(claimsBox());
  }

  return { renderFlowTab: renderFlowTab };
}
