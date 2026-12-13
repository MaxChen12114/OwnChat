/**
 * The orchestration canvas: an HTML-card renderer for the agent flow graph, with one absolute SVG
 * layer that draws only the edges.
 *
 * Why HTML nodes now (owner's 2026-12-12 visual ruling): the old all-SVG drawing hard-coded dark
 * fills inside a light console and read as a screenshot pasted into the page. Cards are ordinary
 * themed `div`s (background `var(--fill-subtle)`, border `var(--border)`, inherited text colour),
 * so the canvas follows the theme; the `<svg class="flow-edges">` underneath carries only paths,
 * which is the one thing SVG is actually better at.
 *
 * Why no graph library: this file sits inside the licensed surface and the whole job is rectangles,
 * two coloured lines and text — a third-party graph engine would add a licence, a layout model and
 * a second source of truth for coordinates. Here the caller owns `x`/`y`, and {@link autoLayout} is
 * an optional pure helper for the `edges`-empty case.
 *
 * Why the document arrives as a parameter: `test/agent-control-deps-gate.test.mjs` bans `document.*`
 * in every slice module except `deps.ts` — that port exposes the document as `deps.dom.doc`. A
 * component cannot call the resolver itself without reading the page, so the ported document is
 * injected at construction (`FlowCanvasHost`). That is also why `render()` takes only data: the
 * document never changes after construction.
 *
 * Edge semantics (owner's ruling): `data` means A's output is B's input; `control` means B may run
 * only after A finished and no payload is handed over. Both are drawn in their own colour and the
 * legend in the container's corner is generated from the same {@link FLOW_EDGE_COLORS} table, so a
 * colour edit cannot make the legend lie. Each visible 3px path has a transparent 14px twin as its
 * click target.
 * @module services/ui/agent-control/flow-canvas
 */

/** The SVG namespace; every created SVG node needs it. */
const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Node box. Kept above the 120×48 minimum pointer target: a 168×56 box leaves 10px of padding
 * around a 120×48 name area and still fits a four-character name at 13px.
 */
export const FLOW_NODE_WIDTH = 168;
export const FLOW_NODE_HEIGHT = 56;

/** The connection dot's radius; ≥10 keeps it tappable on touch screens. */
export const FLOW_PORT_RADIUS = 10;

/** The canvas viewport height; content taller than this scrolls inside the rounded container. */
const CANVAS_HEIGHT = 320;

/** One agent as the canvas draws it. Coordinates are the caller's business (no layout engine). */
export interface CanvasNode {
  id: string;
  name: string;
  x: number;
  y: number;
  /** Second line under the name — the model this card runs on (data, not an explanation). */
  sub?: string;
  /** True for the head of the reporting chain; draws the lead badge. */
  isLead?: boolean;
}

/** One directed edge. `kind` carries the owner's two semantics. */
export interface CanvasEdge {
  from: string;
  to: string;
  kind: "data" | "control";
}

/** The edge kinds as a named union (derived, so the two declarations cannot drift). */
export type CanvasEdgeKind = CanvasEdge["kind"];

/**
 * Edge colours, one authority for strokes and legend swatches.
 *
 * Sky and amber are chosen for the dark pane: they stay distinguishable for the two most common
 * colour-vision deficiencies (blue vs yellow), unlike red/green.
 */
export const FLOW_EDGE_COLORS: Readonly<Record<CanvasEdgeKind, string>> = {
  data: "#38bdf8",
  control: "#f59e0b",
};

const NODE_BG = "var(--surface-3, #fff)";
const NODE_BORDER = "var(--c-paper-230, var(--border, #3c465c))";
const MUTED_TEXT = "var(--muted, #8b95a7)";
const LEAD_TEXT = "#20242c";
const PORT_FILL = "var(--surface-3, #fff)";
const PREVIEW_STROKE = "var(--muted, #9aa4b2)";

/** The one empty-state mark; a status, not a sentence. */
const EMPTY_TEXT = "还没有智能体卡片";
/** The lead badge label (shared with the reporting-chain badge). */
const LEAD_LABEL = "主管";

