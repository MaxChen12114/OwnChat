// services/plugin/dsh-services.ts — the four remaining DSH host services a Cordis plugin injects.
//
// dsh-pet injects six services. Two are structural and are built in their own modules
// (host-web-server.ts, host-commands.ts) because they own real machinery: an HTTP route table and a
// slash-command registry. The other four are PASSIVE — the plugin only reads from them, and a
// deliberately minimal implementation is not a stub that lies, it is the honest "this host has no
// model backend / no DS account" answer. That distinction is why they live together here:
//
//   llm               what models exist and how to stream from one
//   credentials       resolve a credential reference to a secret value
//   agentDefaultModel which model the agent would use by default
//   connection        build an authenticated URL for a browser half
//
// THE RULE ALL FOUR FOLLOW: report absence, never invent presence. `llm.listProviders()` returns an
// empty list when no gateway is configured — it does not return a fake provider. `credentials.resolve`
// answers `undefined` when nothing is stored — it does not return an empty string (which a caller
// would send to an API as a valid-but-wrong key). A plugin written against DSH already handles these
// cases: dsh-pet's own code checks `standaloneAi` and falls back with a readable message, which is
// exactly the behaviour a user should see when a feature needs a key nobody configured.
//
// @module services/plugin/dsh-services

/** One model a provider offers, as `llm.listModels` reports it. */
export interface HostModelInfo {
  readonly id: string;
  readonly name?: string;
  readonly contextWindow?: number;
}

/** What `llm.stream` yields: text deltas and a terminal marker. Kept minimal on purpose — the plugin
 *  assembles blocks itself through the `@deepseek-ai/dsh-llm` shim's BlockAssembler. */
export interface HostStreamOptions {
  readonly provider?: string;
  readonly model?: string;
  readonly sessionId?: string;
  readonly purpose?: string;
  readonly messages?: readonly unknown[];
  readonly system?: string;
  readonly temperature?: number;
  readonly reasoningEffort?: string;
  readonly signal?: { readonly aborted?: boolean };
}

/** The `credentials` service's shape. `resolve` is async because a real implementation reads storage. */
export interface HostCredentials {
  readonly v: 1;
  resolve(ref: unknown): Promise<{ readonly value: string } | undefined>;
  /** Whether anything is stored at all; a plugin uses this to pick its "not configured" message. */
  configured(): boolean;
}

/** `llm`, the read-only part. No `stream` implementation ships here: see createHostLlm's options. */
export interface HostLlm {
  readonly v: 1;
  listProviders(): readonly { readonly id: string; readonly name: string }[];
  listConfigurableProviders(): readonly { readonly id: string; readonly name: string }[];
  listModels(providerId: string): readonly HostModelInfo[];
  resolveModelInfo(providerId: string, modelId: string): HostModelInfo | null;
  stream(options: HostStreamOptions): AsyncIterable<unknown>;
}

export interface HostAgentDefaultModel {
  readonly v: 1;
  currentSelection(): { readonly provider: string; readonly model: string };
}

export interface HostConnection {
  readonly v: 1;
  authenticatedUrl(origin: string): string;
}

// ── credentials ─────────────────────────────────────────────────────────────────────────────

export interface CredentialsOptions {
  /** Where a value comes from. The host passes its own secret lookup; a test passes a literal map.
   *  Returning undefined means "not stored", which is NOT the same as an empty string. */
  readonly lookup?: (ref: string) => string | undefined;
}

/**
 * Build the credentials service.
 *
 * The reference may arrive as a bare string (`credentialRef("DEEPSEEK_API_KEY")` is the identity
 * function in our shim) or as an object with a `key`/`name` field from a host that wraps it. Both are
 * accepted because which shape arrives depends on which shim the plugin was built against, and
 * refusing the object form would break a plugin that was compiled for real DSH.
 */
export function createHostCredentials(options: CredentialsOptions = {}): HostCredentials {
  const lookup = options.lookup === undefined ? () => undefined : options.lookup;
  return {
    v: 1,
    async resolve(ref) {
      const name = credentialNameOf(ref);
      if (name === null) return undefined;
      const value = lookup(name);
      // Not stored stays not stored: returning `{ value: "" }` would make a caller send an empty
      // bearer token and read the 401 as "the key is wrong" instead of "there is no key".
      if (value === undefined || value === "") return undefined;
      return { value: value };
    },
    configured() {
      return false;
    },
  };
}

/** Pull the credential name out of either reference shape, or null when neither fits. */
function credentialNameOf(ref: unknown): string | null {
  if (typeof ref === "string") return ref.trim() === "" ? null : ref;
  if (typeof ref === "object" && ref !== null) {
    const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(ref));
    for (const key of ["key", "name", "id"]) {
      const v = record[key];
      if (typeof v === "string" && v.trim() !== "") return v;
    }
  }
  return null;
}

// ── llm ─────────────────────────────────────────────────────────────────────────────────────

