// Entry points for the shared action list (lib/ops): `act` and `read` for the
// signed-in web page, `actAs` and `readAs` for the HTTP API, and the sweep.
import { ConvexError, v } from "convex/values";
import { internal } from "./_generated/api";
import { internalMutation, internalQuery, mutation, query, type MutationCtx, type QueryCtx } from "./_generated/server";
import { ACCESS_TTL_MS } from "./lib/access";
import { sweepAsks } from "./lib/asks";
import { automationOn, notify, OFFER_TTL_MS } from "./lib/coord";
import { DAY_MS } from "./lib/constants";
import { remember } from "./lib/remember";
import { Refused, runRead, runWrite } from "./lib/ops";
import { sweepRuns } from "./lib/ops/run";
import type { Caller, Outcome } from "./lib/ops/types";
import { fail } from "./lib/ops/types";
import { normalizeLogin } from "./lib/sanitize";
import { resolveSession } from "./lib/session";

const call = { op: v.string(), args: v.optional(v.any()) };
const who = { tenant: v.string(), login: v.string(), actor: v.string() };

async function viewer(ctx: QueryCtx | MutationCtx, session: string): Promise<Caller | null> {
  const s = await resolveSession(ctx, session, Date.now());
  if (s.state !== "ok" || !s.tenant) return null;
  return { tenant: s.tenant, login: s.login, actor: `${s.login}/web`, person: true, now: Date.now() };
}
const SIGNED_OUT = fail(401, "unauthorized", "You are signed out. Sign in again.");

/** Turns a refusal into a thrown error, which is how Convex undoes the writes before it. */
async function settle(run: () => Promise<Outcome>): Promise<Outcome> {
  try { return await run(); } catch (e) {
    if (e instanceof Refused) throw new ConvexError(e.outcome as never);
    throw e;
  }
}

export const read = query({
  args: { session: v.string(), ...call },
  handler: async (ctx, a): Promise<Outcome> => {
    const db = remember(ctx), me = await viewer(db, a.session);
    return me ? runRead(db, me, a.op, a.args) : SIGNED_OUT;
  },
});

export const act = mutation({
  args: { session: v.string(), ...call, key: v.optional(v.string()) },
  handler: async (ctx, a): Promise<Outcome> => {
    const me = await viewer(ctx, a.session);
    return me ? settle(() => runWrite(ctx, me, a.op, a.args, a.key)) : SIGNED_OUT;
  },
});

const claim = v.optional(v.object({ item: v.string(), n: v.number() }));
const agent = (a: { tenant: string; login: string; actor: string; now?: number; claim?: { item: string; n: number } }): Caller =>
  ({ tenant: a.tenant.trim().toLowerCase(), login: normalizeLogin(a.login), actor: a.actor, person: false, now: a.now ?? Date.now(), ...(a.claim ? { claim: a.claim } : {}) });

export const readAs = internalQuery({
  args: { ...who, ...call, claim, now: v.optional(v.number()) },
  handler: (ctx, a): Promise<Outcome> => runRead(remember(ctx), agent(a), a.op, a.args),
});
export const actAs = internalMutation({
  args: { ...who, ...call, claim, key: v.optional(v.string()), now: v.optional(v.number()) },
  handler: (ctx, a): Promise<Outcome> => settle(() => runWrite(ctx, agent(a), a.op, a.args, a.key)),
});

/** Every few minutes: late requests, lapsed offers, old receipts, expired access. */
export const sweep = internalMutation({
  args: { now: v.optional(v.number()) },
  handler: async (ctx, a) => {
    const now = a.now ?? Date.now(), done = { late: 0, offers: 0, receipts: 0, access: 0, asks: 0, quiet: 0 };
    const auto = (tenant: string) => ({ tenant, login: "lattice", actor: "lattice/auto", now });
    const due = await ctx.db.query("coord_requests").withIndex("by_state_due", (q) => q.eq("state", "open").lt("dueAt", now)).take(200);
    for (const r of due) {
      if (r.lateAt !== undefined || !(await automationOn(ctx, r.tenant, "chase"))) continue;
      await ctx.db.patch(r._id, { lateAt: now });
      await notify(ctx, auto(r.tenant), r.fromLogin, { kind: "late", itemId: r.otherItemId ?? r.itemId, needsYou: true, text: `${r.toLogin} has not confirmed: ${r.text} ${r.kind === "hand_over" ? "You can take it over now." : "Ask again, or choose another way."}` });
      done.late++;
    }
    for (const i of await ctx.db.query("work_items").withIndex("by_offer_at", (q) => q.gt("offer.at", 0).lt("offer.at", now - OFFER_TTL_MS)).take(200)) {
      const offer = i.offer!;
      await ctx.db.patch(i._id, { offer: undefined });
      await notify(ctx, auto(i.tenant), offer.by.split("/")[0], { kind: "offer_lapsed", itemId: i.itemId, text: `${offer.to} did not answer the offer of “${i.title}” within a day. It stays where it was.` });
      done.offers++;
    }
    for (const r of await ctx.db.query("op_receipts").withIndex("by_at", (q) => q.lt("at", now - 7 * DAY_MS)).take(500)) { await ctx.db.delete(r._id); done.receipts++; }
    // Deleting an old answer makes open pages close too, not only the next load.
    // A refusal is kept, and read apart, so old refusals never stand in the way of old permissions.
    const asks = await sweepAsks(ctx, now);
    done.asks = asks.lapsed + asks.told;
    const runs = await sweepRuns(ctx, now);
    done.quiet = runs.quiet;
    let more = asks.more || runs.more;
    for (const level of ["read", "write", "maintain", "admin"] as const) {
      const old = await ctx.db.query("repo_access").withIndex("by_level_checkedAt", (q) => q.eq("level", level).lte("checkedAt", now - ACCESS_TTL_MS)).take(500);
      for (const r of old) { await ctx.db.delete(r._id); done.access++; }
      more ||= old.length === 500;
    }
    if (more) await ctx.scheduler.runAfter(0, internal.ops.sweep, a);
    return done;
  },
});
