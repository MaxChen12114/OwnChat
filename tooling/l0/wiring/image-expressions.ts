// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/expressions.ts (the preset
// table, the edit instruction and the createExpressions factory) plus the settings card under
// services/image/expressions/; this file owns the card mount trigger and nothing else.
//
// The frozen global is retired: the engine is a factory, and the only page name this slice adds is
// the settings card registered through slotRegistry. The adapter is the only file that sees the
// window; the engine's dependency resolver (services/image/expressions/deps.ts) is the slice's only
// reader of the chat-image route, the character facade and the DOM.
(function () {
  var product = initExpressions(resolveExpressionsDeps());

  product.card.mount();
})();

import type * as ExpressionsDeps from "../../../services/image/expressions/deps.ts";
declare const initExpressions: (deps: ExpressionsDeps.ExpressionsDeps) => { card: { mount(): void } };
declare const resolveExpressionsDeps: typeof ExpressionsDeps.resolveExpressionsDeps;
export type {};
