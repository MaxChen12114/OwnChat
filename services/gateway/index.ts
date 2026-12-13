/**
 * Gateway protocol layer: one IR and four wire translations, all pure and port-injected.
 * Re-exports are grouped by the Go file they were ported from so a caller can find the origin.
 * @license MIT (ported from yetone/magpie; see THIRD_PARTY.md)
 * @module services/gateway/index
 */

export * from "./ir.ts";
export {
  isRecord, arr, str, num, bool, optNum, optStr, strings, isNil, parseJson, jsonText, hasKeys,
  imagePart, attachmentText, sealedBy, hasCalls, joinSplitCalls, saidAnything, argsOf, argsString,
  parseArgs, textOf, systemTexts, lastUserTexts, stringOrText, toolLoadedText, toolOutput, emptyPart,
  advisedAs, cacheNotCounted, real, billed, prompt, fitPrompt, addUsage, Collector, event,
  effortOf, effortAliases, effortRank, byStrength, fitEffort, budgetOf, thinkingBudget, effortOfBudget,
} from "./ir-core.ts";
export type { PromptCount } from "./ir-core.ts";

export {
  formatName, skipSignature, openAIFormat, formatSchema, inSystem, responseInstructions,
  reasoningText, textSignature, textSigDetail, googleSignature, googleExtra, signedID, unsignedID,
  liftMessageTools, shapeChatTools, chatEffort, aiStudioThinking, chatGoogleTool, snakeToCamel,
  sortedKeys, quotaModel, chatChoiceIndex,
} from "./wire.ts";

export {
  parseChat, readChat, chatParts, chatFile, videoPart, isVideo, isAudio, mediaTypeOf,
} from "./chat.ts";
export {
  chatDetail, responsesDetail, chatImage, dataURL, joinTexts, kimiOfficialHost,
  chatWantsReasoning, chatReplaysReasoning, aiStudioHost, geminiCompat, boundCallID, openAIHost,
  toolMsgID, contentText, emptyAssistant, silentAssistant, joinedUserContent,
  withoutSilentAssistants, pairToolMessages, buildChat, renderChat, stopToChat, stopFromChat,
} from "./chat-body.ts";
export { cUsageValue, counted, cUsageStreamed, usageChat, readCUsage, usageWasSent } from "./chat-usage.ts";
export { ChatDecoder, MdCode, JsonWhole, afterThought, partsText } from "./chat-decode.ts";
export { ChatEncoder } from "./chat-encode.ts";

export {
  geminiCamel, camelKeys, genReadOrBuilt, googleSearchTools, googleToolNames, googleTools,
  geminiText, functionResponseParts, functionResponseText, firstJSON, jsonSchema, parseGemini,
  thinkingEffort, geminiBodyEffort, geminiParts,
} from "./gemini.ts";
export {
  stopToGemini, usageGemini, grounding, geminiModel, buildCodeAssistSent, geminiRequest,
  buildGemini, GeminiEncoder, renderGemini,
} from "./gemini-body.ts";
// The reply half of internal/gateway/codeassist.go's decoder: a Gemini upstream's answer read
// back into the IR. gemini-body.ts writes one; without this, a Gemini-native key sends but never
// receives.
export {
  CodeAssistDecoder, GeminiDecoder, decodeGemini, decodeGeminiChunk, decodeGeminiStream, stopFromGemini,
  blockReasonStop, toolOfCall, ranCode, callMarker, geminiNamespace,
} from "./gemini-decode.ts";
export type { GeminiChunk, GeminiCandidate, GeminiContent, ResultDelta } from "./gemini-decode.ts";

export {
  readARequest, askedCacheTTL, cacheTTL, turnEffort, readAdvised, parseAnthropic, readBlock,
  advisorTool,
} from "./anthropic.ts";
export {
  anthropicIDMark, safeCallID, rawCallID, anthropicOutID, anthropicInID, anthropicID,
} from "./anthropic-ids.ts";
export {
  ephemeral, cacheMark1h, cacheMark, addedMark, objectSchema, imageBlock, interruptedTool,
  resultSaid, blocksCallsLast, pairToolBlocks, buildAnthropic, anthropicBody,
} from "./anthropic-body.ts";
export type { ABlock, ARequest } from "./anthropic.ts";
export type { ACacheCreation, AOutputDetails, ACounts, AIteration, AUsage } from "./anthropic-decode.ts";
export type { AMessage } from "./anthropic-body.ts";
export {
  countsUsage, anthropicUsage, toAnthropicUsage, stopFromAnthropic, stopToAnthropic,
  anthropicStop, fullInput, decodeAnthropic, AnthropicDecoder,
} from "./anthropic-decode.ts";
export {
  searchResultBlock, adviceBlock, Citer, citedBlocks, AnthropicEncoder, renderAnthropic,
} from "./anthropic-encode.ts";

// Redaction, masking, routing, affinity and hooks, grouped by the Go package they came from.
export * from "./redact/index.ts";
export {
  Blocks, beginHooks, HookRegistry, masking, requestLimit, eventLimit, ErrUnmasked,
  type Info, type Caller, type Reject, type To, type AccountInfo, type HookHit,
  type JsHooks, type Agent, type Run, type HookPorts, type HookContext, type MaskerPort,
} from "./hooks.ts";
export {
  Wanted, ModelWanted, waitFor, defaultWait, strictWait, behindAge, handBack, GatewayMasker,
  type MaskSettings, type Masker, type MaskContext, type MaskPorts, type LocalModelPort,
  type ModelFindResult,
} from "./masking.ts";
export * from "./routes/index.ts";
export * from "./affinity.ts";