/** Legend rows, in render order. Labels are dictionary keys (rendered whole). */
const LEGEND_ROWS: ReadonlyArray<{ kind: CanvasEdgeKind; label: string }> = [
  { kind: "data", label: "数据流" },
  { kind: "control", label: "控制流" },
];

/** A drag starts only after this many pixels, so a click still selects instead of moving. */
const DRAG_THRESHOLD = 3;
const DRAG_THRESHOLD_SQUARED = DRAG_THRESHOLD * DRAG_THRESHOLD;

/** Perpendicular spread between parallel edges (two kinds between the same pair must both show). */
const EDGE_SEPARATION = 22;

/** Visible stroke width; the transparent hit twin is 14px wide. */
const EDGE_STROKE_WIDTH = 3;
const EDGE_HIT_WIDTH = 14;

/** Data handed to `render()`; the document lives in {@link FlowCanvasHost}. */
export interface FlowCanvasInput {
  nodes: readonly CanvasNode[];
  edges: readonly CanvasEdge[];
  /** Called once per completed node drag with the new canvas coordinates. */
  onMove?: (id: string, x: number, y: number) => void;
  /** Called when a connect drag ends on another node; the caller picks the kind and persists it. */
  onConnect?: (from: string, to: string) => void;
  /** Click/selection callback. Edge ids are built by {@link edgeIdOf} (parse with {@link parseEdgeId}). */
  onSelect?: (kind: "node" | "edge", id: string) => void;
  /** True renders a read-only graph: no drag, no connect; selection still works. */
  readonly?: boolean;
}

/** Construction-time dependency: the document the port handed over (`deps.dom.doc`). */
export interface FlowCanvasHost {
  doc: Document;
}

export interface FlowCanvas {
  /** The container `div`; the edge SVG and the node cards live inside it. Caller mounts this node. */
  readonly el: HTMLElement;
  /** Redraws from data. Old nodes/listeners are dropped first, so calling twice cannot stack DOM. */
  render(next: FlowCanvasInput): void;
  /** Removes every listener this instance registered and clears the drawing. */
  dispose(): void;
}

/**
 * Splitting the two inputs keeps `render()` a data-only call: the document is a port, not flow data.
 */
export type FlowCanvasOptions = FlowCanvasInput & FlowCanvasHost;

/** Options for {@link autoLayout}; all optional because the default row is the common case. */
export interface AutoLayoutOptions {
  direction?: "row" | "column";
  /** Gap between neighbouring boxes; default 48. */
  gap?: number;
  originX?: number;
  originY?: number;
}

/** A finite number or the fallback (storage data is not trusted to be sane). */
function finiteOr(value: number, fallback: number): number {
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Replace empty/duplicate ids and non-finite coordinates; keep the first row per id. */
function normalizeNodes(nodes: readonly CanvasNode[]): CanvasNode[] {
  const out: CanvasNode[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    const id = typeof node.id === "string" ? node.id.trim() : "";
    if (!id || seen.has(id)) continue;
    seen.add(id);
    out.push({
      id: id,
      name: typeof node.name === "string" && node.name ? node.name : id,
      sub: typeof node.sub === "string" && node.sub ? node.sub : undefined,
      x: finiteOr(node.x, 0),
      y: finiteOr(node.y, 0),
      isLead: node.isLead === true,
    });
  }
  return out;
}

/** Drop edges that point at nothing, self-loops, unknown kinds and exact duplicates. */
function normalizeEdges(edges: readonly CanvasEdge[], ids: ReadonlySet<string>): CanvasEdge[] {
  const out: CanvasEdge[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < edges.length; i++) {
    const edge = edges[i];
    if (!edge) continue;
    const from = typeof edge.from === "string" ? edge.from.trim() : "";
    const to = typeof edge.to === "string" ? edge.to.trim() : "";
    if (!from || !to || from === to || !ids.has(from) || !ids.has(to)) continue;
    const kind: CanvasEdgeKind = edge.kind === "control" ? "control" : "data";
    const key = edgeIdOf({ from: from, to: to, kind: kind });
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: from, to: to, kind: kind });
  }
  return out;
}

