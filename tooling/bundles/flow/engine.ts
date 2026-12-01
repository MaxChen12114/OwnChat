/* 节点工作台 · 节点引擎 (flow/engine.ts) — bundle 源（ESM）
   框架中立的纯逻辑层:节点类型注册表 + DAG 拓扑执行器。
   不依赖 Drawflow / 任何画布库 —— 以后迁 React Flow 时这一层零改动。
   迁自 public/tools/flow/engine.js（classic IIFE + window.NodeEngine）：跨文件调用改成显式
   import/export，注册表状态留在本模块作用域；window.NodeEngine 仍照旧发布，外部脚本读旧名不破。 */
import { messageOf } from "../page-ports.ts";

/** 一个端口（输入或输出）。 */
export interface PortDef {
  name: string;
  label: string;
}

/** 一个节点参数：画布按 type 决定画哪种控件，值最终都是控件里的字符串。 */
export interface ParamDef {
  key: string;
  label: string;
  type: "text" | "textarea" | "number" | "select";
  /** select 的选项；`__models__` 表示「填 /config.js 下发的模型名单」。 */
  options?: string[] | "__models__";
  placeholder?: string;
  default?: string;
}

/** run 收到的 inputs 是 { 端口名: 值 }; 返回 { 端口名: 值 }。 */
export type NodeInputs = Record<string, unknown>;
/** 节点参数值：全部来自表单控件，Drawflow 只存 el.value，所以是字符串表。 */
export type NodeParams = Record<string, string>;
export type NodeOutputs = Record<string, unknown>;

/** run 的上下文：引擎本身不碰网络,保持纯净（chat/log/emit 全由页面注入）。 */
export interface RunContext {
  chat?(request: { system: string; user: string; model: string }): Promise<string>;
  log?(message: string): void;
  emit?(label: string, value: string): void;
  signal?: AbortSignal;
  onNodeStart?(id: string, def: NodeDef): void;
  onNodeDone?(id: string, outputs: NodeOutputs): void;
  onNodeError?(id: string, error: unknown): void;
}

/** 一种节点类型。`run` 少写形参是允许的（用不到 ctx 的节点只声明两个参数）。 */
export interface NodeDef {
  type: string;
  title: string;
  group?: string;
  desc?: string;
  inputs?: PortDef[];
  outputs?: PortDef[];
  params?: ParamDef[];
  run(inputs: NodeInputs, params: NodeParams, ctx: RunContext): NodeOutputs | Promise<NodeOutputs>;
}

/** graph = { nodes:[{id,type,params}], edges:[{from:{node,output},to:{node,input}}] } */
export interface GraphNode {
  id: string;
  type: string;
  params?: NodeParams;
}
export interface GraphEdge {
  from: { node: string; output: string };
  to: { node: string; input: string };
}
export interface Graph {
  nodes?: GraphNode[];
  edges?: GraphEdge[];
}

export interface RunResult {
  outputs: Record<string, NodeOutputs>;
  order: string[];
  logs: string[];
}

const registry: Record<string, NodeDef> = {}; // type -> typeDef
const groupOrder: string[] = [];

export function register(def: NodeDef): NodeDef {
  if (!def || !def.type) throw new Error('节点类型缺少 type');
  registry[def.type] = def;
  if (def.group && groupOrder.indexOf(def.group) < 0) groupOrder.push(def.group);
  return def;
}

export function getType(type: string): NodeDef | null { return registry[type] || null; }
export function listTypes(): NodeDef[] { return Object.keys(registry).map(function (k) { return registry[k]; }); }
export function listGroups(): { group: string; types: NodeDef[] }[] {
  return groupOrder.map(function (g) {
    return { group: g, types: listTypes().filter(function (t) { return t.group === g; }) };
  });
}

/* 拓扑排序 + 执行。
   返回 { outputs:{nodeId:outputsMap}, order:[...], logs:[...] } */
export async function run(graph: Graph, ctx?: RunContext): Promise<RunResult> {
  const env: RunContext = ctx || {};
  const nodes = graph.nodes || [];
  const edges = graph.edges || [];
  const byId: Record<string, GraphNode> = {};
  nodes.forEach(function (n) { byId[n.id] = n; });

  const indeg: Record<string, number> = {}, adj: Record<string, string[]> = {};
  nodes.forEach(function (n) { indeg[n.id] = 0; adj[n.id] = []; });
  edges.forEach(function (e) {
    const f = e.from.node, t = e.to.node;
    if (byId[f] && byId[t]) { adj[f].push(t); indeg[t]++; }
  });

  const queue: string[] = [], order: string[] = [];
  nodes.forEach(function (n) { if (indeg[n.id] === 0) queue.push(n.id); });
  while (queue.length) {
    const id = queue.shift();
    if (id === undefined) break; // 队列非空时取不到只可能是实现被改坏，按空队列收场
    order.push(id);
    adj[id].forEach(function (t) { if (--indeg[t] === 0) queue.push(t); });
  }
  if (order.length !== nodes.length) {
    throw new Error('节点图存在环路,无法执行(检查是否首尾相连)');
  }

  const incoming: Record<string, Record<string, { node: string; output: string }>> = {}; // nodeId -> { inputName: {node,output} }
  edges.forEach(function (e) {
    const t = e.to.node;
    (incoming[t] = incoming[t] || {})[e.to.input] = e.from;
  });

  const outputs: Record<string, NodeOutputs> = {};
  const logs: string[] = [];
  function log(msg: string): void { logs.push(msg); if (env.log) env.log(msg); }

  for (let i = 0; i < order.length; i++) {
    if (env.signal && env.signal.aborted) throw new Error('已中止');
    const nid = order[i];
    const node = byId[nid];
    const def = registry[node.type];
    if (!def) { log('跳过未知节点类型:' + node.type); continue; }

    const inputs: NodeInputs = {};
    const inc = incoming[nid] || {};
    Object.keys(inc).forEach(function (inName) {
      const src = inc[inName];
      const srcOut = outputs[src.node];
      inputs[inName] = srcOut ? srcOut[src.output] : undefined;
    });

    if (env.onNodeStart) env.onNodeStart(nid, def);
    log('▶ 执行 [' + def.title + ']');
    try {
      const res = (await def.run(inputs, node.params || {}, env)) || {};
      outputs[nid] = res;
      if (env.onNodeDone) env.onNodeDone(nid, res);
    } catch (err) {
      log('✕ [' + def.title + '] 出错:' + messageOf(err));
      if (env.onNodeError) env.onNodeError(nid, err);
      throw err;
    }
  }
  return { outputs: outputs, order: order, logs: logs };
}

declare global {
  interface Window {
    /** 兼容面：老页面/用户脚本按 window.NodeEngine 取引擎。全仓只有本文件写入。 */
    NodeEngine?: {
      register: typeof register;
      getType: typeof getType;
      listTypes: typeof listTypes;
      listGroups: typeof listGroups;
      run: typeof run;
    };
  }
}

/* 兼容面：老页面/用户脚本按 window.NodeEngine 取引擎。全仓没有第二处写入，所以这里保留发布
   而不是删掉（迁移只换装配方式，不动可观察契约）。 */
window.NodeEngine = {
  register: register,
  getType: getType,
  listTypes: listTypes,
  listGroups: listGroups,
  run: run
};
