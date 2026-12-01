/**
 * The remote-desk product assembly: the gate, the two transports and the image hooks, shaped exactly
 * like the `pcTools` contract the tool layer receives.
 *
 * The old wiring published this ten-member object at the bottom of its IIFE; the order is preserved
 * because `test/pc-tools.test.mjs` compares `Object.keys` and the `__v` version (2, the second
 * contract revision) verbatim. `defineTools` snapshots the gate once per registration — a desk that
 * is locked when the turn starts registers nothing, which is the documented zero-registration gate.
 * @module services/local/pc-tools/product
 */
import { definePcTools, pcImageId } from "../pc-tools";
import type { PcCallOptions, PcToolPorts } from "../pc-tools";
import type { PcToolsDeps } from "./deps";
import { createPcGate } from "./gate";
import { createPcImage } from "./image";
import { createPcTransport } from "./transport";

/** The `pcTools` contract: what `hostApi.provide("pcTools", …)` publishes. */
export interface PcToolsFacade {
  defineTools(registry: unknown): number;
  ready(): boolean;
  enabled(): boolean;
  setEnabled(on: unknown): void;
  setBridgeToken(value: unknown): void;
  bridgeToken(): string;
  isTauri(): boolean;
  directMode(): boolean;
  api(op: string, opts?: PcCallOptions): Promise<unknown>;
  __v: number;
}

/** What the wiring adapter provides. */
export interface PcToolsProduct {
  readonly facade: PcToolsFacade;
}

/**
 * Build the remote-desk product over one dependency object.
 * @param deps - platform ports resolved by the adapter.
 * @returns The facade the adapter provides as the `pcTools` contract.
 */
export function createPcToolsProduct(deps: PcToolsDeps): PcToolsProduct {
  const gate = createPcGate(deps);
  const transport = createPcTransport(deps, gate);
  const image = createPcImage(deps);

  const ports: PcToolPorts = {
    gate: gate.gate,
    call: transport.api,
    callBlob: transport.apiBlob,
    visionOn: image.visionOn,
    readDataUrl: image.readDataUrl,
    putBlob: image.putBlob,
    appendImage: image.appendImage,
    showBubble: image.showBubble,
    pushImage: image.pushImage,
    imageId(): string {
      return pcImageId(deps.now(), deps.rand());
    },
    clockLabel(): string {
      return deps.clockLabel();
    },
  };

  const facade: PcToolsFacade = {
    defineTools: function (registry: unknown): number {
      return definePcTools(registry, ports);
    },
    ready: gate.ready,
    enabled: gate.enabled,
    setEnabled: gate.setEnabled,
    setBridgeToken: gate.setBridgeToken,
    bridgeToken: gate.bridgeToken,
    isTauri: function (): boolean {
      return deps.hasInvoke();
    },
    directMode: gate.directMode,
    api: transport.api,
    __v: 2,
  };

  return { facade: facade };
}
