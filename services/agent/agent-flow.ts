/**
 * Agent flow: turn a reporting chain or a drawn edge graph into a workflow pack, and run it.
 *
 * Owner's ruling (2026-12-10): the ordered list is a REPORTING CHAIN, not an execution order.
 * Index 0 is the supervisor; everybody else reports to it, and it summarises them at the end.
 * This module is the one place that translation lives:
 *
 *   chain = [lead, a, b]  →  steps = [a, b, lead]  →  outputs = [lead]
 *
 * Why the supervisor is last, not first: a workflow step can only reference steps that already
 * ran (`{{name}}` forward references are rejected by services/agent/workflow-schema.ts). The
 * supervisor's entire input is "what the others produced", so it has to sit after them. Writing
 * it first and hoping the runner resolves forward refs would either be rejected or silently see
 * empty strings — the exact bug this file exists to prevent.
 *
 * Each non-supervisor chain step sees the topic plus every report produced BEFORE it, so a later
 * worker can build on earlier findings without re-reading the whole chain. The supervisor sees all
 * of them plus the topic. A one-agent chain (supervisor only) is just one step over the topic.
 *
 * Two modes, one step constructor (2026-12-11 owner ruling):
 *   · CHAIN mode — no usable edges (none drawn, or every drawn edge names a deleted card): the
 *     reporting chain above, unchanged.
 *   · GRAPH mode — the conversation's stored edges whose BOTH ends are still existing cards form
 *     a DAG. The graph is the authority: participants are exactly the cards on surviving edges
 *     (an isolated card is a sketch, not a step; a charted card outside the chain still runs).
 *     Execution order is a Kahn topological sort; among ready steps the tie-break is the card's
 *     position in the reporting chain, then its position in the card store. Each step's input is
 *     the topic plus every report arriving over a `data` edge, ordered by the source's position
 *     in the topological order. A `control` edge only orders the two steps — its source's text
 *     never enters the target's prompt. A cycle is refused with the ids on it; nothing is
 *     silently dropped or truncated. The final answer comes from the sinks (outdegree 0, control
 *     edges included): one sink means its text IS the answer; several sinks are concatenated in
 *     topological order under their own card titles — no invented "synthesis supervisor" step.
 *
 * Capability and scope are prompt material, not runner fields:
 *   · the schema's prompt step knows `text` (plus the optional `model`/`agent` metadata this
 *     compiler emits); there is no per-step tool allowlist to fill in. Inventing a `tools` field
 *     here would be ignored by the validator and the runner — a silent no-op. The capability list
 *     therefore rides the prompt as one explicit "可用工具" line, and the compiled pack validates
 *     against the schema unchanged.
 *   · scope.paths / scope.topics / scope.note are joined into one line, not a policy engine. The
 *     card's own prompt follows as a block when present.
 *
 * Model precedence is deliberately split:
 *   · compile time: a non-empty card.model becomes `step.model`; an empty one emits no field at all
 *     (the "follow the global chain" case is the ABSENCE of an override).
 *   · run time: the host resolves the per-agent chain through the existing `resolveAgentModel`
 *     (supplied as a port), so this file does not re-implement precedence.
 *
 * The module has three layers on purpose: {@link chainToWorkflow} and the internal graph compiler
 * are pure (no globals except the schema's two exported constants and the emit-bridged graph
 * sanitizer), {@link compileAgentFlow} picks the mode, and {@link createAgentFlow} is the tool shell
 * the registry calls. Keeping them together means the compile rule and the run path can never
 * disagree about what a step means.
 *
 * @module services/agent/agent-flow
 */

/** The only card fields this compiler reads. The stored AgentCard is a superset. */
export interface AgentCardLike {
  id: string;
  name?: string;
  /** "" / absent = run on the conversation chain (resolveAgentModel). */
  model?: string;
  /** Tool-name whitelist; rendered into the prompt as the allowed-tool line. */
  capability?: readonly string[];
  scope?: {
    paths?: readonly string[];
    topics?: readonly string[];
    note?: string;
  };
  /** The agent's own system prompt. */
  prompt?: string;
}

export interface ChainToWorkflowInput {
  /** Agent ids, supervisor first. */
  chain: readonly string[];
  /** The card store snapshot, looked up by id. */
  cards: readonly AgentCardLike[];
  /** The one task the whole chain works on. */
  topic: string;
  /** Workflow name, 1-100 chars (the schema's own bound). */
  flowName: string;
}

/** The pack-or-error verdict both compilers return. */
export type WorkflowPackResult =
  | { ok: true; pack: unknown }
  | { ok: false; error: string };

export type ChainToWorkflowResult = WorkflowPackResult;

/** One edge as the graph store holds it; this compiler only needs the two ends and the kind. */
export interface AgentFlowEdge {
  from: string;
  to: string;
  kind: "data" | "control";
}

