/**
 * Replay: rebuild the `messages` / `summaries` projections from the event truth.
 *
 * Missing `turn/end` repair is replay-only and happens once: each repair carries `turnSeq`, so a
 * second replay sees the turn closed and appends nothing. Detection keeps a list of open turn
 * starts (not a single flag) so two unterminated turns are both repaired exactly once. The latest
 * summary event is restored into `summaries` in the same transaction, so a fresh database after an
 * import answers the same summary as the log.
 * @module services/session/events/replay
 */

import type { EventRecord, ReplayResult, SessionEventsDb } from "./types";
import type { EventRuntime } from "./ports";
import { EVT_INSERT, MSG_INSERT, SUMMARY_UPSERT, missingTurnEnds, projectEvents, projectRow } from "./projection";
import { errText, makeEvent, numOr, strOf } from "./values";

export interface EventReplayer {
  replay(convId: string): Promise<ReplayResult>;
}

export function createReplay(rt: EventRuntime, readEvents: (convId: string) => Promise<EventRecord[]>): EventReplayer {
  async function replay(convId: string): Promise<ReplayResult> {
    const conv = strOf(convId);
    if (!conv) return { ok: false, error: "session-events: convId 不能为空" };
    let p: SessionEventsDb;
    try {
      p = rt.port();
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    let events: EventRecord[];
    try {
      events = await readEvents(conv);
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    const derived = projectEvents(events, false);
    const repairs = missingTurnEnds(events);
    // The latest summary event is the truth for the `summaries` projection; replay rebuilds it too
    // (a fresh database after import must answer the same summary as the event log).
    let summaryText = "";
    let summaryTs = 0;
    for (let i = 0; i < events.length; i++) {
      if (events[i].type !== "summary") continue;
      const text = strOf(events[i].payload["text"]).trim();
      if (text) {
        summaryText = text;
        summaryTs = numOr(events[i].payload["ts"], events[i].ts) || events[i].ts;
      }
    }
    let lastSeq = 0;
    for (let i = 0; i < events.length; i++) if (events[i].seq > lastSeq) lastSeq = events[i].seq;
    const repairEvents: EventRecord[] = [];
    for (let i = 0; i < repairs.length; i++) {
      const seq = lastSeq + i + 1;
      repairEvents.push(makeEvent(conv, "turn/end", {
        repair: true, reason: "missing-turn-end", turnSeq: repairs[i],
      }, seq, rt.now()));
    }
    try {
      await p.transaction(function (tx) {
        for (let i = 0; i < repairEvents.length; i++) {
          const evt = repairEvents[i];
          tx.exec(EVT_INSERT, [evt.id, evt.convId, evt.seq, evt.type, JSON.stringify(evt.payload), evt.ts]);
        }
        tx.exec("DELETE FROM messages WHERE conv_id = ?", [conv]);
        tx.exec("DELETE FROM summaries WHERE conv_id = ?", [conv]);
        if (summaryText) tx.exec(SUMMARY_UPSERT, [conv, summaryText, summaryTs || rt.now()]);
        for (let i = 0; i < derived.length; i++) {
          const evt: EventRecord = {
            id: "", convId: conv, seq: numOr(derived[i]["seq"], 0),
            type: strOf(derived[i]["role"]) === "user" ? "user/message"
              : (strOf(derived[i]["role"]) === "tool" ? "tool/result" : "assistant/message"),
            payload: derived[i], ts: numOr(derived[i]["ts"], 0) || rt.now(),
          };
          projectRow(tx, evt, MSG_INSERT);
        }
      });
    } catch (e) {
      return { ok: false, error: errText(e) };
    }
    return {
      ok: true, messages: derived.length, repaired: repairEvents.length,
      lastSeq: lastSeq + repairEvents.length,
    };
  }

  return { replay: replay };
}