/**
 * The stable identity of one edge, handed to `onSelect` and stored in `data-edge-id`.
 * JSON keeps agent ids with punctuation unambiguous; {@link parseEdgeId} reverses it.
 * @param edge - the edge to name.
 * @returns A string key unique per (from, to, kind).
 */
export function edgeIdOf(edge: CanvasEdge): string {
  return JSON.stringify([edge.from, edge.to, edge.kind]);
}

/**
 * Reverse {@link edgeIdOf}.
 * @param id - the string `onSelect` received.
 * @returns The edge, or null for a malformed id (never throws).
 */
export function parseEdgeId(id: string): CanvasEdge | null {
  let value: unknown;
  try {
    value = JSON.parse(id);
  } catch {
    return null;
  }
  if (!Array.isArray(value) || value.length !== 3) return null;
  const from = value[0];
  const to = value[1];
  const kind = value[2];
  if (typeof from !== "string" || typeof to !== "string") return null;
  if (kind !== "data" && kind !== "control") return null;
  return { from: from, to: to, kind: kind };
}

/**
 * Lay the chain out in reporting order: a row by default, a column on request. Pure — the input
 * array and its objects are never mutated, so a caller can keep using its stored coordinates.
 * @param nodes - chain order (the first one is the lead, per the owner's ruling).
 * @param options - direction, gap and origin; defaults row / 48 / (24, 48).
 * @returns New node records with non-overlapping coordinates.
 */
export function autoLayout(nodes: readonly CanvasNode[], options?: AutoLayoutOptions): CanvasNode[] {
  const direction = options && options.direction === "column" ? "column" : "row";
  const gap = Math.max(0, finiteOr(options && options.gap !== undefined ? options.gap : 48, 48));
  const originX = finiteOr(options && options.originX !== undefined ? options.originX : 24, 24);
  const originY = finiteOr(options && options.originY !== undefined ? options.originY : 48, 48);
  const out: CanvasNode[] = [];
  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    const x = direction === "row" ? originX + i * (FLOW_NODE_WIDTH + gap) : originX;
    const y = direction === "row" ? originY : originY + i * (FLOW_NODE_HEIGHT + gap);
    out.push({ id: node.id, name: node.name, sub: node.sub, x: x, y: y, isLead: node.isLead === true });
  }
  return out;
}

/** One corner of a node box, enough for path geometry. */
interface LiveNode {
  x: number;
  y: number;
}

/** A listener plus how to remove it; `gesture` marks the temporary doc-level pair. */
interface ListenerRecord {
  target: EventTarget;
  type: string;
  handler: (event: MouseEvent) => void;
  gesture: boolean;
}

/** The drag/connect state machine; one gesture at a time. */
interface NodeGesture {
  kind: "node";
  id: string;
  startX: number;
  startY: number;
  baseX: number;
  baseY: number;
  moved: boolean;
}

interface ConnectGesture {
  kind: "connect";
  from: string;
}

type Gesture = NodeGesture | ConnectGesture;

/** One drawn edge: its data, its two paths (visible + hit twin) and its parallel-edge offset. */
interface EdgeView {
  edge: CanvasEdge;
  path: SVGElement;
  hit: SVGElement;
  offset: number;
}

/** Perpendicular offset per edge, spread symmetrically across parallel siblings. */
function edgeOffsets(edges: readonly CanvasEdge[]): number[] {
  const totals = new Map<string, number>();
  for (let i = 0; i < edges.length; i++) {
    const key = edges[i].from + "\u0001" + edges[i].to;
    totals.set(key, (totals.get(key) || 0) + 1);
  }
  const used = new Map<string, number>();
  const out: number[] = [];
  for (let i = 0; i < edges.length; i++) {
    const key = edges[i].from + "\u0001" + edges[i].to;
    const total = totals.get(key) || 1;
    const index = used.get(key) || 0;
    used.set(key, index + 1);
    out.push((index - (total - 1) / 2) * EDGE_SEPARATION);
  }
  return out;
}

/**
 * Anchor on the facing sides, then a quadratic curve so parallel edges separate.
 * Horizontal neighbours use left/right midpoints, vertical ones top/bottom.
 */
