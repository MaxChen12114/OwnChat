/**
 * Structural parsing and phase ordering for model-authored intents.
 *
 * The parser is the boundary between untrusted JSON and the engine's typed intent union: it checks
 * shape, faction membership, text/ref types and number ranges, but never gameplay validity (that is
 * the tick's job). Keeping the phase table here means the orchestrator cannot accidentally sort a
 * declaration before the council speech that justified it.
 *
 * @module services/civ/intent
 */

import type { CivWorld, Copy, ProposalTerm, StateApi, SubmitResult, IntentApi } from "./types";

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (!isRecord(value)) return out;
  for (const key of Object.keys(value)) out[key] = Reflect.get(value, key);
  return out;
}

function textOf(value: unknown): string {
  return typeof value === "string" ? value : "";
}

function numOf(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function stringArray(value: unknown): string[] {
  const out: string[] = [];
  for (const item of Array.isArray(value) ? value : []) {
    if (typeof item === "string" && item.trim() !== "") out.push(item.trim());
  }
  return out;
}

function parseTerms(raw: unknown): { ok: boolean; error: Copy | null; terms: ProposalTerm[] } {
  if (raw === undefined || raw === null) return { ok: true, error: null, terms: [] };
  if (!Array.isArray(raw)) return { ok: false, error: { key: "civ.intent.termsArray" }, terms: [] };
  const terms: ProposalTerm[] = [];
  for (const item of raw) {
    const rec = recOf(item);
    const id = textOf(rec.id).trim();
    if (id === "") return { ok: false, error: { key: "civ.diplomacy.termMissingId" }, terms: [] };
    let params: Record<string, number | string> | undefined = undefined;
    if (rec.params !== undefined && rec.params !== null) {
      if (!isRecord(rec.params)) {
        return { ok: false, error: { key: "civ.intent.termParamsObject", params: { id } }, terms: [] };
      }
      const copy: Record<string, number | string> = {};
      const paramsRec = recOf(rec.params);
      for (const key of Object.keys(paramsRec)) {
        const value = paramsRec[key];
        if (typeof value !== "number" && typeof value !== "string") {
          return {
            ok: false,
            error: { key: "civ.diplomacy.termParamType", params: { id, key } },
            terms: [],
          };
        }
        copy[key] = value;
      }
      params = copy;
    }
    terms.push({ id, params });
  }
  return { ok: true, error: null, terms };
}

function parseRefs(raw: unknown): { ok: boolean; error: Copy | null; refs: string[] | undefined } {
  if (raw === undefined || raw === null) return { ok: true, error: null, refs: undefined };
  if (!Array.isArray(raw)) return { ok: false, error: { key: "civ.channels.refsArray" }, refs: undefined };
  const refs: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") {
      return { ok: false, error: { key: "civ.channels.refNotString" }, refs: undefined };
    }
    const ref = item.trim();
    if (ref === "") return { ok: false, error: { key: "civ.channels.refEmpty" }, refs: undefined };
    refs.push(ref);
  }
  return { ok: true, error: null, refs };
}

function parseChannel(raw: unknown): { ok: boolean; error: Copy | null; channel: "council" | "envoy" | undefined } {
  if (raw === undefined || raw === null) return { ok: true, error: null, channel: undefined };
  if (raw === "council" || raw === "envoy") return { ok: true, error: null, channel: raw };
  return { ok: false, error: { key: "civ.intent.channelInvalid" }, channel: undefined };
}

function fail(error: Copy): SubmitResult {
  return { ok: false, error, intent: null };
}

