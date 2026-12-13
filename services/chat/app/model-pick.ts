/**
 * Which model a work-mode turn runs on.
 *
 * The owner's ruling (2026-12-06): a work project is a small studio — one model for the project,
 * with per-agent exceptions — and role-play binds the model to the character card instead. The two
 * chains never read each other's map; this module only ever touches the work side.
 *
 * Precedence, most authoritative first:
 *   1. A custom provider (BYO). It is an endpoint+model *pair*, so overriding just the model id
 *      would aim a model the endpoint may not serve at it. This layer cannot be overridden, which
 *      also matches what the send path already did before studio binding existed.
 *   2. The conversation binding: `cfw_conv_agent_models_v1[convId][agentKey]`, falling back to the
 *      conversation default under the "" key. Read per call, so a settings change lands on the very
 *      next turn without a reload.
 *   3. The page selection (the top-bar dropdown).
 *
 * An empty binding means "inherit", never "no model": falling through keeps a half-filled settings
 * page from being able to block sending.
 *
 * @module services/chat/app/model-pick
 */

/** The narrow port shape this module needs; the settings instance satisfies it. */
export interface ConvAgentModelPort {
  readConvAgentModel(convId: unknown, agentKey: unknown): string;
}

export interface PickTurnModelOpts {
  /** The conversation the turn belongs to. */
  convId: string;
  /** Which agent inside the conversation; "" = the conversation's own default slot. */
  agentKey: string;
  /** The page selection (top-bar dropdown). */
  pageModel: string;
  /** The active custom provider, when one is configured. */
  customProvider?: { model?: string } | null;
  /** The work-mode model map. Null/missing = no studio binding, fall straight to the page. */
  agentTools?: ConvAgentModelPort | null;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/** One binding lookup that cannot throw: a broken store must not cost the turn. */
function readBinding(port: ConvAgentModelPort | null | undefined, convId: string, agentKey: string): string {
  if (!port || typeof port.readConvAgentModel !== "function") return "";
  try {
    return textOf(port.readConvAgentModel(convId, agentKey));
  } catch (e) {
    return "";
  }
}

export function pickTurnModel(opts: PickTurnModelOpts): string {
  const page = textOf(opts.pageModel);
  const custom = opts.customProvider || null;
  if (custom) return textOf(custom.model) || page;
  if (!opts.convId) return page;
  // Agent-specific first, then the conversation's own default — the same two steps
  // resolveAgentModel uses on the settings side, so a card and the send path cannot disagree.
  const own = readBinding(opts.agentTools, opts.convId, opts.agentKey);
  if (own) return own;
  const convDefault = readBinding(opts.agentTools, opts.convId, "");
  return convDefault || page;
}