/** Everything the mode picker needs; `edges` is the raw stored edge list (unknown-safe). */
export interface CompileAgentFlowInput {
  /** Reporting chain: the whole program in chain mode, only a tie-break in graph mode. */
  chain: readonly string[];
  /** The conversation's stored edges. Absent/empty = chain mode. */
  edges?: readonly unknown[];
  /** The card store snapshot, looked up by id. */
  cards: readonly AgentCardLike[];
  /** The one task the whole flow works on. */
  topic: string;
}

export type CompileAgentFlowResult =
  | { ok: true; mode: "chain" | "graph"; pack: unknown }
  | { ok: false; error: string };

/**
 * The schema exports these two facts, and the emitter bridges them on globalThis. Declared rather
 * than imported: services/* products are classic IIFEs here (the emit channel carries import-free
 * sources), so a value import would ship an `import` statement into the browser script.
 */
declare const MAX_STEPS: typeof import("./workflow-schema").MAX_STEPS;
declare const STEP_ID_RE: typeof import("./workflow-schema").STEP_ID_RE;

/**
 * The graph store's one sanitizer, bridged on globalThis by the agent-graph product. The graph
 * object must arrive canonical (node ids trimmed, self-loops/unknown kinds dropped) before this
 * compiler reads its edges; copying those rules here would be a second parser. Called at run time,
 * and a missing bridge degrades to "no graph" (chain mode) rather than a crash.
 */
declare const sanitizeAgentGraph: typeof import("./agent-graph").sanitizeAgentGraph;

/** `unknown` -> plain record. Never throws; non-objects read as an empty record. */
function recOf(value: unknown): Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return {};
  return Object.fromEntries(Object.entries(value));
}

/** A trimmed string or "". */
function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

function hasOwn(record: Record<string, unknown>, key: string): boolean {
  return Object.prototype.hasOwnProperty.call(record, key);
}

/** Index the cards by id, first occurrence wins (the store already dedupes). */
function indexCards(cards: readonly AgentCardLike[]): Record<string, AgentCardLike> {
  const out: Record<string, AgentCardLike> = {};
  for (let i = 0; i < cards.length; i++) {
    const card = cards[i];
    if (!card || typeof card.id !== "string" || !card.id) continue;
    if (!out[card.id]) out[card.id] = card;
  }
  return out;
}

/** A card's display name: its `name`, else its id. */
function cardName(id: string, byId: Record<string, AgentCardLike>): string {
  const card = byId[id];
  return card ? textOf(card.name) || card.id : id;
}

/** One card's identity / scope / capability / prompt block, above the task text. */
function cardBlock(card: AgentCardLike): string {
  const lines: string[] = [];
  const name = textOf(card.name) || card.id;
  lines.push("【智能体】" + name + "（" + card.id + "）");

  const scope = card.scope;
  if (scope) {
    const bits: string[] = [];
    if (Array.isArray(scope.paths) && scope.paths.length) bits.push("路径：" + scope.paths.join("、"));
    if (Array.isArray(scope.topics) && scope.topics.length) bits.push("话题：" + scope.topics.join("、"));
    const note = textOf(scope.note);
    if (note) bits.push("说明：" + note);
    if (bits.length) lines.push("【负责范围】" + bits.join("；"));
  }

  // The capability whitelist is instruction, not enforcement: a prompt step makes ONE model call
  // and the workflow runner does not execute tool calls from its reply. Saying which tools the
  // agent may use keeps it inside the card's remit; pretending the step has a tool allowlist would
  // be a field the runner never reads.
  if (Array.isArray(card.capability) && card.capability.length) {
    lines.push("【可用工具】" + card.capability.join("、"));
  }

  const ownPrompt = textOf(card.prompt);
  if (ownPrompt) {
    lines.push("【系统提示】");
    lines.push(ownPrompt);
  }
  return lines.join("\n");
}

/** The "N 的汇报 / {{id}}" block for reports a step receives, in the caller's order. */
function reportsBlock(ids: readonly string[], byId: Record<string, AgentCardLike>): string {
  if (!ids.length) return "";
  const lines: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    lines.push("【" + cardName(id, byId) + " 的汇报】");
    lines.push("{{" + id + "}}");
  }
  return lines.join("\n");
}

/** What one step carries. Both modes feed this; only the data sources / heading / task differ. */
interface StepSpec {
  card: AgentCardLike;
  /** Report ids this step receives, already in the order they should appear. */
  dataSources: readonly string[];
  /** Section heading above the report block (chain: 此前汇报 / 下属汇报; graph: 上游汇报). */
  heading: string;
  /** Lines under 【你的任务】. */
  task: readonly string[];
}

