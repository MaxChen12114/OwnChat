/**
 * The agent control console's explicit dependency surface: the one file in this slice allowed to
 * read `window.hostApi`, a `window.<service>` global or the document root.
 *
 * Why the seam: the two studio cards this console replaces lived inside services/ui/settings and
 * read `services.appFacade` — a name the settings service map declared but no wiring ever
 * published, so `listConversations()` returned nothing and both cards showed "No conversations"
 * forever. The fix is not a second facade: the chat engine already publishes `appSvc` (with
 * `listConversations`) through the hostApi service registry. This resolver reads that exact name.
 *
 * Why every service is a getter: the console opens from the left sidebar while the chat engine and
 * the character store mount later in boot. A snapshot taken at load would freeze the absent state
 * in for the whole session; a getter re-reads the registry on every pane render.
 *
 * The claim table has one more hop than the rest: `convClaims` is a frozen hostApi contract (a
 * factory), not a service instance, so its getter returns the contract and the pane calls
 * `create().list()`. That is the same read the cross-conversation tools perform.
 * @module services/ui/agent-control/deps
 */

/**
 * The `settingsAgentTools` subset this console calls. Declared here instead of importing the whole
 * AgentToolsApi: the console only binds models and directors, and a narrow port is what keeps the
 * dependency visible at this seam.
 */
export interface AgentControlAgentToolsPort {
  readCharModel(cid: unknown): string;
  writeCharModel(cid: unknown, model: unknown): unknown;
  readCharModels(): unknown;
  readConvAgentModel(convId: unknown, agentKey: unknown): string;
  writeConvAgentModel(convId: unknown, agentKey: unknown, model: unknown): unknown;
  readConvAgentModels(convId: unknown): unknown;
  isDirectorConv(convId: unknown): boolean;
  writeDirectorConv(convId: unknown, on: unknown): unknown;
  readDirectorConvs(): unknown;
  readAgentChain(convId: unknown): unknown;
  writeAgentChain(convId: unknown, ids: unknown): unknown;
}

/** The chat engine facade subset this console reads (`window.appSvc`). */
export interface AgentControlAppPort {
  /** Every conversation as the sidebar sees it: `{ convId, name, charName, … }`. */
  listConversations(): unknown;
  /** The conversation on screen, used as the reporting chain's storage scope; absent on old stubs. */
  getActiveConvId?(): string;
}

/** The character store subset this console reads (`window.characterSvc`). */
export interface AgentControlCharacterPort {
  /** The full card list, synchronously (the store keeps it in memory). */
  listAllCards(): unknown;
}

/** The model pool the top bar published (`__modelPool`), ids only. */
export interface AgentControlModelPoolPort {
  readonly ids: readonly string[];
}

/** The generated tool manifest's ids (`hostApi.tools.manifest`), for the capability checkboxes. */
export interface AgentControlToolsPort {
  readonly ids: readonly string[];
}

/**
 * The agent-card store this console writes (`window.agentCardsSvc`, published by the wiring of
 * services/agent/agent-cards.ts). Read stays `unknown`: the pane's projection validates the shape.
 */
export interface AgentControlAgentCardsPort {
  readAgentCards(): unknown;
  writeAgentCard(card: unknown): AgentControlCardWriteResult;
  deleteAgentCard(id: unknown): boolean;
}

/** The store's write verdict, narrowed to the two fields the pane shows. */
export interface AgentControlCardWriteResult {
  ok: boolean;
  error: string;
}

/**
 * The graph store this console writes (`window.agentGraphSvc`, published by the wiring of
 * services/agent/agent-graph.ts). Reads stay `unknown`: the pane normalizes through the graph
 * module's own `sanitizeAgentGraph`, so the console never grows a second parser.
 */
export interface AgentControlAgentGraphPort {
  readAgentGraph(convId: unknown): unknown;
  writeAgentGraph(convId: unknown, graph: unknown): unknown;
}

/** The claim table as a pane reads it (one row per live scope). */
export interface AgentControlClaimsApi {
  list(): unknown;
}/** The frozen `convClaims` host contract: a factory, because the engine may reload storage. */
export interface AgentControlClaimsContract {
  create(): AgentControlClaimsApi;
}

/** The service map. Every member is a getter on the live registry; absent means "not loaded yet". */
export interface AgentControlServices {
  readonly settingsAgentTools: AgentControlAgentToolsPort | null;
  readonly app: AgentControlAppPort | null;
  readonly characters: AgentControlCharacterPort | null;
  readonly modelPool: AgentControlModelPoolPort | null;
  readonly claims: AgentControlClaimsContract | null;
  readonly tools: AgentControlToolsPort | null;
  readonly agentCards: AgentControlAgentCardsPort | null;
  readonly agentGraph: AgentControlAgentGraphPort | null;
}

