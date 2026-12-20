import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { appendEvent, deactivateOverlapsForIntent } from "./lib/dbHelpers";

export const sweepIntents = internalMutation({
  args: {
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    let quieted = 0;
    let expired = 0;

    // 1. Live intents past quietAt (36h) -> quiet, or straight to expired if past expiresAt (60h)
    const liveIntents = await ctx.db
      .query("intents")
      .withIndex("by_state", (q) => q.eq("state", "live"))
      .collect();

    for (const intent of liveIntents) {
      if (now >= intent.expiresAt) {
        await ctx.db.patch(intent._id, { state: "expired" });
        await deactivateOverlapsForIntent(ctx, intent.intentId);
        await appendEvent(ctx, {
          at: now,
          actor: "system/expiry",
          type: "intent.expired",
          tenant: intent.tenant,
          payload: { intentId: intent.intentId, repo: intent.repo },
        });
        expired++;
      } else if (now >= intent.quietAt) {
        await ctx.db.patch(intent._id, { state: "quiet" });
        await appendEvent(ctx, {
          at: now,
          actor: "system/expiry",
          type: "intent.quieted",
          tenant: intent.tenant,
          payload: { intentId: intent.intentId, repo: intent.repo },
        });
        quieted++;
      }
    }

    // 2. Quiet intents past expiresAt (60h = 36h quiet + 24h) -> expired
    const quietIntents = await ctx.db
      .query("intents")
      .withIndex("by_state", (q) => q.eq("state", "quiet"))
      .collect();

    for (const intent of quietIntents) {
      if (now >= intent.expiresAt) {
        await ctx.db.patch(intent._id, { state: "expired" });
        await deactivateOverlapsForIntent(ctx, intent.intentId);
        await appendEvent(ctx, {
          at: now,
          actor: "system/expiry",
          type: "intent.expired",
          tenant: intent.tenant,
          payload: { intentId: intent.intentId, repo: intent.repo },
        });
        expired++;
      }
    }

    return { quieted, expired };
  },
});
