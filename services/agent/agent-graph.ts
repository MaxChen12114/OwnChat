/**
 * Agent graph — the desktop canvas's overlay: where each card sits and which edges the owner drew.
 *
 * A card (services/agent/agent-cards.ts) is an IDENTITY; the reporting chain
 * (`cfw_agent_chain_v1`) is the ORDER the phone edits. Neither knows anything about pixels, so the
 * graph view needs one more fact and this module is its only owner:
 *
 *   · `nodes` — per-card canvas coordinates, written when a drag ends;
 *   · `edges` — the drawn connections, each carrying the owner's two semantics (`data` / `control`).
 *
 * Why position lives HERE and not on the card: a card is reusable across conversations, while a
 * node position is a picture of one conversation's arrangement. Putting x/y on the card would make
 * two conversations share a layout, and deleting an edge would have to reach into the card store.
 * The worksheet's `AgentCard.pos` wording predates the split; the chain, the cards and the graph
 * are now three separate authorities and each is stored once.
 *
 * The same three rules as the card store, for the same reasons:
 *   · the port's `read()` returns the RAW localStorage string, so parsing happens here and garbage
 *     degrades to an empty graph instead of throwing while the tab renders;
 *   · duplicates keep the FIRST occurrence — two nodes with one id would fight over one position;
 *   · unknowns are dropped at the edge, not drawn: an edge naming a deleted card, a self-loop and
 *     an unknown `kind` are all defects, and the canvas must never be asked to draw one.
 *
 * The graph is keyed by conversation (`{ [convId]: AgentGraph }`), matching the chain's scope. An
 * empty graph DELETES its conversation entry, so clearing every edge returns storage to the state
 * where the chain fallback applies — there is no stored "empty but present" middle ground.
 * @module services/agent/agent-graph
 */

/** The one storage key. A literal, so the cfw_* registry scan can see it. */
export const AGENT_GRAPH_KEY = "cfw_agent_graph_v1";

/** Bounds: generous for a workflow, tight enough that one conversation cannot bloat localStorage. */
const MAX_CONV_ID_LEN = 120;
const MAX_NODES = 200;
const MAX_EDGES = 400;
const MAX_ID_LEN = 120;
const COORD_LIMIT = 100000;

/** The one edge semantic type; the same union flow-canvas draws and phase 3 compiles. */
export type AgentGraphEdgeKind = "data" | "control";

/** One node position. Coordinates are canvas pixels, rounded to integers on write. */
export interface AgentGraphNode {
  id: string;
  x: number;
  y: number;
}

/** One drawn edge. `kind` is the owner's ruling: data flow or control flow. */
export interface AgentGraphEdge {
  from: string;
  to: string;
  kind: AgentGraphEdgeKind;
}

/** One conversation's overlay. */
export interface AgentGraph {
  nodes: AgentGraphNode[];
  edges: AgentGraphEdge[];
}

/** The ports the page wiring supplies. `read` returns the raw stored string on purpose. */
export interface AgentGraphPorts {
  /** The raw localStorage value (string) or null. */
  read(): unknown;
  /** Persist the JSON text. */
  write(raw: string): void;
}

/** The bound store the console calls. */
export interface AgentGraphApi {
  readonly KEY: string;
  /** The graph stored for one conversation; a total answer (never throws). */
  readAgentGraph(convId: unknown): AgentGraph;
  /** Sanitize and store one conversation's graph; an empty graph removes the entry. */
  writeAgentGraph(convId: unknown, graph: unknown): AgentGraph;
}

/** A projected node: the card plus its stored position (null = never dragged). */
export interface ProjectedGraphNode {
  id: string;
  name: string;
  /** True for the head of the reporting chain. */
  isLead: boolean;
  /** Stored canvas coordinates, or null when the owner has not dragged this card yet. */
  x: number | null;
  y: number | null;
}

/** A projected edge; ids are guaranteed to name projected nodes. */
export interface ProjectedGraphEdge {
  from: string;
  to: string;
  kind: AgentGraphEdgeKind;
}