/** DOM acquisition for the slice. */
export interface AgentControlDom {
  readonly doc: Document;
  body(): HTMLElement;
  byId(id: string): HTMLElement | null;
  make<K extends keyof HTMLElementTagNameMap>(tag: K): HTMLElementTagNameMap[K];
  on(el: HTMLElement, type: string, listener: (event: Event) => void): void;
  q<T extends Element = HTMLElement>(selectors: string): T | null;
  all<T extends Element = HTMLElement>(selectors: string): T[];
  closest(node: unknown, selectors: string): HTMLElement | null;
}

/** Window listeners and the one measurement the shell needs to gate the desktop-only tab. */
export interface AgentControlWin {
  on(type: string, listener: (event: Event) => void): void;
  /** The viewport width in CSS pixels (the flow pane draws its canvas only at ≥900). */
  width(): number;
}

export interface AgentControlDeps {
  readonly dom: AgentControlDom;
  readonly services: AgentControlServices;
  readonly win: AgentControlWin;
}

/** `Object.entries` instead of `value[name]`: an unknown object is not indexable without a cast. */
function entriesOf(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object") return null;
  return Object.fromEntries(Object.entries(value));
}

/** One callable member, or null. Services are object literals, so own-property lookup is enough. */
function methodOf(value: unknown, name: string): Function | null {
  const rec = entriesOf(value);
  if (!rec) return null;
  const member = rec[name];
  return typeof member === "function" ? member : null;
}

