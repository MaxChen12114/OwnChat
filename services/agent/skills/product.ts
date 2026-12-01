/**
 * The skills product assembly: the store over the resolved ports, the settings card, and the exact
 * twelve-member `window.skillsSvc` the rest of the app reads.
 *
 * The member list is a contract (app.js, the agent prompt builder, skills-import.js): the store's
 * own `sizeHint` / `bodyWarn` stay off it because only the card uses them, exactly like before.
 * @module services/agent/skills/product
 */
import { createSkills } from "../skills";
import type { SkillsApi } from "../skills";
import { createSkillsCard } from "./card";
import type { SkillsCard } from "./card";
import type { SkillsDeps } from "./deps";

/** The object the adapter publishes as `window.skillsSvc`. */
export type SkillsSvc = Pick<
  SkillsApi,
  | "buildCatalogPrompt"
  | "getByName"
  | "list"
  | "getAll"
  | "save"
  | "remove"
  | "setEnabled"
  | "setGlobalEnabled"
  | "isGlobalEnabled"
  | "importFromText"
  | "importFromUrl"
  | "parseSkillMd"
>;

/** What the wiring adapter publishes. */
export interface SkillsProduct {
  readonly svc: SkillsSvc;
  readonly card: SkillsCard;
}

/**
 * Build the skills product over one dependency object.
 * @param deps - page and storage ports resolved by the adapter.
 * @returns The published facade and the settings card.
 */
export function createSkillsProduct(deps: SkillsDeps): SkillsProduct {
  // The store calls onChange after every mutation; the card is built right after the store, so the
  // reference is late-bound rather than a second render implementation.
  const cardRef: { card: SkillsCard | null } = { card: null };
  const api: SkillsApi = createSkills({
    storage: deps.storage,
    fetch: deps.fetch,
    onChange: function () {
      if (cardRef.card) cardRef.card.renderList();
    },
  });
  const card = createSkillsCard(deps, api);
  cardRef.card = card;
  return {
    svc: {
      buildCatalogPrompt: api.buildCatalogPrompt,
      getByName: api.getByName,
      list: api.list,
      getAll: api.getAll,
      save: api.save,
      remove: api.remove,
      setEnabled: api.setEnabled,
      setGlobalEnabled: api.setGlobalEnabled,
      isGlobalEnabled: api.isGlobalEnabled,
      importFromText: api.importFromText,
      importFromUrl: api.importFromUrl,
      parseSkillMd: api.parseSkillMd,
    },
    card: card,
  };
}