/**
 * THE step constructor. Chain and graph mode both call it, so step id / agent / model / prompt
 * assembly has exactly one implementation — a second copy is how the two modes would drift.
 */
function buildStep(spec: StepSpec, byId: Record<string, AgentCardLike>): Record<string, unknown> {
  const lines: string[] = [cardBlock(spec.card), "", "【原始话题】", "{{topic}}"];
  const block = reportsBlock(spec.dataSources, byId);
  if (block) {
    lines.push("");
    lines.push(spec.heading);
    lines.push(block);
  }
  lines.push("");
  lines.push("【你的任务】");
  for (let i = 0; i < spec.task.length; i++) lines.push(spec.task[i]);

  const step: Record<string, unknown> = {
    type: "prompt",
    id: spec.card.id,
    // Same value as id, carried separately because the host reads it as "which card". Hand-written
    // packs may omit it; this compiler always knows the card.
    agent: spec.card.id,
    text: lines.join("\n"),
  };
  // Empty card.model = no field at all. The run-time host then follows the conversation chain,
  // which is the only place that precedence is decided.
  const model = textOf(spec.card.model);
  if (model) step.model = model;
  return step;
}

/**
 * Compile a reporting chain into a workflow pack.
 *
 * Order is `chain[1..n]` then `chain[0]` (supervisor last). Every worker's input is the topic plus
 * the reports before it; the supervisor's input is the topic plus every report. The step id is the
 * agent id, which is also what `{{id}}` references — so the chain ids must satisfy the schema's
 * STEP_ID_RE. A deleted card, a duplicate id and an empty chain all fail loudly; silently skipping
 * a missing member would change who the supervisor is summarising without telling anyone.
 *
 * @returns `{ ok: true, pack }` on success; `{ ok: false, error }` with a Chinese sentence.
 */
export function chainToWorkflow(input: ChainToWorkflowInput): ChainToWorkflowResult {
  const flowName = textOf(input.flowName);
  if (!flowName) return { ok: false, error: "编排名（flowName）不能为空" };
  if (flowName.length > 100) return { ok: false, error: "编排名（flowName）不能超过 100 字" };
  const topic = textOf(input.topic);
  if (!topic) return { ok: false, error: "话题（topic）不能为空" };

  const rawChain = Array.isArray(input.chain) ? input.chain : [];
  const chain: string[] = [];
  for (let i = 0; i < rawChain.length; i++) {
    const id = textOf(rawChain[i]);
    if (!id) continue;
    if (chain.indexOf(id) >= 0) return { ok: false, error: "汇报链里有重复的智能体：" + id };
    chain.push(id);
  }
  if (!chain.length) return { ok: false, error: "汇报链为空：先给这个会话配一条汇报链（第 0 个是主管）" };
  if (chain.length > MAX_STEPS) {
    return { ok: false, error: "汇报链有 " + chain.length + " 个智能体，超过工作流上限 " + MAX_STEPS + " 步" };
  }

  const byId = indexCards(input.cards);
  for (let i = 0; i < chain.length; i++) {
    const id = chain[i];
    if (!STEP_ID_RE.test(id)) {
      return { ok: false, error: "智能体 id 不能用作步骤名（只允许 1-40 位字母/数字/下划线/短横线）：" + id };
    }
    if (!byId[id]) {
      return {
        ok: false,
        error:
          "汇报链里的智能体不存在或已删除：" + id +
          "（汇报链排的是「工作室协作」里的智能体卡片；旧版本存过会话 id，重新排一次即可覆盖）",
      };
    }
  }

  const supervisorId = chain[0];
  const workerIds = chain.slice(1);
  // Execution order: everyone reports first, the supervisor summarises last.
  const order = workerIds.concat([supervisorId]);

  const steps: Record<string, unknown>[] = [];
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    const isSupervisor = i === order.length - 1;
    const prior = order.slice(0, i);
    if (isSupervisor) {
      steps.push(buildStep({
        card: byId[supervisorId],
        dataSources: prior,
        heading: "【下属汇报】",
        task: prior.length
          ? ["你是主管。汇总以上所有汇报：合并重复、指出冲突、给出最终结论。只输出汇总结果。"]
          // Only the supervisor is in the chain: there is nothing to summarise, just answer.
          : ["你就这个话题给出最终结论。"],
      }, byId));
    } else {
      steps.push(buildStep({
        card: byId[id],
        dataSources: prior,
        heading: "【此前汇报】",
        task: ["就这个话题完成你负责的部分，只输出你的结论（不要复述原始话题）；主管会汇总所有人的汇报。"],
      }, byId));
    }
  }

  const pack: Record<string, unknown> = {
    name: flowName,
    version: 1,
    inputs: ["topic"],
    steps: steps,
    outputs: [supervisorId],
  };
  return { ok: true, pack: pack };
}

