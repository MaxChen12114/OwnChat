/**
 * The debounce queue: the two timers that fold a burst of sends into one reply, the busy retry, and
 * the three-branch answer plan (single conversation / @-mentioned cast / random online character).
 *
 * Two states a naive debounce gets wrong, both live here:
 *  - a burst of sends must keep resetting one timer (not pile up replies), which is why every
 *    `queueSend` clears both timers before arming a fresh pair;
 *  - a conversation that is still answering must retry instead of dropping the queued turn, hence
 *    the `PACING_BUSY_RETRY_MS` self-rescheduling timer inside `fireReply`'s firing path.
 *
 * The queue owns no DOM: the typing row is a separate factory and the transcript belongs to the host.
 *
 * @module services/ui/pacing/queue
 */
import {
  PACING_BUSY_RETRY_MS,
  PACING_LS_DELAY,
  PACING_LS_ENABLED,
  PACING_LS_GROUP_ONLINE,
  pacingDelayFrom,
  pacingDedupeCards,
  pacingEnabledFrom,
  pacingGroupOnlineMode,
  pacingPickOnlineCard,
  pacingReplyPlan,
  pacingShouldQueue,
  pacingTiming,
  type PacingMode,
} from "../pacing";
import type { PacingCard, PacingDeps, PacingInput } from "./deps";
import type { PacingTypingRow } from "./typing";

/** The host ports one queue runs on; every member is required here — the host fills defaults. */
export interface PacingQueuePorts {
  getInput(): PacingInput | null;
  attCount(): number;
  pushUser(text: string): void;
  afterQueue(): void;
  isGroupChatActive(): boolean;
  parseAtMentions(text: string): PacingCard[];
  getActiveCard(): PacingCard | null;
  isConvBusy(convId: string): boolean;
  activeConvId(): string;
  sendOne(options: { allowEmptyText: boolean; asCard?: PacingCard | null }): Promise<unknown>;
  runAutoRelay(reply: unknown, speaker: PacingCard | null): void;
}

/** The queue's outward surface: the public sends plus the test-only pending snapshot. */
export interface PacingQueue {
  pacingEnabled(): boolean;
  pacingBaseDelay(): number;
  groupOnlineMode(): PacingMode;
  queueSend(): void;
  fireReply(targets: PacingCard[] | null): Promise<unknown>;
  clearPendingTimers(): void;
  debugPending(): { timer: boolean; typingTimer: boolean; targets: PacingCard[] | null };
}

/**
 * Build the debounce queue over one page, one typing row and one conversation's host ports.
 * @param deps - page ports (storage, timers, scene cast).
 * @param typing - the typing-row controller that shares this queue's lifecycle.
 * @param ports - the host's conversation ports.
 */
export function createPacingQueue(
  deps: PacingDeps,
  typing: PacingTypingRow,
  ports: PacingQueuePorts,
): PacingQueue {
  function pacingEnabled(): boolean {
    return pacingEnabledFrom(deps.storageGet(PACING_LS_ENABLED));
  }
  function pacingBaseDelay(): number {
    return pacingDelayFrom(deps.storageGet(PACING_LS_DELAY));
  }
  function groupOnlineMode(): PacingMode {
    return pacingGroupOnlineMode(deps.storageGet(PACING_LS_GROUP_ONLINE));
  }

  let pendingTimer: number | null = null;
  let pendingTypingTimer: number | null = null;
  let pendingTargets: PacingCard[] | null = null;

  function clearPendingTimers(): void {
    if (pendingTimer) {
      deps.clearTimeout(pendingTimer);
      pendingTimer = null;
    }
    if (pendingTypingTimer) {
      deps.clearTimeout(pendingTypingTimer);
      pendingTypingTimer = null;
    }
  }

  function queueSend(): void {
    const inputEl = ports.getInput();
    const raw = inputEl!.value.trim();
    if (!pacingShouldQueue(raw, ports.attCount())) return;
    if (ports.isGroupChatActive()) {
      const mentioned = ports.parseAtMentions(raw);
      if (mentioned.length) pendingTargets = pacingDedupeCards((pendingTargets || []).concat(mentioned));
    }
    ports.pushUser(raw);
    ports.afterQueue();
    clearPendingTimers();
    typing.hideTyping();
    const timing = pacingTiming(pacingBaseDelay(), () => Math.random());
    pendingTypingTimer = deps.setTimeout(() => {
      typing.showTyping();
    }, timing.typingAt);
    pendingTimer = deps.setTimeout(function fire(): void {
      if (ports.isConvBusy(ports.activeConvId())) {
        pendingTimer = deps.setTimeout(fire, PACING_BUSY_RETRY_MS);
        return;
      }
      clearPendingTimers();
      typing.hideTyping();
      const targets = pendingTargets;
      pendingTargets = null;
      fireReply(targets);
    }, timing.delay);
  }

  async function fireReply(targets: PacingCard[] | null): Promise<unknown> {
    const plan = pacingReplyPlan({
      group: ports.isGroupChatActive(),
      targets: targets,
      mode: groupOnlineMode(),
      activeCard: ports.getActiveCard(),
      cards: deps.sceneCards(),
      rand: () => Math.random(),
    });
    if (!plan.relay) return ports.sendOne({ allowEmptyText: true });
    let reply: unknown = null;
    for (let i = 0; i < plan.cards.length; i++) {
      if (i > 0 && !ports.isGroupChatActive()) break;
      const card = plan.cards[i];
      const r = card
        ? await ports.sendOne({ allowEmptyText: true, asCard: card })
        : await ports.sendOne({ allowEmptyText: true });
      if (i > 0 && r == null) break;
      reply = r;
    }
    if (reply != null) ports.runAutoRelay(reply, plan.speaker);
    return reply;
  }

  function debugPending(): { timer: boolean; typingTimer: boolean; targets: PacingCard[] | null } {
    return { timer: !!pendingTimer, typingTimer: !!pendingTypingTimer, targets: pendingTargets };
  }

  return { pacingEnabled, pacingBaseDelay, groupOnlineMode, queueSend, fireReply, clearPendingTimers, debugPending };
}