/** Call a facade member with the facade as `this`; the result stays `unknown` on purpose. */
function callUnknown(fn: Function, self: unknown, args?: readonly unknown[]): unknown {
  const out: unknown = args ? fn.call(self, ...args) : fn.call(self);
  return out;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function boolOf(value: unknown): boolean {
  return value === true;
}

/** Narrow the real `settingsAgentTools` instance to the subset the panes call. */
function agentToolsOf(value: unknown): AgentControlAgentToolsPort | null {
  const readCharModel = methodOf(value, "readCharModel");
  const writeCharModel = methodOf(value, "writeCharModel");
  const readCharModels = methodOf(value, "readCharModels");
  const readConvAgentModel = methodOf(value, "readConvAgentModel");
  const writeConvAgentModel = methodOf(value, "writeConvAgentModel");
  const readConvAgentModels = methodOf(value, "readConvAgentModels");
  const isDirectorConv = methodOf(value, "isDirectorConv");
  const writeDirectorConv = methodOf(value, "writeDirectorConv");
  const readDirectorConvs = methodOf(value, "readDirectorConvs");
  const readAgentChain = methodOf(value, "readAgentChain");
  const writeAgentChain = methodOf(value, "writeAgentChain");
  if (!readCharModel || !writeCharModel || !readCharModels) return null;
  if (!readConvAgentModel || !writeConvAgentModel || !readConvAgentModels) return null;
  if (!isDirectorConv || !writeDirectorConv || !readDirectorConvs) return null;
  if (!readAgentChain || !writeAgentChain) return null;
  const self = value;
  return {
    readCharModel: (cid) => textOf(callUnknown(readCharModel, self, [cid])),
    writeCharModel: (cid, model) => callUnknown(writeCharModel, self, [cid, model]),
    readCharModels: () => callUnknown(readCharModels, self),
    readConvAgentModel: (convId, agentKey) => textOf(callUnknown(readConvAgentModel, self, [convId, agentKey])),
    writeConvAgentModel: (convId, agentKey, model) => callUnknown(writeConvAgentModel, self, [convId, agentKey, model]),
    readConvAgentModels: (convId) => callUnknown(readConvAgentModels, self, [convId]),
    isDirectorConv: (convId) => boolOf(callUnknown(isDirectorConv, self, [convId])),
    writeDirectorConv: (convId, on) => callUnknown(writeDirectorConv, self, [convId, on]),
    readDirectorConvs: () => callUnknown(readDirectorConvs, self),
    readAgentChain: (convId) => callUnknown(readAgentChain, self, [convId]),
    writeAgentChain: (convId, ids) => callUnknown(writeAgentChain, self, [convId, ids]),
  };
}

function appOf(value: unknown): AgentControlAppPort | null {
  const list = methodOf(value, "listConversations");
  if (!list) return null;
  const active = methodOf(value, "getActiveConvId");
  const port: AgentControlAppPort = { listConversations: () => callUnknown(list, value) };
  if (active) port.getActiveConvId = () => textOf(callUnknown(active, value));
  return port;
}

function charactersOf(value: unknown): AgentControlCharacterPort | null {
  const list = methodOf(value, "listAllCards");
  if (!list) return null;
  return { listAllCards: () => callUnknown(list, value) };
}

/** The published pool is `{ v, mode, ids }`; only ids are read, filtered to non-empty strings. */
function modelPoolOf(value: unknown): AgentControlModelPoolPort | null {
  const rec = entriesOf(value);
  if (!rec || !Array.isArray(rec.ids)) return null;
  const ids = rec.ids;
  const out: string[] = [];
  for (let i = 0; i < ids.length; i++) {
    const id = ids[i];
    if (typeof id !== "string") continue;
    const clean = id.trim();
    if (clean && out.indexOf(clean) < 0) out.push(clean);
  }
  return { ids: out };
}

function claimsApiOf(value: unknown): AgentControlClaimsApi | null {
  const list = methodOf(value, "list");
  if (!list) return null;
  return { list: () => callUnknown(list, value) };
}function claimsOf(value: unknown): AgentControlClaimsContract | null {
  const create = methodOf(value, "create");
  if (!create) return null;
  return {
    create: () => {
      const api = claimsApiOf(callUnknown(create, value));
      if (!api) throw new Error("convClaims.create() did not return a list() facade");
      return api;
    },
  };
}

/**
 * The tool manifest ids. `hostApi.tools.manifest` is `unknown` by contract, so the entries are
 * projected defensively; a manifest that has not loaded yet answers null (the pane then shows only
 * the names the card already carries and no validation happens).
 */
function toolsOf(value: unknown): AgentControlToolsPort | null {
  const rec = entriesOf(value);
  const manifest = rec ? entriesOf(rec.manifest) : null;
  if (!manifest || !Array.isArray(manifest.entries)) return null;
  const entries = manifest.entries;
  const ids: string[] = [];
  for (let i = 0; i < entries.length; i++) {
    const entry = entriesOf(entries[i]);
    const id = entry ? textOf(entry.id) : "";
    if (id && ids.indexOf(id) < 0) ids.push(id);
  }
  return { ids: ids };
}

/** The store's write verdict as plain data; anything unreadable reads as a refusal. */
function writeResultOf(value: unknown): AgentControlCardWriteResult {
  const rec = entriesOf(value);
  return { ok: !!rec && rec.ok === true, error: rec ? textOf(rec.error) : "" };
}

function agentCardsOf(value: unknown): AgentControlAgentCardsPort | null {
  const read = methodOf(value, "readAgentCards");
  const write = methodOf(value, "writeAgentCard");
  const del = methodOf(value, "deleteAgentCard");
  if (!read || !write || !del) return null;
  const self = value;
  return {
    readAgentCards: () => callUnknown(read, self),
    writeAgentCard: (card) => writeResultOf(callUnknown(write, self, [card])),
    deleteAgentCard: (id) => boolOf(callUnknown(del, self, [id])),
  };
}

/** The graph store's two members; both results stay unknown for the pane's own normalizer. */
function agentGraphOf(value: unknown): AgentControlAgentGraphPort | null {
  const read = methodOf(value, "readAgentGraph");
  const write = methodOf(value, "writeAgentGraph");
  if (!read || !write) return null;
  const self = value;
  return {
    readAgentGraph: (convId) => callUnknown(read, self, [convId]),
    writeAgentGraph: (convId, graph) => callUnknown(write, self, [convId, graph]),
  };
}

function dom(): AgentControlDom {
  return {
    get doc() {
      return document;
    },
    body() {
      return document.body;
    },
    byId(id: string) {
      return document.getElementById(id);
    },
    make(tag) {
      return document.createElement(tag);
    },
    on(el, type, listener) {
      el.addEventListener(type, listener);
    },
    q(selectors) {
      return document.querySelector(selectors);
    },
    all(selectors) {
      return Array.from(document.querySelectorAll(selectors));
    },
    closest(node, selectors) {
      const el = node instanceof Element ? node : null;
      return el ? el.closest(selectors) : null;
    },
  };
}

function services(): AgentControlServices {
  return {
    get settingsAgentTools() {
      return agentToolsOf(window.hostApi.service("settingsAgentTools"));
    },
    get app() {
      return appOf(window.hostApi.service("appSvc"));
    },
    get characters() {
      return charactersOf(window.hostApi.service("characterSvc"));
    },
    get modelPool() {
      return modelPoolOf(window.hostApi.get("modelPool"));
    },
    get claims() {
      return claimsOf(window.hostApi.get("convClaims"));
    },
    get tools() {
      return toolsOf(window.hostApi.tools);
    },
    get agentCards() {
      return agentCardsOf(window.hostApi.service("agentCardsSvc"));
    },
    get agentGraph() {
      return agentGraphOf(window.hostApi.service("agentGraphSvc"));
    },
  };
}

function win(): AgentControlWin {
  return {
    on(type, listener) {
      window.addEventListener(type, listener);
    },
    width() {
      return window.innerWidth;
    },
  };
}

/**
 * Build the dependency object. This is the only place in the slice that reads a `window.<name>`
 * service, a frozen host contract or the document root.
 * @returns The resolved dependencies for `initAgentControl`.
 */
export function resolveAgentControlDeps(): AgentControlDeps {
  return { dom: dom(), services: services(), win: win() };
}
