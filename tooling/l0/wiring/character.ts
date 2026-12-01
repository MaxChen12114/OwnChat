// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/data/character.ts (the card
// data layer and the assembly) plus the typed browser half under services/data/character/ — the SQL
// card store and the legacy IndexedDB copy in data.ts, the card panel in panel.ts, and the one
// dependency resolver in deps.ts.
//
// This file owns the frozen `characterSvc` global and the boot trigger. Everything the panel used
// to reach at point of use (`dbSvc`, `multiSvc`, `__charMemory`, `lorebookSvc`, `chatImageSvc`,
// `feedbackSvc`, the avatar map, localStorage) now arrives through `CharacterDeps`.
(function (g) {
  "use strict";
  var product = initCharacter(resolveCharacterDeps());
  g.characterSvc = product.api;
  product.start();
})(window);

import type * as CharacterDeps from "../../../services/data/character/deps.ts";
declare const initCharacter: (deps: CharacterDeps.CharacterDeps) => { api: Window['characterSvc']; start(): void };
declare const resolveCharacterDeps: typeof CharacterDeps.resolveCharacterDeps;
export type {};
