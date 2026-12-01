// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/agent/skills.ts (the store, the
// catalogue block and the SKILL.md parser) plus the typed factories under services/agent/skills/.
//
// Public API (unchanged, non-`__` on purpose; contracts.json tracks `__*` only):
//   window.skillsSvc = { buildCatalogPrompt, getByName, list, getAll, save, remove, setEnabled,
//                        setGlobalEnabled, isGlobalEnabled, importFromText, importFromUrl, parseSkillMd }
//
// This file only publishes what the product factory built and mounts the settings card. The DOM
// card (ids, copy, handlers), the lazy ZIP script chain and the delete confirmation live in
// services/agent/skills/card.ts behind SkillsDeps; deps.ts is the slice's only page reader.
(function (g) {
  "use strict";
  if (g.hostApi.service("skillsSvc")) return;
  var product = initSkills();
  g.skillsSvc = product.svc;
  product.card.mountCard();
})(typeof window !== "undefined" ? window : globalThis);

import type * as SkillsProduct from "../../../services/agent/skills/product.ts";
declare const initSkills: () => SkillsProduct.SkillsProduct;
export type {};