export interface LlmOptions {
  /**
   * The real streaming implementation, when this host has one. Absent = an empty stream, which is
   * what "no model backend configured" means. A plugin that reaches this path degrades on its own
   * (dsh-pet checks `standaloneAi` first), so an empty stream surfaces as its documented fallback
   * rather than as a hang.
   *
   * The signature is deliberately the plugin's own: provider/model/messages in, an async iterable of
   * text chunks out. Anything richer (tools, reasoning blocks) belongs to the adapter that supplies
   * this, not to the host-service shape, so the service does not grow a dialect per plugin.
   *
   * The local adapter is services/plugin/llm-local.ts `createLocalLlmStream(...)`.
   */
  readonly stream?: (options: HostStreamOptions) => AsyncIterable<unknown>;
  /**
   * What this host can offer, for the three read methods. Absent = empty lists, which is the honest
   * answer for a host whose model list has not been handed in. Deliberately not probed on boot:
   * asking the Worker for its catalog would spend a request every time a plugin mounts.
   */
  readonly catalog?: readonly LlmCatalogEntry[];
}

/** One provider in the host's own catalog, as the plugin-facing read methods report it. */
export interface LlmCatalogEntry {
  readonly provider: string;
  readonly label: string;
  readonly models: readonly string[];
}

/** Build the llm service. Providers come from `options.catalog` when supplied and are EMPTY
 *  otherwise: an invented provider list would make `listConfigurableProviders()` show options that
 *  cannot work. */
export function createHostLlm(options: LlmOptions = {}): HostLlm {
  const empty = async function* emptyStream(): AsyncIterable<unknown> {
    // An async generator that yields nothing. NOT an error: "no backend" is a state, and a plugin
    // that awaits this stream finishes normally with zero text.
  };
  const catalog = options.catalog === undefined ? [] : options.catalog;
  const byProvider = new Map<string, LlmCatalogEntry>();
  for (const entry of catalog) byProvider.set(entry.provider, entry);
  const providers = catalog.map((e) => ({ id: e.provider, name: e.label }));

  return {
    v: 1,
    listProviders() {
      return providers;
    },
    listConfigurableProviders() {
      return providers;
    },
    listModels(providerId) {
      const entry = byProvider.get(providerId);
      if (entry === undefined) return [];
      return entry.models.map((m) => ({ id: m, name: m }));
    },
    resolveModelInfo(providerId, modelId) {
      const entry = byProvider.get(providerId);
      if (entry === undefined) return null;
      return entry.models.some((m) => m === modelId) ? { id: modelId, name: modelId } : null;
    },
    stream(optionsIn) {
      return options.stream === undefined ? empty() : options.stream(optionsIn);
    },
  };
}

// ── agentDefaultModel ───────────────────────────────────────────────────────────────────────

/**
 * Which model the agent would use. Absent configuration reports `{ provider: "", model: "" }`, a
 * value every plugin already treats as "nothing selected" — dsh-pet's balance/whisper paths check it
 * and take their no-model branch.
 */
export function createHostAgentDefaultModel(
  current?: () => { readonly provider: string; readonly model: string },
): HostAgentDefaultModel {
  return {
    v: 1,
    currentSelection() {
      if (current === undefined) return { provider: "", model: "" };
      const selection = current();
      return { provider: String(selection.provider || ""), model: String(selection.model || "") };
    },
  };
}

// ── connection ──────────────────────────────────────────────────────────────────────────────

/**
 * Build an authenticated URL for a plugin's browser half.
 *
 * Our desktop page is served by the host itself and authenticates with a Bearer token from storage,
 * not with a URL parameter, so the identity function is CORRECT here rather than a placeholder: a
 * plugin that prefixes its asset URL with the origin gets a working URL, which is all this is for.
 * DSH appends a session token because its page is served from a different origin; that reason does
 * not exist for us, and appending a token to a URL would leak it into history and logs.
 */
export function createHostConnection(): HostConnection {
  return {
    v: 1,
    authenticatedUrl(origin) {
      return String(origin);
    },
  };
}

/**
 * The services together, as a name → service map ready for `NodeHostOptions.services`.
 *
 * Why a bundle function instead of separate wiring sites: a plugin injects some subset of these, and
 * forgetting one leaves it PENDING with a gap that reads like a bug in the plugin. One call supplies
 * the set, so the host's answer to "which DSH services do we provide" is one line.
 *
 * `tools` and `settings` are NOT included here on purpose: both need configuration (a filesystem
 * directory, the app's real tool registry) that this passive bundle has no business inventing. A host
 * builds them with their own factories and merges them in — see server/local.mjs. Leaving them out
 * means `createDshServices()` stays a pure "read-only services" bundle, and a caller cannot get a
 * tools service that silently registers nowhere.
 */
export function createDshServices(options: {
  readonly credentials?: CredentialsOptions;
  readonly llm?: LlmOptions;
  readonly defaultModel?: () => { readonly provider: string; readonly model: string };
} = {}): Readonly<Record<string, unknown>> {
  return {
    credentials: createHostCredentials(options.credentials),
    llm: createHostLlm(options.llm),
    agentDefaultModel: createHostAgentDefaultModel(options.defaultModel),
    connection: createHostConnection(),
  };
}
