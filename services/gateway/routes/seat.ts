/**
 * Seat is one route of a pool, as a strategy weighs it, and the routing names the built-in
 * strategies register under. Literal transcription of internal/routes/routes.go:Seat and the
 * constants read from internal/provider (whose files are outside the reference snapshot;
 * their values are reconstructed from the strategy comments).
 * @module services/gateway/routes/seat
 */

/** One route of a pool. Ported from internal/routes/routes.go:Seat; time.Time is an epoch millisecond number. */
export interface Seat {
  /** the account or key's rest key, the same for the same route from request to request */
  readonly Key: string;
  /** a subscription's account, not an API key */
  readonly Account: boolean;
  /** its allowance is known */
  readonly Known: boolean;
  /** an account not known yet that says what it has left as it answers */
  readonly Learns: boolean;
  /** the share of its allowance used that counts the model, 0-100 */
  readonly Used: number;
  /** Used is at LowShare or more for its budget windows alone */
  readonly WeekLow: boolean;
  /** when its windows renew, biggest first */
  readonly Soon: readonly number[];
  /** how many of Soon can no longer be used up before they renew */
  readonly Unreached: number;
  /** when the soonest of what it has left is lost, apart from renewals; 0 when not told */
  readonly Lapse: number;
  /** the share of its allowance, in points of Used, lost soon unspent */
  readonly Lapsing: number;
  /** its week left per hour until that renews; an account not known has a whole week */
  readonly Pace: number;
  /** its key's weight, at least 1 */
  readonly Weight: number;
  /** it rests after a failure now */
  readonly Resting: boolean;
  /** it rests because it is out of quota or credit, not a failure */
  readonly Spent: boolean;
  /** what magpie sent it lately, decayed by an hour's half-life */
  readonly Tokens: number;
  /** its model costs nothing on it */
  readonly Free: boolean;
  /** its account's plan is a free one */
  readonly FreePlan: boolean;
  /** an account that goes past its allowance on its credits */
  readonly Credits: boolean;
  /** its credits cost nothing to spend */
  readonly Trial: boolean;
  /** set to spend its credits before another account */
  readonly First: boolean;
  /** its provider is set to be used first */
  readonly Lead: boolean;
  /** time to first reply, ms */
  readonly TTFT: number;
  /** output tokens a second */
  readonly TPS: number;
  /** a prepaid wallet's balance */
  readonly Left: number;
  /** whose wallet Left is in */
  readonly LeftIn: string;
  /** what its model costs there is known */
  readonly Priced: boolean;
  /** cost of a million tokens in and out */
  readonly Cost: number;
  /** cost of a million read from the cache */
  readonly CacheCost: number;
  /** its model's context window, 0 when not known */
  readonly Window: number;
}

/** Go zero values of Seat. */
export function newSeat(key: string): Seat {
  return {
    Key: key, Account: false, Known: false, Learns: false, Used: 0, WeekLow: false, Soon: [],
    Unreached: 0, Lapse: 0, Lapsing: 0, Pace: 0, Weight: 1, Resting: false, Spent: false,
    Tokens: 0, Free: false, FreePlan: false, Credits: false, Trial: false, First: false, Lead: false,
    TTFT: 0, TPS: 0, Left: 0, LeftIn: "", Priced: false, Cost: 0, CacheCost: 0, Window: 0,
  };
}

/** Shares of an allowance past which an account is kept. Ported from internal/routes/strategies.go:LowShare/UsedShare. */
export const LowShare: number = 90;
/** provider.SpentShare, outside the snapshot; read at strategies.go:UsedShare/readyForNew. */
export const SpentShare: number = 100;
/** How much of a window is used up for a given routing. Stands in for provider.SpentShareOf. */
export function SpentShareOf(_routing: string): number {
  return SpentShare;
}

/** A point of the used share that lapsing soon must reach to send an account ahead. Ported from internal/routes/strategies.go:lapsingMin. */
export const lapsingMin: number = 0.1;

/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const OrderedName: string = "ordered";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const RotateName: string = "rotate";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const LeastUsedName: string = "least-used";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const PaceName: string = "pace";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const WeightedName: string = "weight";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const FreeFirstName: string = "free-first";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const FastestName: string = "fastest";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const CheapestName: string = "cheapest";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const DrainName: string = "drain";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const PaceDrainName: string = "pace-drain";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const FreeExpiringName: string = "free-expiring";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const FreeCheapestName: string = "free-cheapest";
/** The routing names of the built-in strategies, from internal/provider (outside the snapshot). */
export const SmallFirstName: string = "small-first";

/** Truncate a time to the hour, as time.Time.Truncate(time.Hour) does. */
export function hour(t: number): number {
  return t === 0 ? 0 : Math.floor(t / 3_600_000) * 3_600_000;
}

/** Compare two times, as time.Time.Compare does. */
export function compareTime(a: number, b: number): number {
  return a < b ? -1 : a > b ? 1 : 0;
}
