/**
 * The scene product assembly: the engine over the resolved ports, plus the panel that renders it.
 *
 * The old wiring built both in one IIFE and assigned `window.multiSvc` first. The split keeps the
 * order: the API exists before any DOM listener is registered, and `start()` still only subscribes
 * to DOMContentLoaded (the wiring never renders at load time).
 * @module services/scene/multi-agent/product
 */
import { createScene } from "../multi-agent";
import type { Scene, SceneChange, SceneCharacters, SceneEvents, SceneStorage } from "../multi-agent";
import type { SceneDeps } from "./deps";
import { createScenePanel } from "./panel";
import type { ScenePanel } from "./panel";

/** What the wiring adapter publishes and starts. */
export interface SceneProduct {
  /** Frozen `multiSvc` instance. */
  readonly api: Scene;
  /** Register the boot listeners and the first deferred render. */
  start(): void;
}

/**
 * Build the scene product over one dependency object.
 * @param deps - platform and facade ports resolved by the adapter.
 * @returns The scene instance and the render starter.
 */
export function createSceneProduct(deps: SceneDeps): SceneProduct {
  const storage: SceneStorage = {
    read(key: string): string | null {
      return deps.win.storageRead(key);
    },
    write(key: string, value: string): void {
      deps.win.storageWrite(key, value);
    },
  };

  const characters: SceneCharacters = {
    listAllCards(): readonly unknown[] {
      const ch = deps.services.characters();
      return ch && ch.listAllCards ? ch.listAllCards() : [];
    },
    archetypes(): readonly unknown[] {
      const ch = deps.services.characters();
      return ch && ch.archetypes ? ch.archetypes : [];
    },
    setActiveId(id: string): void {
      const ch = deps.services.characters();
      if (ch && ch.setActiveId) ch.setActiveId(id);
    },
  };

  const events: SceneEvents = {
    changed(detail: SceneChange): void {
      deps.dom.dispatchWin("multi-agent:changed", detail);
      deps.dom.dispatchWin("character:changed");
    },
  };

  const api: Scene = createScene({ storage: storage, characters: characters, events: events });
  const panel: ScenePanel = createScenePanel(deps, api);
  return { api: api, start: panel.start };
}
