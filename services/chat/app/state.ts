/**
 * Mutable state shared by the chat engine's factories.
 *
 * The old engine kept these as top-level `let`s in one 2,800-line IIFE, so any fragment could read
 * or overwrite any other's variable. They live in one object now: the field names are the old
 * identifiers, and passing this object is how a factory says "I use this state". Values that are
 * read once at boot (the switches) are initialised by the factory that owns their load order, not
 * here — reading them all up front would move localStorage reads across mounting steps.
 *
 * @module services/chat/app/state
 */
import type { ChatMessage } from "../context";
import type { TurnPartialStream } from "../../agent/turn-runtime";

export type PartialStream = TurnPartialStream;

export interface SteerMessage {
  role: string;
  content: unknown;
  [key: string]: unknown;
}

export interface ImageQueueItem {
  dataUrl: string;
  meta: Record<string, unknown>;
}

export interface AppState {
  session: ChatMessage[];
  currentMode: string;
  isSending: boolean;
  partialStream: PartialStream | null;
  currentController: AbortController | null;
  sendGen: number;
  tailGen: number;
  discardPartialFlag: boolean;
  agentSteerQueue: unknown[] | null;
  agentImageQueue: unknown[] | null;
  steerMsgs: WeakSet<object>;
  totalPromptTokens: number;
  totalCompletionTokens: number;
  totalInEstimate: number;
  totalOutEstimate: number;
  lastReqStats: unknown;
  useBuiltin: boolean;
  promptEnabled: boolean;
  thinkingOn: boolean;
  historyEnabled: boolean;
  priorSummary: string;
  autoBusy: boolean;
  compactPrevCostText: string;
}

/** One fresh state object per engine mount; never reused across pages. */
export function createAppState(): AppState {
  return {
    session: [],
    currentMode: "free",
    isSending: false,
    partialStream: null,
    currentController: null,
    sendGen: 0,
    tailGen: 0,
    discardPartialFlag: false,
    agentSteerQueue: null,
    agentImageQueue: null,
    steerMsgs: new WeakSet(),
    totalPromptTokens: 0,
    totalCompletionTokens: 0,
    totalInEstimate: 0,
    totalOutEstimate: 0,
    lastReqStats: null,
    useBuiltin: true,
    promptEnabled: true,
    thinkingOn: false,
    historyEnabled: true,
    priorSummary: "",
    autoBusy: false,
    compactPrevCostText: "",
  };
}
