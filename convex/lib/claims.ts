// Who has an assignment when nobody is watching. An agent that started by itself
// holds it with a numbered claim, and keeps it by checking in. The number is
// what makes an older run harmless: whatever it still sends is refused, also
// when it carries the same name and the same sign-in as the run that has it now.
import type { Doc } from "../_generated/dataModel";
import { isClosedState } from "./projects";

type Item = Doc<"work_items">;
export type Hold = NonNullable<Item["hold"]>;
/** The claim a running agent sends along with everything it does. */
export interface Claim { item: string; n: number }

/** An agent that has not checked in for this long cannot be reached; another may carry on. */
export const HOLD_MS = 30 * 60_000;
/** Runs in a row that ended without finishing, before a person has to look. */
export const MAX_TRIES = 3;

/** The run that has it, or had it last and left it in good order. Any change of hands makes an older hold worthless by itself. */
export const holdOf = (i: Pick<Item, "hold" | "ownerActor" | "claimedAt" | "state">): Hold | undefined =>
  i.hold && i.hold.actor === i.ownerActor && i.hold.since === i.claimedAt && !isClosedState(i.state) ? i.hold : undefined;
/** The run that has it now. Whether it can still be reached is another question. */
export const runOf = (i: Parameters<typeof holdOf>[0]): Hold | undefined => { const h = holdOf(i); return h && h.ended === undefined ? h : undefined; };
export const reachable = (h: Hold | undefined, now: number): boolean => !!h && h.ended === undefined && h.until > now;
/** Whether this caller is that very run. */
export const isRun = (h: Hold, item: { itemId: string }, c: { login: string; claim?: Claim }): boolean =>
  c.claim?.item === item.itemId && c.claim.n === h.claim && c.login === h.login;
/** A caller that names a claim which no longer has the assignment. */
export const isStale = (item: Item, c: { login: string; claim?: Claim }): boolean => {
  if (c.claim?.item !== item.itemId || isClosedState(item.state)) return false;
  const run = runOf(item);
  return !run || !isRun(run, item, c);
};

/** `X-Lattice-Claim: <assignment>:<number>` */
export function readClaim(raw: string | null | undefined): Claim | undefined {
  const m = /^([a-z0-9]{1,40}):(\d{1,12})$/.exec(raw?.trim() ?? "");
  return m ? { item: m[1]!, n: Number(m[2]) } : undefined;
}