/**
 * Keep the edges that can still be drawn: both ends must name a current card. Self-loops, empty
 * ids and duplicates are dropped here too (the store's sanitizer already removes them when the
 * graph came through localStorage; this keeps the compiler total over hand-built input as well).
 * These are compiler semantics — "a deleted card's edge is not an execution instruction" — not a
 * second copy of the graph store's parser.
 */
function liveEdges(edges: readonly unknown[], byId: Record<string, AgentCardLike>): AgentFlowEdge[] {
  const out: AgentFlowEdge[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < edges.length; i++) {
    const edge = recOf(edges[i]);
    const from = textOf(edge.from);
    const to = textOf(edge.to);
    if (!from || !to || from === to) continue;
    if (!byId[from] || !byId[to]) continue;
    const kind: "data" | "control" = edge.kind === "control" ? "control" : "data";
    const key = from + "\n" + to + "\n" + kind;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ from: from, to: to, kind: kind });
  }
  return out;
}

/**
 * Ids that lie on at least one cycle of `next` (the participants' adjacency).
 *
 * Plain DFS with an on-stack mark: a back edge to a node still on the stack closes a cycle, and
 * every stack frame from that node up sits on it. Running the search from every unvisited node
 * finds cycles in all components, so a two-cycle in one corner cannot hide behind another.
 */
function cycleMembers(
  ids: readonly string[],
  next: Record<string, string[]>,
  compare: (a: string, b: string) => number
): string[] {
  const state: Record<string, number> = {};
  const stack: string[] = [];
  const found: Record<string, boolean> = {};
  function visit(id: string): void {
    state[id] = 1;
    stack.push(id);
    const targets = next[id] || [];
    for (let i = 0; i < targets.length; i++) {
      const to = targets[i];
      if (state[to] === 1) {
        const at = stack.lastIndexOf(to);
        for (let j = at; j >= 0 && j < stack.length; j++) found[stack[j]] = true;
      } else if (!state[to]) {
        visit(to);
      }
    }
    stack.pop();
    state[id] = 2;
  }
  for (let i = 0; i < ids.length; i++) if (!state[ids[i]]) visit(ids[i]);
  return Object.keys(found).sort(compare);
}

/**
 * Compile the surviving edges into a DAG workflow pack.
 *
 * Callers pass edges that already survived {@link liveEdges}; participants, order, per-step inputs
 * and sinks all derive from that edge set alone. `chain` is used ONLY for the deterministic
 * tie-break among simultaneously-ready steps (its position first, then the card store's order), so
 * two identical graphs never compile to two different executions.
 */