function edgePath(a: LiveNode, b: LiveNode, offset: number): string {
  const acx = a.x + FLOW_NODE_WIDTH / 2;
  const acy = a.y + FLOW_NODE_HEIGHT / 2;
  const bcx = b.x + FLOW_NODE_WIDTH / 2;
  const bcy = b.y + FLOW_NODE_HEIGHT / 2;
  const dx = bcx - acx;
  const dy = bcy - acy;
  let x1: number;
  let y1: number;
  let x2: number;
  let y2: number;
  if (Math.abs(dx) >= Math.abs(dy)) {
    if (dx >= 0) {
      x1 = a.x + FLOW_NODE_WIDTH;
      x2 = b.x;
    } else {
      x1 = a.x;
      x2 = b.x + FLOW_NODE_WIDTH;
    }
    y1 = acy;
    y2 = bcy;
  } else {
    if (dy >= 0) {
      y1 = a.y + FLOW_NODE_HEIGHT;
      y2 = b.y;
    } else {
      y1 = a.y;
      y2 = b.y + FLOW_NODE_HEIGHT;
    }
    x1 = acx;
    x2 = bcx;
  }
  const length = Math.hypot(x2 - x1, y2 - y1) || 1;
  const px = -(y2 - y1) / length;
  const py = (x2 - x1) / length;
  const cx = (x1 + x2) / 2 + px * offset * 2;
  const cy = (y1 + y2) / 2 + py * offset * 2;
  return "M" + x1 + " " + y1 + " Q" + cx + " " + cy + " " + x2 + " " + y2;
}

/**
 * Build one canvas over the injected document.
 * @param input - nodes, edges, callbacks and the ported document.
 * @returns The control surface; `el` is the rounded, dot-grid container.
 */
