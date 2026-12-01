/**
 * The vector leg's loader: transformers.js with its bundled webpack build (onnxruntime-web
 * included), loaded from the same origin the page came from.
 *
 * Why it lives here and not in the engine: the engine already owns the wanted/ready/loading/failed
 * state machine (services/memory/core.ts); this module only knows *how* the browser fetches the
 * model. Model and wasm are published with the repo under `public/models/`, so there is no external
 * network dependency at runtime.
 * @module services/memory/core/vector
 */
import type { VectorPipe } from "../core";
import type { MemoryDeps } from "./deps";

/** The slice of the transformers build this loader prepares; only the members it touches. */
interface TransformersModule {
  env: {
    allowRemoteModels: boolean;
    remoteHost: string;
    remotePathTemplate: string;
    useBrowserCache: boolean;
    allowLocalModels: boolean;
    backends: { onnx: { wasm: { wasmPaths: string } } };
  };
  pipeline(task: string, model: string, opts: { quantized: boolean }): Promise<VectorPipe>;
}

/**
 * Build the loader the engine calls once per page.
 * @param deps - platform ports (the origin the module and the model are served from).
 * @returns A loader that resolves the feature-extraction pipeline, or null when it is unavailable.
 */
export function createVectorLoader(deps: MemoryDeps): () => Promise<VectorPipe | null> {
  return async function loadVectorPipe(): Promise<VectorPipe | null> {
    const origin = deps.locationOrigin();
    const mod: TransformersModule = await import(new URL("/models/tf/transformers.min.js", origin).href);
    const env = mod.env;
    env.allowRemoteModels = true;
    env.remoteHost = (origin ? origin : "") + "/models";
    env.remotePathTemplate = "{model}/";
    env.useBrowserCache = true;
    env.allowLocalModels = false;
    try {
      env.backends.onnx.wasm.wasmPaths = (origin ? origin : "") + "/models/tf/";
    } catch (e) {
      // a build without an onnx backend still answers through the default wasm path
    }
    return await mod.pipeline("feature-extraction", "Xenova/bge-small-zh-v1.5", { quantized: true });
  };
}