function graphToWorkflow(input: {
  edges: readonly AgentFlowEdge[];
  chain: readonly string[];
  cards: readonly AgentCardLike[];
  topic: string;
  flowName: string;
}): WorkflowPackResult {
  const flowName = textOf(input.flowName);
  if (!flowName) return { ok: false, error: "编排名（flowName）不能为空" };
  if (flowName.length > 100) return { ok: false, error: "编排名（flowName）不能超过 100 字" };
  const topic = textOf(input.topic);
  if (!topic) return { ok: false, error: "话题（topic）不能为空" };

  const byId = indexCards(input.cards);

  // Participants: endpoints of surviving edges. An isolated card is a sketch on the canvas, not a
  // step; a card outside the reporting chain still participates because the graph is the authority.
  const participants: string[] = [];
  const inGraph: Record<string, boolean> = {};
  for (let i = 0; i < input.edges.length; i++) {
    const edge = input.edges[i];
    if (!inGraph[edge.from]) {
      inGraph[edge.from] = true;
      participants.push(edge.from);
    }
    if (!inGraph[edge.to]) {
      inGraph[edge.to] = true;
      participants.push(edge.to);
    }
  }
  if (participants.length > MAX_STEPS) {
    return {
      ok: false,
      error: "编排图有 " + participants.length + " 个参与执行的智能体，超过工作流上限 " + MAX_STEPS + " 步",
    };
  }
  for (let i = 0; i < participants.length; i++) {
    const id = participants[i];
    if (!STEP_ID_RE.test(id)) {
      return { ok: false, error: "智能体 id 不能用作步骤名（只允许 1-40 位字母/数字/下划线/短横线）：" + id };
    }
  }

  // Deterministic tie-break: reporting-chain position first, then card-store position, then id.
  const chainAt: Record<string, number> = {};
  for (let i = 0; i < input.chain.length; i++) {
    const id = textOf(input.chain[i]);
    if (id && !hasOwn(chainAt, id)) chainAt[id] = i;
  }
  const cardAt: Record<string, number> = {};
  for (let i = 0; i < input.cards.length; i++) {
    const id = textOf(input.cards[i] && input.cards[i].id);
    if (id && !hasOwn(cardAt, id)) cardAt[id] = i;
  }
  function compare(a: string, b: string): number {
    const ca = hasOwn(chainAt, a) ? chainAt[a] : Number.MAX_SAFE_INTEGER;
    const cb = hasOwn(chainAt, b) ? chainAt[b] : Number.MAX_SAFE_INTEGER;
    if (ca !== cb) return ca < cb ? -1 : 1;
    const pa = hasOwn(cardAt, a) ? cardAt[a] : Number.MAX_SAFE_INTEGER;
    const pb = hasOwn(cardAt, b) ? cardAt[b] : Number.MAX_SAFE_INTEGER;
    if (pa !== pb) return pa < pb ? -1 : 1;
    if (a === b) return 0;
    return a < b ? -1 : 1;
  }

  // Kahn: indegree counts both kinds — a control edge constrains order exactly like a data edge.
  const indeg: Record<string, number> = {};
  const next: Record<string, string[]> = {};
  for (let i = 0; i < participants.length; i++) {
    indeg[participants[i]] = 0;
    next[participants[i]] = [];
  }
  for (let i = 0; i < input.edges.length; i++) {
    const edge = input.edges[i];
    indeg[edge.to] += 1;
    next[edge.from].push(edge.to);
  }

  const ready: string[] = [];
  for (let i = 0; i < participants.length; i++) {
    const id = participants[i];
    if (indeg[id] === 0) ready.push(id);
  }
  ready.sort(compare);

  const order: string[] = [];
  while (ready.length) {
    const id = ready.shift();
    order.push(id);
    const targets = next[id] || [];
    for (let i = 0; i < targets.length; i++) {
      const to = targets[i];
      indeg[to] -= 1;
      if (indeg[to] === 0) ready.push(to);
    }
    ready.sort(compare);
  }

  if (order.length < participants.length) {
    // The ids actually on a cycle, not everything blocked behind one. The residual set is the
    // fallback if the search finds nothing, so the error always names who is stuck.
    const stuck: string[] = [];
    for (let i = 0; i < participants.length; i++) {
      if (order.indexOf(participants[i]) < 0) stuck.push(participants[i]);
    }
    const members = cycleMembers(participants, next, compare);
    const listed = (members.length ? members : stuck.sort(compare)).join("、");
    return { ok: false, error: "编排图里有环，无法确定执行顺序；环上的智能体：" + listed };
  }

  const topoAt: Record<string, number> = {};
  for (let i = 0; i < order.length; i++) topoAt[order[i]] = i;

  // Only `data` in-edges deliver text. Sources are ordered by their own topological position so
  // the prompt is stable regardless of the order the owner happened to draw the edges.
  const dataIn: Record<string, string[]> = {};
  for (let i = 0; i < input.edges.length; i++) {
    const edge = input.edges[i];
    if (edge.kind !== "data") continue;
    if (!dataIn[edge.to]) dataIn[edge.to] = [];
    dataIn[edge.to].push(edge.from);
  }
  for (let i = 0; i < order.length; i++) {
    const sources = dataIn[order[i]];
    if (sources) sources.sort(function (a, b) { return topoAt[a] - topoAt[b]; });
  }

  const terminals: string[] = [];
  const steps: Record<string, unknown>[] = [];
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    const isTerminal = next[id].length === 0;
    if (isTerminal) terminals.push(id);
    const sources = dataIn[id] || [];
    let task: string[];
    if (isTerminal && sources.length) {
      task = ["汇总以上上游汇报，给出本次编排的最终结论；只输出结论本身。"];
    } else if (isTerminal) {
      task = ["完成你负责的部分并给出最终结论，只输出结论本身；你的产出会作为本次编排的最终结果。"];
    } else {
      task = ["完成你负责的部分，只输出你的结论（不要复述原始话题）。"];
    }
    steps.push(buildStep({
      card: byId[id],
      dataSources: sources,
      heading: "【上游汇报】",
      task: task,
    }, byId));
  }

  const pack: Record<string, unknown> = {
    name: flowName,
    version: 1,
    inputs: ["topic"],
    steps: steps,
    outputs: terminals,
  };
  return { ok: true, pack: pack };
}

/**
 * Pick the mode and compile.
 *
 * The trigger is the surviving edge set, not the mere presence of a graph object: a graph whose
 * every edge names a deleted card carries no execution instruction, so it falls back to the
 * reporting chain — the same answer the owner would get after deleting those edges by hand.
 */
