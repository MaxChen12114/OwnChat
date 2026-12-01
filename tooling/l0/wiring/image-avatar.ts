// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/avatar.ts (the expression
// table, the crop instruction and the createAvatar bridge) plus the settings card under
// services/image/avatar/; this file owns the frozen name and nothing else.
//
// Why the provide stays here: `avatar` is the contract the character panel and the settings cards
// read through `hostApi.get("avatar")`, and the card mount has to happen after the provide (the old
// wiring had the same order). The adapter is the only file that sees the window, so it publishes;
// the engine's dependency resolver (services/image/avatar/deps.ts) is the slice's only reader of
// storage, the two sibling facades and the avatar:changed event.
//
// The edit call is what files the result into the local gallery — this file must not post the image
// anywhere else, or one generation lands twice.
//
// Public API (unchanged): generate()/get()/getAll()/set()/clear()/list.
(function () {
  if (window.hostApi.has("avatar")) return;

  var product = initAvatar(resolveAvatarDeps());

  window.hostApi.provide("avatar", {
    generate: product.avatar.generate, get: product.avatar.get, getAll: product.avatar.getAll,
    set: product.avatar.set, clear: product.avatar.clear, list: product.avatar.list
  });

  product.card.mount();
})();

import type * as AvatarDeps from "../../../services/image/avatar/deps.ts";
declare const initAvatar: (deps: AvatarDeps.AvatarDeps) => { avatar: { generate: unknown; get: unknown; getAll: unknown; set: unknown; clear: unknown; list: unknown }; card: { mount(): void } };
declare const resolveAvatarDeps: typeof AvatarDeps.resolveAvatarDeps;
export type {};
