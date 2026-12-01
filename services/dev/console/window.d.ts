/**
 * The one `Window` member the dev console slice reads that no other slice declares: the cleanup
 * pipeline probe the inspector's 清洗管线 tab asks for.
 *
 * It is declared here rather than in core/host-api.ts because only this slice reads it; the source
 * is services/chat/pipeline.ts, published under the frozen `__pipeline` name by its own wiring.
 */
import type { PipelineTraceResult } from "../../chat/pipeline";

declare global {
  interface Window {
    /** services/chat/pipeline.ts' trace probe (tooling/l0/wiring/pipeline.js). The adapter also
     *  republishes the captured strip-function table, which the console's pipeline tab compares. */
    pipelineSvc?: {
      trace(raw: unknown, opts?: Record<string, unknown>): PipelineTraceResult;
      stripFns: ReturnType<typeof import("../../chat/pipeline").createPipeline>["stripFns"];
    } | null;
  }
}

export {};