export function compileAgentFlow(input: CompileAgentFlowInput): CompileAgentFlowResult {
  const topic = textOf(input.topic);
  const byId = indexCards(input.cards);
  const rawEdges = Array.isArray(input.edges) ? input.edges : [];
  const edges = liveEdges(rawEdges, byId);

  if (!edges.length) {
    const chainResult = chainToWorkflow({
      chain: input.chain,
      cards: input.cards,
      topic: topic,
      // The workflow name is trace metadata; the topic is the best short label there is.
      flowName: "汇报链：" + topic.slice(0, 40),
    });
    const rec = recOf(chainResult);
    if (rec.ok !== true) return { ok: false, error: textOf(rec.error) || "汇报链编译失败" };
    return { ok: true, mode: "chain", pack: rec.pack };
  }

  const graphResult = graphToWorkflow({
    edges: edges,
    chain: input.chain,
    cards: input.cards,
    topic: topic,
    flowName: "编排图：" + topic.slice(0, 40),
  });
  const rec = recOf(graphResult);
  if (rec.ok !== true) return { ok: false, error: textOf(rec.error) || "编排图编译失败" };
  return { ok: true, mode: "graph", pack: rec.pack };
}

/** What the workflow runner exposes to this shell; only `runWorkflow` is called. */
export interface AgentFlowPorts {
  /** The stored cards (the agentCardsSvc read, already parsed). */
  cards(): readonly AgentCardLike[];
  /** The reporting chain for one conversation; "" has no chain. */
  chain(convId: string): readonly string[];
  /**
   * One conversation's stored graph (the agentGraphSvc read), or null when the graph store is not
   * mounted. Called per run: the store can mount after this shell.
   */
  readGraph?(convId: string): unknown;
  /** The workflowRunner contract, or null before its wiring loads. */
  runner(): unknown;
  /** The conversation on screen, used when the caller omits convId. */
  activeConvId?(): string;
  /**
   * Resolve the per-agent model chain for a card whose own `model` is empty. The wiring supplies
   * this by calling the existing `resolveAgentModel`; returning "" means "use the host's default".
   */
  resolveModel?(agentId: string, convId: string): string;
}

export interface AgentFlowApi {
  /** Register `run_agent_flow` on a tool registry (the agent registry calls this once per turn). */
  defineTools(registry: unknown): void;
  /** The tool body, exposed for tests and for a future direct caller. */
  runFlow(args: unknown, context: unknown): Promise<string>;
}

const FLOW_TOOL_NAME = "run_agent_flow";

/** The registry shape this shell needs. */
function isRegistry(value: unknown): value is { define(def: unknown): unknown } {
  return typeof recOf(value).define === "function";
}

/** The final text out of a host model reply: a string, `{content}`, or `{text}`. */
function contentText(value: unknown): string {
  if (typeof value === "string") return value;
  const rec = recOf(value);
  const content = rec.content;
  if (typeof content === "string") return content;
  const text = rec.text;
  if (typeof text === "string") return text;
  return value == null ? "" : String(value);
}

/** Render the runner's per-step records as "N 字" lines. */
function stepLines(records: readonly unknown[], byId: Record<string, AgentCardLike>): string[] {
  const lines: string[] = [];
  for (let i = 0; i < records.length; i++) {
    const rec = recOf(records[i]);
    const id = textOf(rec.id);
    const payload = typeof rec.text === "string" ? rec.text : (typeof rec.result === "string" ? rec.result : "");
    lines.push(i + 1 + ". " + cardName(id, byId) + "（" + id + "）：" + payload.length + " 字");
  }
  return lines;
}

/** "A（a） → B（b）" — the execution order the summary reports. */
function orderText(order: readonly string[], byId: Record<string, AgentCardLike>): string {
  const parts: string[] = [];
  for (let i = 0; i < order.length; i++) {
    const id = order[i];
    parts.push(cardName(id, byId) + "（" + id + "）");
  }
  return parts.join(" → ");
}

/** One Chinese label per runner stop reason. Unknown values pass through verbatim. */
function stopText(reason: string): string {
  if (reason === "invalid") return "工作流校验失败";
  if (reason === "missing_input") return "缺少输入";
  if (reason === "host_missing") return "宿主缺少能力";
  if (reason === "missing_var") return "变量缺失";
  if (reason === "missing_output") return "输出缺失";
  if (reason === "timeout") return "超时";
  if (reason === "aborted") return "已中止";
  if (reason === "loop_limit") return "循环次数超限";
  if (reason === "bad_jump" || reason === "bad_step" || reason === "error") return "执行错误";
  return reason || "未知原因";
}

/** Flatten the schema/runner error list into one sentence. */
function errorsText(errors: unknown): string {
  const list = Array.isArray(errors) ? errors : [];
  const parts: string[] = [];
  for (let i = 0; i < list.length; i++) {
    const rec = recOf(list[i]);
    const message = textOf(rec.message) || textOf(rec.code);
    if (message) parts.push(message);
  }
  return parts.join("；");
}