/** What the pane draws. `derived` says the edges came from the chain, not from storage. */
export interface ProjectedGraph {
  nodes: ProjectedGraphNode[];
  edges: ProjectedGraphEdge[];
  derived: boolean;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** `unknown` → a plain record, or null for anything that is not a non-array object. */
function recOf(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return Object.fromEntries(Object.entries(value));
}

/** A finite coordinate inside the allowed box, or null. */
function coordOf(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const clamped = Math.max(-COORD_LIMIT, Math.min(COORD_LIMIT, value));
  return Math.round(clamped);
}

/**
 * Sanitize one raw graph into the stored shape.
 *
 * Total: rows that cannot be drawn are dropped, so one corrupt entry never takes the canvas down.
 * Node ids keep their first position; edges keep their first (from, to, kind) triple. An unknown
 * `kind` becomes `data` — the canvas's own normalizer already treats it that way, and refusing the
 * edge would silently hide a connection the owner drew.
 * @param raw - one entry from the stored map (or a graph the pane built).
 * @returns The canonical graph (empty arrays when nothing usable remains).
 */
export function sanitizeAgentGraph(raw: unknown): AgentGraph {
  const rec = recOf(raw);
  const graph: AgentGraph = { nodes: [], edges: [] };
  if (!rec) return graph;
  if (Array.isArray(rec.nodes)) {
    const seen = new Set<string>();
    for (let i = 0; i < rec.nodes.length && graph.nodes.length < MAX_NODES; i++) {
      const node = recOf(rec.nodes[i]);
      if (!node) continue;
      const id = textOf(node.id).slice(0, MAX_ID_LEN);
      const x = coordOf(node.x);
      const y = coordOf(node.y);
      if (!id || x === null || y === null || seen.has(id)) continue;
      seen.add(id);
      graph.nodes.push({ id: id, x: x, y: y });
    }
  }
  if (Array.isArray(rec.edges)) {
    const seen = new Set<string>();
    for (let i = 0; i < rec.edges.length && graph.edges.length < MAX_EDGES; i++) {
      const edge = recOf(rec.edges[i]);
      if (!edge) continue;
      const from = textOf(edge.from).slice(0, MAX_ID_LEN);
      const to = textOf(edge.to).slice(0, MAX_ID_LEN);
      const kind: AgentGraphEdgeKind = edge.kind === "control" ? "control" : "data";
      if (!from || !to || from === to) continue;
      const key = edgeKey({ from: from, to: to, kind: kind });
      if (seen.has(key)) continue;
      seen.add(key);
      graph.edges.push({ from: from, to: to, kind: kind });
    }
  }
  return graph;
}

/** Dedupe key inside this module only. The canvas owns the DOM-facing edge identity
 *  (`edgeIdOf` / `parseEdgeId` in flow-canvas.ts); this one never leaves storage. */
function edgeKey(edge: AgentGraphEdge): string {
  return JSON.stringify([edge.from, edge.to, edge.kind]);
}

/**
 * Parse the raw stored value into the per-conversation map.
 *
 * Total by construction: a non-string, bad JSON, a non-object top level and every unusable entry
 * are dropped. Conversation ids are trimmed and capped; duplicate keys keep the first entry.
 * @param raw - the raw localStorage string (NOT a parsed object).
 * @returns A plain map of conversation id → canonical graph (empty when nothing usable).
 */
export function parseAgentGraphs(raw: unknown): Record<string, AgentGraph> {
  const out: Record<string, AgentGraph> = {};
  if (typeof raw !== "string" || !raw) return out;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch (e) {
    return out;
  }
  const map = recOf(parsed);
  if (!map) return out;
  const keys = Object.keys(map);
  for (let i = 0; i < keys.length; i++) {
    const convId = keys[i].trim().slice(0, MAX_CONV_ID_LEN);
    if (!convId || Object.prototype.hasOwnProperty.call(out, convId)) continue;
    out[convId] = sanitizeAgentGraph(map[keys[i]]);
  }
  return out;
}

/** True when there is nothing to draw: no position and no edge. */
export function isAgentGraphEmpty(graph: AgentGraph): boolean {
  return graph.nodes.length === 0 && graph.edges.length === 0;
}

/**
 * Build the store over its ports. Every operation is read → pure → write, so the pane and any
 * future reader always agree about what is stored instead of caching a copy.
 * @param ports - localStorage.
 * @returns The store the console calls.
 */
export function createAgentGraph(ports: AgentGraphPorts): AgentGraphApi {
  function readAll(): Record<string, AgentGraph> {
    try {
      return parseAgentGraphs(ports.read());
    } catch (e) {
      return {};
    }
  }
  function writeAll(map: Record<string, AgentGraph>): void {
    try {
      ports.write(JSON.stringify(map));
    } catch (e) {
      /* quota: this call's result still stands, the next write retries */
    }
  }

  return {
    KEY: AGENT_GRAPH_KEY,
    readAgentGraph: function (convId: unknown): AgentGraph {
      const key = textOf(convId).slice(0, MAX_CONV_ID_LEN);
      if (!key) return { nodes: [], edges: [] };
      const map = readAll();
      return Object.prototype.hasOwnProperty.call(map, key) ? map[key] : { nodes: [], edges: [] };
    },
    writeAgentGraph: function (convId: unknown, graph: unknown): AgentGraph {
      const key = textOf(convId).slice(0, MAX_CONV_ID_LEN);
      const clean = sanitizeAgentGraph(graph);
      if (!key) return clean;
      const map = readAll();
      if (isAgentGraphEmpty(clean)) delete map[key];
      else map[key] = clean;
      writeAll(map);
      return clean;
    },
  };
}

/**
 * Project cards + reporting chain + stored graph into what the canvas draws.
 *
 * Ordering: chain members first (the lead at the head), then every remaining card in the card
 * store's order — the same "total projection" rule the chain pane uses, so a stale chain can
 * reorder rows but never hide a card. A card the chain names by an id that no longer exists is
 * simply not a node; a stored position for such an id is ignored the same way.
 *
 * Edges: stored edges win. When none survive (empty, or all naming deleted cards), the graph falls
 * back to the chain ORDER — consecutive links `chain[i] → chain[i+1]` with kind `data`, matching
 * how phase 3 compiles the chain (each report feeds the next step). `derived: true` tells the pane
 * to say so instead of pretending the owner drew them.
 * @param input - the projected cards, the stored chain, and the stored graph (all `unknown`-safe).
 * @returns Nodes and edges; positions are null until the owner drags a card.
 */
export function projectAgentGraph(input: {
  cards: readonly { id: string; name: string }[];
  chain: readonly unknown[];
  graph: unknown;
}): ProjectedGraph {
  const cards: Array<{ id: string; name: string }> = [];
  const names = new Map<string, string>();
  for (let i = 0; i < input.cards.length; i++) {
    const id = textOf(input.cards[i].id).slice(0, MAX_ID_LEN);
    if (!id || names.has(id)) continue;
    const name = textOf(input.cards[i].name) || id;
    names.set(id, name);
    cards.push({ id: id, name: name });
  }

  const chain: string[] = [];
  for (let i = 0; i < input.chain.length; i++) {
    const id = textOf(input.chain[i]).slice(0, MAX_ID_LEN);
    if (id && names.has(id) && chain.indexOf(id) < 0) chain.push(id);
  }

  const order: string[] = chain.slice();
  for (let i = 0; i < cards.length; i++) if (order.indexOf(cards[i].id) < 0) order.push(cards[i].id);

  const graph = sanitizeAgentGraph(input.graph);
  const positions = new Map<string, AgentGraphNode>();
  for (let i = 0; i < graph.nodes.length; i++) {
    const node = graph.nodes[i];
    if (names.has(node.id)) positions.set(node.id, node);
  }

  const nodes: ProjectedGraphNode[] = [];
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    const pos = positions.get(id);
    nodes.push({
      id: id,
      name: names.get(id) || id,
      isLead: chain.length > 0 && chain[0] === id,
      x: pos ? pos.x : null,
      y: pos ? pos.y : null,
    });
  }

  const edges: ProjectedGraphEdge[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < graph.edges.length; i++) {
    const edge = graph.edges[i];
    if (edge.from === edge.to || !names.has(edge.from) || !names.has(edge.to)) continue;
    const key = edgeKey(edge);
    if (seen.has(key)) continue;
    seen.add(key);
    edges.push({ from: edge.from, to: edge.to, kind: edge.kind });
  }
  if (edges.length) return { nodes: nodes, edges: edges, derived: false };

  // Fallback is the CHAIN's order, nothing wider: cards outside the chain stay unconnected nodes
  // until the owner either adds them to the chain or draws an edge. One chain member alone makes
  // no link, so `derived` stays false and the pane draws floating cards.
  const derived: ProjectedGraphEdge[] = [];
  for (let i = 0; i < chain.length - 1; i++) {
    derived.push({ from: chain[i], to: chain[i + 1], kind: "data" });
  }
  return { nodes: nodes, edges: derived, derived: derived.length > 0 };
}
