import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import {
  allocateAskId,
  appendEvent,
  ensurePersonAndActor,
} from "./lib/dbHelpers";
import { MAX_ASK_LENGTH } from "./lib/constants";
import { normalizeLogin, sanitizeOneLine } from "./lib/sanitize";

export const createAsk = internalMutation({
  args: {
    actor: v.string(),
    login: v.string(),
    to: v.string(),
    text: v.string(),
    ref: v.optional(v.string()),
    tenant: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const fromLogin = normalizeLogin(args.login);
    const tenant = args.tenant?.trim().toLowerCase() || undefined;
    const rawTo = sanitizeOneLine(args.to, 64);
    const to = rawTo.toLowerCase() === "@all" ? "@all" : normalizeLogin(rawTo);
    const text = sanitizeOneLine(args.text, MAX_ASK_LENGTH);
    const ref = args.ref ? sanitizeOneLine(args.ref, 200) : undefined;

    if (!to) throw new Error("to is required");
    if (!text) throw new Error("text is required");

    await ensurePersonAndActor(ctx, {
      login: fromLogin,
      actor: args.actor,
      now,
      tenant,
    });

    const askId = await allocateAskId(ctx);
    const docId = await ctx.db.insert("asks", {
      askId,
      fromActor: args.actor,
      fromLogin,
      to,
      text,
      ref,
      tenant,
      state: "open",
      createdAt: now,
      updatedAt: now,
    });

    const ask = (await ctx.db.get(docId))!;
    await appendEvent(ctx, {
      at: now,
      actor: args.actor,
      type: "ask",
      tenant,
      payload: {
        askId,
        to,
        text,
        ref,
      },
    });

    return ask;
  },
});

export const replyAsk = internalMutation({
  args: {
    actor: v.string(),
    login: v.string(),
    askId: v.string(),
    decision: v.union(
      v.literal("yes"),
      v.literal("no"),
      v.literal("counter"),
      v.literal("done"),
      v.literal("withdrawn"),
    ),
    text: v.optional(v.string()),
    tenant: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const login = normalizeLogin(args.login);
    const tenant = args.tenant?.trim().toLowerCase() || undefined;
    await ensurePersonAndActor(ctx, { login, actor: args.actor, now, tenant });

    const existing = await ctx.db
      .query("asks")
      .withIndex("by_askId", (q) => q.eq("askId", args.askId))
      .first();

    if (!existing || (existing.tenant ?? undefined) !== tenant) {
      return null;
    }
    // A question is answered by whoever it was sent to, and settled or taken
    // back by whoever sent it. Any other login is refused.
    const asker = existing.fromLogin === login;
    const asked = existing.to === login || existing.to === "@all";
    const allowed =
      args.decision === "withdrawn"
        ? asker
        : existing.state === "counter"
          ? asker || asked
          : asked || (asker && args.decision === "done");
    if (!allowed) return { refused: "not_recipient" as const };

    const cleanText = args.text ? sanitizeOneLine(args.text, MAX_ASK_LENGTH) : undefined;
    if (args.decision === "counter" && !cleanText) {
      throw new Error("counter reply requires text");
    }

    const patch: {
      state: "yes" | "no" | "counter" | "done" | "withdrawn";
      replyText?: string;
      counterText?: string;
      repliedBy: string;
      updatedAt: number;
    } = {
      state: args.decision,
      repliedBy: args.actor,
      updatedAt: now,
    };

    if (args.decision === "counter") {
      patch.counterText = cleanText;
    } else if (cleanText) {
      patch.replyText = cleanText;
    }

    await ctx.db.patch(existing._id, patch);

    const updated = (await ctx.db.get(existing._id))!;
    await appendEvent(ctx, {
      at: now,
      actor: args.actor,
      type: "ask.reply",
      tenant,
      payload: {
        askId: updated.askId,
        decision: args.decision,
        text: cleanText,
      },
    });

    return updated;
  },
});