/** The pack's declared outputs (the supervisor in chain mode, the sinks in graph mode). */
function packOutputIds(pack: unknown): string[] {
  const outputs = recOf(pack).outputs;
  if (!Array.isArray(outputs)) return [];
  const ids: string[] = [];
  for (let i = 0; i < outputs.length; i++) {
    const id = textOf(outputs[i]);
    if (id) ids.push(id);
  }
  return ids;
}

/** The compiled pack's step ids in execution order. */
function packStepIds(pack: unknown): string[] {
  const steps = recOf(pack).steps;
  if (!Array.isArray(steps)) return [];
  const ids: string[] = [];
  for (let i = 0; i < steps.length; i++) {
    const id = textOf(recOf(steps[i]).id);
    if (id) ids.push(id);
  }
  return ids;
}

/**
 * Build the tool shell over its live ports. Every port is a getter-style function called per run:
 * the card store, the chain map, the graph store, the model resolver and the workflow runner can
 * all mount after this script, and a snapshot would freeze the absent state for the whole session.
 */
export function createAgentFlow(ports: AgentFlowPorts): AgentFlowApi {
  function cardsNow(): readonly AgentCardLike[] {
    try {
      const value = ports.cards();
      return Array.isArray(value) ? value : [];
    } catch (e) {
      return [];
    }
  }

  function chainNow(convId: string): readonly string[] {
    try {
      const value = ports.chain(convId);
      return Array.isArray(value) ? value : [];
    } catch (e) {
      return [];
    }
  }

  /** The conversation's stored edges, canonicalized by the agent-graph product's own sanitizer. */
  function graphEdgesNow(convId: string): readonly unknown[] {
    if (typeof ports.readGraph !== "function") return [];
    let raw: unknown = null;
    try {
      raw = ports.readGraph(convId);
    } catch (e) {
      return [];
    }
    if (raw == null) return [];
    let graph: unknown = null;
    try {
      // Run-time lookup of the emit bridge; an unbridged sanitizer means "no graph" (chain mode).
      graph = sanitizeAgentGraph(raw);
    } catch (e) {
      return [];
    }
    const edges = recOf(graph).edges;
    return Array.isArray(edges) ? edges : [];
  }

  function activeConvNow(): string {
    if (typeof ports.activeConvId !== "function") return "";
    try {
      return textOf(ports.activeConvId());
    } catch (e) {
      return "";
    }
  }

  function modelNow(agentId: string, convId: string): string {
    if (typeof ports.resolveModel !== "function") return "";
    try {
      return textOf(ports.resolveModel(agentId, convId));
    } catch (e) {
      return "";
    }
  }

  async function runFlow(args: unknown, context: unknown): Promise<string> {
    const a = recOf(args);
    const topic = textOf(a.topic);
    if (!topic) return "缺少话题：run_agent_flow 需要 topic（这次要处理什么）。";

    const ctx = recOf(context);
    const convId = textOf(a.convId) || textOf(ctx.__convId) || activeConvNow();
    if (!convId) return "没有当前会话：请先打开一个会话，或显式给 convId。";

    const callModelFn = typeof ctx.callModel === "function" ? ctx.callModel : null;
    if (!callModelFn) return "当前回合没有可用的模型调用通道（context.callModel 缺失）。";

    const runnerRaw = ports.runner ? ports.runner() : null;
    const runWorkflow = recOf(runnerRaw).runWorkflow;
    if (typeof runWorkflow !== "function") {
      return "工作流执行器未加载：workflowRunner 契约不在（检查 boot 清单）。";
    }

    const cards = cardsNow();
    const byId = indexCards(cards);
    const compiled = compileAgentFlow({
      chain: chainNow(convId),
      edges: graphEdgesNow(convId),
      cards: cards,
      topic: topic,
    });
    // Read the verdict through a record: this tsconfig runs without strictNullChecks, where
    // `if (!union.ok)` does not exclude the other member, so the explicit boolean check is the
    // form that narrows here.
    const compiledRec = recOf(compiled);
    if (compiledRec.ok !== true) return textOf(compiledRec.error) || "编排编译失败";
    const pack = compiledRec.pack;
    const isGraph = textOf(compiledRec.mode) === "graph";
    const flowLabel = isGraph ? "编排图" : "汇报链";
    const order = packStepIds(pack);
    const outputIds = packOutputIds(pack);

    const host = {
      // The runner calls this once per prompt step with `{ prompt, stepId, model?, agent? }`.
      // A card model arrives as `model` (the compile put it there); otherwise the existing
      // per-agent chain is consulted. `schemas: []` is deliberate: a prompt step is one text
      // answer, not a tool loop — the capability whitelist already rides the prompt.
      callModel: async function (request: unknown): Promise<string> {
        const req = recOf(request);
        const prompt = typeof req.prompt === "string" ? req.prompt : "";
        const stepId = textOf(req.stepId);
        const agentId = textOf(req.agent) || stepId;
        const wanted = textOf(req.model) || modelNow(agentId, convId);
        const messages = [{ role: "user", content: prompt }];
        const out: unknown = wanted
          ? await Reflect.apply(callModelFn, undefined, [messages, [], { model: wanted }])
          : await Reflect.apply(callModelFn, undefined, [messages, []]);
        return contentText(out);
      },
    };

    let result: unknown = null;
    try {
      result = await Reflect.apply(runWorkflow, runnerRaw, [pack, host, { inputs: { topic: topic } }]);
    } catch (e) {
      return flowLabel + "执行失败：" + (e && typeof e === "object" ? String(Reflect.get(e, "message") || e) : String(e));
    }

    const r = recOf(result);
    const ok = r.ok === true;
    const records = Array.isArray(r.steps) ? r.steps : [];
    const outputs = recOf(r.outputs);
    const elapsed = typeof r.elapsedMs === "number" ? r.elapsedMs : 0;
    const stopReason = textOf(r.stopReason);

    const lines: string[] = [];
    lines.push("执行模式：" + flowLabel);
    if (ok) {
      lines.push(flowLabel + "完成：" + records.length + " 步，" + elapsed + " ms");
    } else {
      lines.push(flowLabel + "未完成：" + stopText(stopReason) + "（" + records.length + " 步，" + elapsed + " ms）");
      const why = errorsText(r.errors);
      if (why) lines.push("原因：" + why);
    }
    if (order.length) lines.push("执行顺序：" + orderText(order, byId));

    if (records.length) {
      lines.push("");
      lines.push("步骤产出：");
      const tail = stepLines(records, byId);
      for (let i = 0; i < tail.length; i++) lines.push(tail[i]);
    }

    if (ok && !isGraph) {
      // Chain mode: index 0 is the supervisor and the pack's only declared output.
      const supervisorId = outputIds.length ? outputIds[0] : "";
      const rawSupervisor = supervisorId ? outputs[supervisorId] : "";
      const supervisorOut = typeof rawSupervisor === "string" ? rawSupervisor : "";
      if (supervisorOut) {
        lines.push("");
        lines.push("主管汇总：");
        lines.push(supervisorOut);
      } else {
        lines.push("");
        lines.push("（主管没有产出内容）");
      }
    } else if (ok) {
      // Graph mode: the sinks are the answer. One sink speaks for itself; several are joined in
      // topological order under their own titles — no invented synthesis step.
      const produced: Array<{ id: string; text: string }> = [];
      for (let i = 0; i < outputIds.length; i++) {
        const id = outputIds[i];
        const raw = outputs[id];
        if (typeof raw === "string") produced.push({ id: id, text: raw });
      }
      if (!produced.length) {
        lines.push("");
        lines.push("（终点没有产出内容）");
      } else if (produced.length === 1) {
        lines.push("");
        lines.push("最终产出：");
        lines.push(produced[0].text);
      } else {
        lines.push("");
        lines.push("最终产出（" + produced.length + " 个终点，按执行顺序）：");
        for (let i = 0; i < produced.length; i++) {
          const id = produced[i].id;
          lines.push("");
          lines.push("【" + cardName(id, byId) + "（" + id + "）】");
          lines.push(produced[i].text);
        }
      }
    }
    return lines.join("\n");
  }

  function defineTools(registry: unknown): void {
    if (!isRegistry(registry)) return;
    registry.define({
      name: FLOW_TOOL_NAME,
      description:
        "把当前会话（或指定会话）的智能体编排编译成工作流并立即执行。\n" +
        "该会话画了编排图（有可用连线）时走图模式：按连线拓扑排序逐步执行；data 边把上游产出送进下游输入，control 边只定先后。\n" +
        "没有可用连线时走汇报链：第 0 个是主管，其余各跑一步，最后由主管汇总。\n" +
        "每个智能体用自己卡片的模型；卡片没写模型时走会话/顶栏的模型链。\n" +
        "最多 20 步、总时长最多 10 分钟。返回执行模式、执行顺序、每一步的产出长度和最终产出。",
      parameters: {
        type: "object",
        properties: {
          convId: { type: "string", description: "会话 id（可选）；不传=当前会话的编排" },
          topic: { type: "string", description: "这次要处理的话题/任务原文" },
        },
        required: ["topic"],
        additionalProperties: false,
      },
      run: async (toolArgs: unknown, toolContext: unknown) => runFlow(toolArgs, toolContext),
    });
  }

  return { defineTools: defineTools, runFlow: runFlow };
}
