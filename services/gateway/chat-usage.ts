/**
 * Token counts as Chat reports them, and the two conversions the Chat paths need: into the IR
 * (with the cache fields spread across a dozen vendor spellings) and back into a Chat body.
 * @module services/gateway/chat-usage
 */

import { newUsage, type Usage } from "./ir.ts";
import { fitPrompt, isNil, isRecord, num, optNum, prompt, type PromptCount } from "./ir-core.ts";
import { quotaModel } from "./wire.ts";

/** A Chat usage object. Ported from internal/gateway/chat.go:cUsage. */
export interface CUsage {
  readonly PromptTokens: number;
  readonly CompletionTokens: number;
  readonly TotalTokens: number;
  readonly PromptTokensDetails: { readonly CachedTokens: number; readonly CacheWriteTokens: number } | undefined;
  readonly CompletionTokensDetails: { readonly ReasoningTokens: number } | undefined;
  readonly ReasoningTokens: number;
  readonly PromptCacheHitTokens: number;
  readonly CachedTokens: number;
  readonly NumCachedTokens: number;
  readonly CacheReadInputTokens: number;
  readonly CacheCreationInputTokens: number;
  readonly Credit: number | undefined;
  readonly Quota: unknown;
  readonly MagpieDeferred: { readonly PromptTokens: number; readonly CompletionTokens: number; readonly CachedTokens: number; readonly CacheWriteTokens: number } | undefined;
  readonly MagpieEstimated: { readonly PromptTokens: number; readonly CompletionTokens: number } | undefined;
  readonly MagpieCacheUnknown: boolean;
}

/** Read a Chat usage object from an unknown JSON value. Ported from internal/gateway/chat.go:cUsage. */
export function readCUsage(raw: unknown): CUsage {
  const u = isRecord(raw) ? raw : {};
  const ptd = isRecord(u.prompt_tokens_details) ? u.prompt_tokens_details : undefined;
  const ctd = isRecord(u.completion_tokens_details) ? u.completion_tokens_details : undefined;
  const d = isRecord(u.magpie_deferred) ? u.magpie_deferred : undefined;
  const e = isRecord(u.magpie_estimated) ? u.magpie_estimated : undefined;
  return {
    PromptTokens: num(u.prompt_tokens),
    CompletionTokens: num(u.completion_tokens),
    TotalTokens: num(u.total_tokens),
    PromptTokensDetails: ptd === undefined ? undefined : { CachedTokens: num(ptd.cached_tokens), CacheWriteTokens: num(ptd.cache_write_tokens) },
    CompletionTokensDetails: ctd === undefined ? undefined : { ReasoningTokens: num(ctd.reasoning_tokens) },
    ReasoningTokens: num(u.reasoning_tokens),
    PromptCacheHitTokens: num(u.prompt_cache_hit_tokens),
    CachedTokens: num(u.cached_tokens),
    NumCachedTokens: num(u.num_cached_tokens),
    CacheReadInputTokens: num(u.cache_read_input_tokens),
    CacheCreationInputTokens: num(u.cache_creation_input_tokens),
    Credit: optNum(u.credit),
    Quota: u.quota,
    MagpieDeferred: d === undefined ? undefined : {
      PromptTokens: num(d.prompt_tokens), CompletionTokens: num(d.completion_tokens),
      CachedTokens: num(d.cached_tokens), CacheWriteTokens: num(d.cache_write_tokens),
    },
    MagpieEstimated: e === undefined ? undefined : { PromptTokens: num(e.prompt_tokens), CompletionTokens: num(e.completion_tokens) },
    MagpieCacheUnknown: num(u.magpie_cache_unknown) !== 0 || u.magpie_cache_unknown === true,
  };
}

/** cUsage as an IR Usage, ignoring the whole-prompt flag. Ported from internal/gateway/chat.go:cUsage.usage. */
export function cUsageValue(u: CUsage): Usage {
  return counted(u).usage;
}

/** cUsage as an IR Usage and whether prompt_tokens took in its cache. Ported from internal/gateway/chat.go:cUsage.counted. */
export function counted(u: CUsage): { usage: Usage; whole: boolean } {
  let out: Usage = { ...newUsage(), Output: u.CompletionTokens, cacheUnknown: u.MagpieCacheUnknown };
  if (u.PromptTokensDetails !== undefined) {
    out = { ...out, CacheRead: u.PromptTokensDetails.CachedTokens, CacheWrite: u.PromptTokensDetails.CacheWriteTokens };
  }
  for (const n of [u.PromptCacheHitTokens, u.CachedTokens, u.NumCachedTokens]) {
    if (out.CacheRead === 0) out = { ...out, CacheRead: n };
  }
  let whole = true;
  if (out.CacheRead === 0 && out.CacheWrite === 0) {
    out = { ...out, CacheRead: u.CacheReadInputTokens, CacheWrite: u.CacheCreationInputTokens };
    whole = u.PromptTokens >= out.CacheRead + out.CacheWrite;
  }
  out = { ...out, Input: whole ? Math.max(u.PromptTokens - out.CacheRead - out.CacheWrite, 0) : u.PromptTokens };
  if (u.CompletionTokensDetails !== undefined) out = { ...out, Reasoning: u.CompletionTokensDetails.ReasoningTokens };
  if (out.Reasoning === 0) out = { ...out, Reasoning: u.ReasoningTokens };
  if (u.Credit !== undefined && u.Credit >= 0) out = { ...out, Credits: u.Credit };
  out = { ...out, Counted: quotaModel(u.Quota) };
  const d = u.MagpieDeferred;
  if (d !== undefined && d.PromptTokens + d.CompletionTokens > 0) {
    out = {
      ...out,
      Deferred: {
        ...newUsage(),
        Input: Math.max(d.PromptTokens - d.CachedTokens - d.CacheWriteTokens, 0),
        Output: d.CompletionTokens, CacheRead: d.CachedTokens, CacheWrite: d.CacheWriteTokens,
      },
    };
  }
  const e = u.MagpieEstimated;
  if (e !== undefined && e.PromptTokens + e.CompletionTokens > 0) {
    out = { ...out, Estimated: { ...newUsage(), Input: Math.max(e.PromptTokens, 0), Output: Math.max(e.CompletionTokens, 0) } };
  }
  return { usage: out, whole };
}

/** A chunk's usage as the reply's so far. Ported from internal/gateway/chat.go:cUsage.streamed. */
export function cUsageStreamed(u: CUsage, p: PromptCount): Usage {
  const got = counted(u);
  return got.whole ? fitPrompt(p, got.usage, u.PromptTokens) : got.usage;
}

/** An IR Usage in Chat's shape. Ported from internal/gateway/chat.go:Usage.chat. */
export function usageChat(u: Usage): Readonly<Record<string, unknown>> {
  const input = prompt(u);
  return {
    prompt_tokens: input,
    completion_tokens: u.Output,
    total_tokens: input + u.Output,
    prompt_tokens_details: { cached_tokens: u.CacheRead, cache_write_tokens: u.CacheWrite },
    completion_tokens_details: { reasoning_tokens: u.Reasoning },
  };
}

/** Whether a usage object was sent at all. Mirrors the KUsage guard in chat.go:decode. */
export function usageWasSent(raw: unknown): boolean {
  if (!isRecord(raw)) return false;
  return num(raw.prompt_tokens) > 0 || num(raw.completion_tokens) > 0 || !isNil(raw.magpie_deferred) || !isNil(raw.credit);
}