export function createFlowCanvas(input: FlowCanvasOptions): FlowCanvas {
  const doc = input.doc;
  const el = doc.createElement("div");
  el.setAttribute("class", "flow-canvas");
  el.style.position = "relative";
  el.style.boxSizing = "border-box";
  el.style.height = CANVAS_HEIGHT + "px";
  el.style.overflow = "auto";
  el.style.borderRadius = "12px";
  el.style.border = "1px solid " + NODE_BORDER;
  // The dot grid is the container's own paper; nodes/edges paint over it.
  el.style.backgroundImage = "radial-gradient(" + NODE_BORDER + " 1px, transparent 1px)";
  el.style.backgroundSize = "20px 20px";
  // Pointer devices must not start a text selection or a page scroll while dragging a node.
  el.style.touchAction = "none";

  const view = doc.createElementNS(SVG_NS, "svg");
  view.setAttribute("class", "flow-edges");
  view.setAttribute("role", "group");
  view.style.position = "absolute";
  view.style.left = "0";
  view.style.top = "0";
  // A dragged node may briefly leave the content box; paint it instead of clipping at the SVG edge.
  view.style.overflow = "visible";
  el.appendChild(view);

  let current: FlowCanvasInput = input;
  let disposed = false;
  let gesture: Gesture | null = null;
  let preview: SVGElement | null = null;
  const listeners: ListenerRecord[] = [];
  let live = new Map<string, LiveNode>();
  let nodeEls: HTMLElement[] = [];
  let edgeViews: EdgeView[] = [];
  let legendEl: HTMLElement | null = null;
  let emptyEl: HTMLElement | null = null;

  /** Create one SVG element; the tagged constructor keeps every call site in one name. */
  function svg(tag: string): SVGElement {
    return doc.createElementNS(SVG_NS, tag);
  }

  /** Attach a listener and remember it, so render/dispose can unbind without guessing. */
  function bind(target: EventTarget, type: string, handler: (event: MouseEvent) => void, isGesture?: boolean): void {
    target.addEventListener(type, handler);
    listeners.push({ target: target, type: type, handler: handler, gesture: isGesture === true });
  }

  /** Remove every listener whose record matches the gesture flag. */
  function unbind(isGesture: boolean): void {
    for (let i = listeners.length - 1; i >= 0; i--) {
      const record = listeners[i];
      if (record.gesture !== isGesture) continue;
      record.target.removeEventListener(record.type, record.handler);
      listeners.splice(i, 1);
    }
  }

  /** Canvas coordinates from a pointer event; the SVG has no viewBox, so rect+scroll is enough. */
  function canvasPoint(event: MouseEvent): { x: number; y: number } {
    const rect = el.getBoundingClientRect();
    const left = typeof el.scrollLeft === "number" ? el.scrollLeft : 0;
    const top = typeof el.scrollTop === "number" ? el.scrollTop : 0;
    // Absolute children are positioned from the padding box, so the 1px border is not part of it.
    const borderLeft = typeof el.clientLeft === "number" ? el.clientLeft : 0;
    const borderTop = typeof el.clientTop === "number" ? el.clientTop : 0;
    return { x: event.clientX - rect.left - borderLeft + left, y: event.clientY - rect.top - borderTop + top };
  }

  /** The node under a canvas point, excluding the one a connect drag started from. */
  function nodeAt(point: { x: number; y: number }, skipId: string): string | null {
    let hit: string | null = null;
    live.forEach(function (node, id) {
      if (id === skipId) return;
      if (point.x < node.x || point.x > node.x + FLOW_NODE_WIDTH) return;
      if (point.y < node.y || point.y > node.y + FLOW_NODE_HEIGHT) return;
      hit = id;
    });
    return hit;
  }

  /** Move an edge's two paths to the current node boxes. */
  function refreshEdgesOf(id: string): void {
    for (let i = 0; i < edgeViews.length; i++) {
      const item = edgeViews[i];
      if (item.edge.from !== id && item.edge.to !== id) continue;
      const a = live.get(item.edge.from);
      const b = live.get(item.edge.to);
      if (!a || !b) continue;
      const d = edgePath(a, b, item.offset);
      item.path.setAttribute("d", d);
      item.hit.setAttribute("d", d);
    }
  }

  /** Drop the temporary preview line, if any. */
  function removePreview(): void {
    if (!preview) return;
    if (preview.parentNode) preview.parentNode.removeChild(preview);
    preview = null;
  }

  /** Draw/refresh the line that follows the pointer during a connect drag. */
  function updatePreview(fromId: string, point: { x: number; y: number }): void {
    const from = live.get(fromId);
    if (!from) return;
    if (!preview) {
      preview = svg("path");
      preview.setAttribute("data-flow-preview", "1");
      preview.setAttribute("fill", "none");
      preview.setAttribute("stroke", PREVIEW_STROKE);
      preview.setAttribute("stroke-width", "2");
      preview.setAttribute("stroke-dasharray", "6 4");
      preview.setAttribute("pointer-events", "none");
      view.appendChild(preview);
    }
    const x1 = from.x + FLOW_NODE_WIDTH;
    const y1 = from.y + FLOW_NODE_HEIGHT / 2;
    preview.setAttribute("d", "M" + x1 + " " + y1 + " L" + point.x + " " + point.y);
  }

  /** Remove the gesture's document listeners and its preview; no callbacks. */
  function endGesture(): void {
    gesture = null;
    unbind(true);
    removePreview();
  }

  function onGestureMove(event: MouseEvent): void {
    if (!gesture) return;
    if (gesture.kind === "node") {
      const point = canvasPoint(event);
      const dx = point.x - gesture.startX;
      const dy = point.y - gesture.startY;
      if (!gesture.moved && dx * dx + dy * dy >= DRAG_THRESHOLD_SQUARED) gesture.moved = true;
      if (!gesture.moved) return;
      // Integer canvas coordinates keep stored positions readable and comparable.
      const id = gesture.id;
      const x = Math.round(gesture.baseX + dx);
      const y = Math.round(gesture.baseY + dy);
      live.set(id, { x: x, y: y });
      for (let i = 0; i < nodeEls.length; i++) {
        if (nodeEls[i].getAttribute("data-node-id") === id) nodeEls[i].style.transform = "translate(" + x + "px, " + y + "px)";
      }
      refreshEdgesOf(id);
      return;
    }
    updatePreview(gesture.from, canvasPoint(event));
  }

  function onGestureUp(event: MouseEvent): void {
    if (!gesture) return;
    const state = gesture;
    const point = canvasPoint(event);
    endGesture();
    if (state.kind === "node") {
      if (state.moved) {
        const moved = live.get(state.id);
        if (moved && current.onMove) current.onMove(state.id, moved.x, moved.y);
      } else if (current.onSelect) {
        current.onSelect("node", state.id);
      }
      return;
    }
    const target = nodeAt(point, state.from);
    if (target && current.onConnect) current.onConnect(state.from, target);
  }

  function onGestureCancel(): void {
    if (!gesture) return;
    endGesture();
  }

  /** Pointerdown on a node body: start a drag and listen on the document until release. */
  function onNodePointerDown(event: MouseEvent, id: string): void {
    if (disposed || current.readonly) return;
    if (event.button !== 0) return;
    event.preventDefault();
    if (gesture) endGesture();
    const point = canvasPoint(event);
    const base = live.get(id);
    if (!base) return;
    gesture = {
      kind: "node",
      id: id,
      startX: point.x,
      startY: point.y,
      baseX: base.x,
      baseY: base.y,
      moved: false,
    };
    bind(doc, "pointermove", onGestureMove, true);
    bind(doc, "pointerup", onGestureUp, true);
    bind(doc, "pointercancel", onGestureCancel, true);
  }

  /** Pointerdown on the connection dot: drag a preview line to another node. */
  function onPortPointerDown(event: MouseEvent, id: string): void {
    if (disposed || current.readonly) return;
    if (event.button !== 0) return;
    event.preventDefault();
    event.stopPropagation();
    if (gesture) endGesture();
    const point = canvasPoint(event);
    gesture = { kind: "connect", from: id };
    updatePreview(id, point);
    bind(doc, "pointermove", onGestureMove, true);
    bind(doc, "pointerup", onGestureUp, true);
    bind(doc, "pointercancel", onGestureCancel, true);
  }

  /** One HTML card: name + model line, optional lead badge and the connection dot on the right. */
  function drawNode(node: CanvasNode): HTMLElement {
    const card = doc.createElement("div");
    card.setAttribute("class", "flow-node" + (node.isLead ? " is-lead" : ""));
    card.setAttribute("data-node-id", node.id);
    card.style.position = "absolute";
    card.style.left = "0";
    card.style.top = "0";
    card.style.width = FLOW_NODE_WIDTH + "px";
    card.style.height = FLOW_NODE_HEIGHT + "px";
    card.style.boxSizing = "border-box";
    card.style.display = "flex";
    card.style.flexDirection = "column";
    card.style.justifyContent = "center";
    card.style.gap = "2px";
    card.style.padding = "0 14px";
    card.style.borderRadius = "10px";
    card.style.background = NODE_BG;
    card.style.border = node.isLead
      ? "1.5px solid " + FLOW_EDGE_COLORS.control
      : "1px solid " + NODE_BORDER;
    card.style.color = "inherit";
    card.style.boxShadow = "0 1px 2px rgba(0,0,0,.06), 0 4px 12px rgba(0,0,0,.04)";
    card.style.transform = "translate(" + node.x + "px, " + node.y + "px)";
    card.style.cursor = current.readonly ? "default" : "grab";

    const label = doc.createElement("span");
    label.setAttribute("class", "flow-node-name");
    label.textContent = node.name;
    label.style.minWidth = "0";
    label.style.overflow = "hidden";
    label.style.textOverflow = "ellipsis";
    label.style.whiteSpace = "nowrap";
    label.style.fontSize = "13px";
    label.style.lineHeight = "17px";
    // The lead badge is absolutely positioned; keep the name from sliding under it.
    label.style.paddingRight = node.isLead ? "40px" : "0";
    card.appendChild(label);

    if (node.sub) {
      const sub = doc.createElement("span");
      sub.setAttribute("class", "flow-node-sub");
      sub.textContent = node.sub;
      sub.style.minWidth = "0";
      sub.style.overflow = "hidden";
      sub.style.textOverflow = "ellipsis";
      sub.style.whiteSpace = "nowrap";
      sub.style.fontSize = "11px";
      sub.style.lineHeight = "15px";
      sub.style.color = MUTED_TEXT;
      card.appendChild(sub);
    }

    if (node.isLead) {
      const badge = doc.createElement("span");
      badge.setAttribute("class", "flow-node-lead");
      badge.textContent = LEAD_LABEL;
      badge.style.position = "absolute";
      badge.style.top = "6px";
      badge.style.right = "8px";
      badge.style.fontSize = "10px";
      badge.style.lineHeight = "15px";
      badge.style.padding = "0 7px";
      badge.style.borderRadius = "7.5px";
      badge.style.background = FLOW_EDGE_COLORS.control;
      badge.style.color = LEAD_TEXT;
      card.appendChild(badge);
    }

    const port = doc.createElement("span");
    port.setAttribute("class", "flow-port");
    port.setAttribute("data-port-of", node.id);
    port.style.position = "absolute";
    port.style.right = -FLOW_PORT_RADIUS + "px";
    port.style.top = FLOW_NODE_HEIGHT / 2 - FLOW_PORT_RADIUS + "px";
    port.style.width = FLOW_PORT_RADIUS * 2 + "px";
    port.style.height = FLOW_PORT_RADIUS * 2 + "px";
    port.style.borderRadius = "50%";
    port.style.background = PORT_FILL;
    port.style.border = "2px solid " + NODE_BORDER;
    port.style.cursor = current.readonly ? "default" : "crosshair";
    card.appendChild(port);

    if (!current.readonly) {
      bind(card, "pointerdown", function (event) {
        if (event.target === port) return;
        onNodePointerDown(event, node.id);
      });
      bind(port, "pointerdown", function (event) {
        onPortPointerDown(event, node.id);
      });
    } else {
      // Read-only: selection stays available, dragging/connecting is not even registered.
      bind(card, "click", function () {
        if (disposed || !current.onSelect) return;
        current.onSelect("node", node.id);
      });
    }

    return card;
  }

  /** Draw one edge: a 3px visible path plus its transparent 14px click twin. */
  function drawEdge(edge: CanvasEdge, offset: number): void {
    const a = live.get(edge.from);
    const b = live.get(edge.to);
    if (!a || !b) return;
    const id = edgeIdOf(edge);
    const d = edgePath(a, b, offset);

    const path = svg("path");
    path.setAttribute("data-edge-id", id);
    path.setAttribute("data-edge-kind", edge.kind);
    path.setAttribute("d", d);
    path.setAttribute("fill", "none");
    path.setAttribute("stroke", FLOW_EDGE_COLORS[edge.kind]);
    path.setAttribute("stroke-width", String(EDGE_STROKE_WIDTH));
    path.setAttribute("stroke-linecap", "round");
    path.setAttribute("pointer-events", "none");

    const hit = svg("path");
    hit.setAttribute("data-edge-hit-id", id);
    hit.setAttribute("d", d);
    hit.setAttribute("fill", "none");
    hit.setAttribute("stroke", "transparent");
    hit.setAttribute("stroke-width", String(EDGE_HIT_WIDTH));
    hit.setAttribute("pointer-events", "stroke");
    hit.setAttribute("cursor", "pointer");
    bind(hit, "click", function (event) {
      event.stopPropagation();
      if (disposed || !current.onSelect) return;
      current.onSelect("edge", id);
    });

    edgeViews.push({ edge: edge, path: path, hit: hit, offset: offset });
  }

  /** The corner legend: one row, two coloured swatches and their labels, outside the SVG. */
  function drawLegend(): HTMLElement {
    const legend = doc.createElement("div");
    legend.setAttribute("class", "flow-legend");
    legend.style.position = "absolute";
    legend.style.left = "12px";
    legend.style.bottom = "8px";
    legend.style.display = "flex";
    legend.style.alignItems = "center";
    legend.style.gap = "12px";
    legend.style.fontSize = "12px";
    legend.style.lineHeight = "1";
    legend.style.color = MUTED_TEXT;
    legend.style.pointerEvents = "none";
    for (let i = 0; i < LEGEND_ROWS.length; i++) {
      const row = LEGEND_ROWS[i];
      const item = doc.createElement("span");
      item.style.display = "flex";
      item.style.alignItems = "center";
      item.style.gap = "4px";
      const swatch = doc.createElement("span");
      swatch.setAttribute("class", "flow-legend-swatch");
      swatch.setAttribute("data-swatch-kind", row.kind);
      swatch.style.width = "10px";
      swatch.style.height = "10px";
      swatch.style.borderRadius = "2px";
      swatch.style.background = FLOW_EDGE_COLORS[row.kind];
      item.appendChild(swatch);
      const label = doc.createElement("span");
      label.setAttribute("class", "flow-legend-label");
      label.textContent = row.label;
      item.appendChild(label);
      legend.appendChild(item);
    }
    return legend;
  }

  /** Remove the nodes/chrome this file added; the edge SVG is cleared separately. */
  function removeNodeEls(): void {
    for (let i = 0; i < nodeEls.length; i++) {
      if (nodeEls[i].parentNode) nodeEls[i].parentNode.removeChild(nodeEls[i]);
    }
    nodeEls = [];
    if (legendEl && legendEl.parentNode) legendEl.parentNode.removeChild(legendEl);
    legendEl = null;
    if (emptyEl && emptyEl.parentNode) emptyEl.parentNode.removeChild(emptyEl);
    emptyEl = null;
  }

  /** Drawing pass: edges under nodes, then the empty mark / legend, preview last. */
  function draw(): void {
    unbind(false);
    removeNodeEls();
    live = new Map<string, LiveNode>();
    edgeViews = [];
    preview = null;
    while (view.firstChild) view.removeChild(view.firstChild);

    const nodes = normalizeNodes(current.nodes);
    const ids = new Set<string>();
    for (let i = 0; i < nodes.length; i++) ids.add(nodes[i].id);
    const edges = normalizeEdges(current.edges, ids);

    let contentRight = 0;
    let contentBottom = 0;
    for (let i = 0; i < nodes.length; i++) {
      const node = nodes[i];
      live.set(node.id, { x: node.x, y: node.y });
      contentRight = Math.max(contentRight, node.x + FLOW_NODE_WIDTH);
      contentBottom = Math.max(contentBottom, node.y + FLOW_NODE_HEIGHT);
    }

    const width = Math.max(nodes.length ? 360 : 480, contentRight + 40);
    // Reserve 44px under the content; the legend itself lives outside the SVG in the corner.
    const height = Math.max(240, contentBottom + 44);
    view.setAttribute("width", String(width));
    view.setAttribute("height", String(height));

    const offsets = edgeOffsets(edges);
    for (let i = 0; i < edges.length; i++) drawEdge(edges[i], offsets[i]);
    for (let i = 0; i < edgeViews.length; i++) view.appendChild(edgeViews[i].path);
    // Hit twins sit above the visible strokes, so a 3px line is still easy to click.
    for (let i = 0; i < edgeViews.length; i++) view.appendChild(edgeViews[i].hit);

    if (nodes.length === 0) {
      emptyEl = doc.createElement("div");
      emptyEl.setAttribute("class", "flow-empty");
      emptyEl.textContent = EMPTY_TEXT;
      emptyEl.style.position = "absolute";
      emptyEl.style.left = "12px";
      emptyEl.style.top = "10px";
      emptyEl.style.fontSize = "12px";
      emptyEl.style.color = MUTED_TEXT;
      el.appendChild(emptyEl);
    }

    for (let i = 0; i < nodes.length; i++) {
      const card = drawNode(nodes[i]);
      nodeEls.push(card);
      el.appendChild(card);
    }

    legendEl = drawLegend();
    el.appendChild(legendEl);
  }

  // The first draw happens at construction: the caller mounts `el` and expects a populated canvas.
  draw();

  return {
    el: el,
    render: function (next: FlowCanvasInput): void {
      if (disposed) return;
      if (gesture) endGesture();
      current = next;
      draw();
    },
    dispose: function (): void {
      if (disposed) return;
      disposed = true;
      if (gesture) endGesture();
      unbind(false);
      removeNodeEls();
      preview = null;
      while (view.firstChild) view.removeChild(view.firstChild);
      while (el.firstChild) el.removeChild(el.firstChild);
      live.clear();
      edgeViews = [];
    },
  };
}