/** Structural parser for model-authored JSON. Gameplay validity is checked when the tick runs. */
function parseIntent(raw: unknown, world: CivWorld, stateApi: StateApi): SubmitResult {
  if (!isRecord(raw)) return fail({ key: "civ.intent.notObject" });
  const rec = recOf(raw);
  const type = textOf(rec.type).trim();
  const faction = textOf(rec.faction).trim();
  if (faction === "") return fail({ key: "civ.intent.missingFaction" });
  if (stateApi.faction(world, faction) === null) return fail({ key: "civ.intent.unknownFaction", params: { id: faction } });
  const refsResult = parseRefs(rec.refs);
  if (!refsResult.ok) return fail(refsResult.error);
  const refs = refsResult.refs;

  if (type === "council_speech") {
    const text = textOf(rec.text).trim();
    if (text === "") return fail({ key: "civ.intent.councilNeedsText" });
    return { ok: true, error: null, intent: { type: "council_speech", faction, text, refs } };
  }
  if (type === "envoy") {
    const to = textOf(rec.to).trim();
    const text = textOf(rec.text).trim();
    if (to === "") return fail({ key: "civ.intent.envoyNeedsTo" });
    if (to === faction) return fail({ key: "civ.channels.selfEnvoy" });
    if (text === "") return fail({ key: "civ.intent.envoyNeedsText" });
    if (stateApi.faction(world, to) === null) return fail({ key: "civ.intent.unknownRecipient", params: { id: to } });
    return { ok: true, error: null, intent: { type: "envoy", faction, to, text, refs } };
  }
  if (type === "bloc_create") {
    const name = textOf(rec.name).trim();
    if (name === "") return fail({ key: "civ.intent.blocCreateNeedsName" });
    return { ok: true, error: null, intent: { type: "bloc_create", faction, name, members: stringArray(rec.members) } };
  }
  if (type === "bloc_invite") {
    const blocId = textOf(rec.blocId).trim();
    if (blocId === "") return fail({ key: "civ.intent.blocInviteNeedsId" });
    return { ok: true, error: null, intent: { type: "bloc_invite", faction, blocId, members: stringArray(rec.members) } };
  }
  if (type === "bloc_leave") {
    const blocId = textOf(rec.blocId).trim();
    if (blocId === "") return fail({ key: "civ.intent.blocLeaveNeedsId" });
    return { ok: true, error: null, intent: { type: "bloc_leave", faction, blocId } };
  }
  if (type === "bloc_expel") {
    const blocId = textOf(rec.blocId).trim();
    const member = textOf(rec.member).trim();
    if (blocId === "") return fail({ key: "civ.intent.blocExpelNeedsId" });
    if (member === "") return fail({ key: "civ.intent.blocExpelNeedsMember" });
    return { ok: true, error: null, intent: { type: "bloc_expel", faction, blocId, member } };
  }
  if (type === "bloc_message") {
    const blocId = textOf(rec.blocId).trim();
    const text = textOf(rec.text).trim();
    if (blocId === "") return fail({ key: "civ.intent.blocMessageNeedsId" });
    if (text === "") return fail({ key: "civ.intent.blocMessageNeedsText" });
    return { ok: true, error: null, intent: { type: "bloc_message", faction, blocId, text, refs } };
  }
  if (type === "propose" || type === "offer_peace") {
    const to = textOf(rec.to).trim();
    if (to === "") return fail({ key: "civ.intent.proposeNeedsTo", params: { type } });
    if (to === faction) return fail({ key: "civ.diplomacy.selfProposal" });
    if (stateApi.faction(world, to) === null) {
      return fail({ key: "civ.intent.unknownProposalTarget", params: { id: to } });
    }
    const termsResult = parseTerms(rec.terms);
    if (!termsResult.ok) return fail(termsResult.error);
    const channelResult = parseChannel(rec.channel);
    if (!channelResult.ok) return fail(channelResult.error);
    const kind = type === "offer_peace" ? "peace" : textOf(rec.kind).trim();
    if (kind === "") return fail({ key: "civ.intent.proposeNeedsKind" });
    if (type === "offer_peace" && termsResult.terms.length === 0) {
      return fail({ key: "civ.intent.offerPeaceNeedsTerms" });
    }
    return {
      ok: true,
      error: null,
      intent: {
        type: type === "offer_peace" ? "offer_peace" : "propose",
        faction,
        to,
        kind,
        terms: termsResult.terms,
        channel: channelResult.channel,
        refs,
      },
    };
  }
  if (type === "respond") {
    const proposalId = textOf(rec.proposalId).trim();
    if (proposalId === "") return fail({ key: "civ.intent.respondNeedsProposalId" });
    if (typeof rec.accept !== "boolean") return fail({ key: "civ.intent.respondNeedsAccept" });
    const channelResult = parseChannel(rec.channel);
    if (!channelResult.ok) return fail(channelResult.error);
    return {
      ok: true,
      error: null,
      intent: {
        type: "respond",
        faction,
        proposalId,
        accept: rec.accept,
        reason: textOf(rec.reason),
        channel: channelResult.channel,
        refs,
      },
    };
  }
  if (type === "declare_war") {
    const to = textOf(rec.to).trim();
    if (to === "") return fail({ key: "civ.intent.declareWarNeedsTo" });
    if (to === faction) return fail({ key: "civ.war.selfTarget" });
    if (stateApi.faction(world, to) === null) {
      return fail({ key: "civ.intent.unknownWarTarget", params: { id: to } });
    }
    const casusBelli = textOf(rec.casusBelli).trim();
    return {
      ok: true,
      error: null,
      intent: { type: "declare_war", faction, to, casusBelli: casusBelli === "" ? undefined : casusBelli, refs },
    };
  }
  if (type === "attack") {
    const to = textOf(rec.to).trim();
    if (to === "") return fail({ key: "civ.intent.attackNeedsTo" });
    if (stateApi.faction(world, to) === null) {
      return fail({ key: "civ.intent.unknownAttackTarget", params: { id: to } });
    }
    return { ok: true, error: null, intent: { type: "attack", faction, to } };
  }
  if (type === "recruit") {
    const amount = numOf(rec.amount);
    if (amount === null || !Number.isInteger(amount) || amount <= 0) {
      return fail({ key: "civ.intent.recruitNeedsAmount" });
    }
    return { ok: true, error: null, intent: { type: "recruit", faction, amount } };
  }
  return fail({ key: "civ.intent.unknownType", params: { type } });
}

function phaseOf(type: string): number {
  if (
    type === "council_speech" ||
    type === "envoy" ||
    type === "bloc_create" ||
    type === "bloc_invite" ||
    type === "bloc_leave" ||
    type === "bloc_expel" ||
    type === "bloc_message"
  ) {
    return 1;
  }
  if (type === "propose" || type === "respond" || type === "offer_peace") return 2;
  if (type === "declare_war" || type === "attack") return 3;
  if (type === "recruit") return 4;
  return 9;
}
export function createIntent(): IntentApi {
  return { parse: parseIntent, phaseOf };
}
