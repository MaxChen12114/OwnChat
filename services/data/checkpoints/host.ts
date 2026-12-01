/**
 * The live roleplay host: the sixteen getters/setters a checkpoint captures from and applies to.
 *
 * The three setters are the host hooks added for rollback: `appSvc.setSessionMessages`,
 * `multiSvc.setSceneIds`, `appSvc.setPriorSummary`. Capture is read-only; apply refuses while a turn
 * is live (`setSessionMessages` returns false). Every member keeps the old `if (svc && svc.member)`
 * guard and its empty fallback — a facade that has not mounted yet must read as "no value", never as
 * a throw.
 *
 * Why the summary is read from `convSummarySvc` and not `appSvc`: summaries became per-conversation
 * (services/conv/summary.ts), so the current conversation's summary is the one a restore returns to.
 * The *writer* is still the app hook, which mirrors the argument back into the service.
 * @module services/data/checkpoints/host
 */
import type { RoleplayHost } from "../checkpoints";
import type { CheckpointDeps } from "./deps";

/** A record value; used to read a card without an assertion. */
function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** `String(value || "")` for the four string state fields. */
function textOf(value: unknown): string {
  return String(value || "");
}

/**
 * Build the roleplay host over the resolved facades.
 * @param deps - the app/character/multi/summary getters.
 * @returns The host `captureRoleplay` / `applyRoleplay` read and write.
 */
export function createRoleplayHost(deps: CheckpointDeps): RoleplayHost {
  return {
    getMessages(): unknown[] {
      try {
        const app = deps.app();
        return app && app.getSessionMessages ? app.getSessionMessages() : [];
      } catch (e) {
        return [];
      }
    },
    setMessages(messages: unknown[]): void | boolean | Promise<void | boolean> {
      try {
        const app = deps.app();
        return app && app.setSessionMessages ? app.setSessionMessages(messages) : false;
      } catch (e) {
        return false;
      }
    },
    getActiveCharId(): string {
      try {
        const ch = deps.character();
        const card: unknown = ch && ch.getActiveCard ? ch.getActiveCard() : null;
        return isRecord(card) && card["id"] ? String(card["id"]) : "";
      } catch (e) {
        return "";
      }
    },
    setActiveCharId(id: string): void | Promise<void> {
      try {
        const ch = deps.character();
        if (ch && ch.setActiveId) ch.setActiveId(String(id || ""));
        // setActiveId refreshes in the background; wait for the new card before affection.
        if (ch && typeof ch.refresh === "function") return ch.refresh();
      } catch (e) {
        /* a card store that refuses the switch still lets the rest of the restore run */
      }
      return Promise.resolve();
    },
    getRelation(): string {
      try {
        const ch = deps.character();
        return ch && ch.getActiveRelation ? textOf(ch.getActiveRelation()) : "";
      } catch (e) {
        return "";
      }
    },
    setRelation(value: string): void {
      try {
        const ch = deps.character();
        if (ch && ch.setActiveRelation) ch.setActiveRelation(String(value || ""));
      } catch (e) {
        /* best effort, like the old wiring */
      }
    },
    getEmotion(): string {
      try {
        const ch = deps.character();
        return ch && ch.getActiveEmotion ? textOf(ch.getActiveEmotion()) : "";
      } catch (e) {
        return "";
      }
    },
    setEmotion(value: string): void {
      try {
        const ch = deps.character();
        if (ch && ch.setActiveEmotion) ch.setActiveEmotion(String(value || ""));
      } catch (e) {
        /* best effort */
      }
    },
    getAffection(): number | null {
      try {
        const ch = deps.character();
        const v: unknown = ch && ch.getActiveAffection ? ch.getActiveAffection() : null;
        return typeof v === "number" && Number.isFinite(v) ? v : null;
      } catch (e) {
        return null;
      }
    },
    setAffection(value: number | null): void | Promise<void> {
      try {
        const ch = deps.character();
        if (ch && ch.setActiveAffection) ch.setActiveAffection(value);
      } catch (e) {
        /* best effort */
      }
      return Promise.resolve();
    },
    getSceneIds(): string[] {
      try {
        const multi = deps.multi();
        const ids: unknown = multi && multi.getSceneIds ? multi.getSceneIds() : [];
        return Array.isArray(ids) ? ids : [];
      } catch (e) {
        return [];
      }
    },
    setSceneIds(ids: string[]): void {
      try {
        const multi = deps.multi();
        if (multi && multi.setSceneIds) multi.setSceneIds(ids);
      } catch (e) {
        /* best effort */
      }
    },
    getPriorSummary(): string {
      // Summaries are per conversation now (services/conv/summary.ts); capture the current one.
      try {
        const app = deps.app();
        const id: unknown = app && app.getActiveConvId ? app.getActiveConvId() : "";
        const summary = deps.summary();
        return summary && summary.load && id ? textOf(summary.load(id)) : "";
      } catch (e) {
        return "";
      }
    },
    setPriorSummary(text: string): void {
      try {
        const app = deps.app();
        if (app && app.setPriorSummary) app.setPriorSummary(String(text || ""));
      } catch (e) {
        /* best effort */
      }
    },
  };
}
