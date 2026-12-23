import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import {
  allocateAskId,
  appendEvent,
  ensurePersonAndActor,
} from "./lib/dbHelpers";
import { begin, bodyOf, refuseAnswer, settled } from "./lib/asks";
import { MAX_ASK_LENGTH } from "./lib/constants";
import { getItem, notify } from "./lib/coord";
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

    // A repeat of a question that is still open is that question, not a second one.
    if (tenant) {
      const open = await ctx.db.query("asks").withIndex("by_tenant_fromLogin_state", (q) => q.eq("tenant", tenant).eq("fromLogin", fromLogin).eq("state", "open")).collect();
      const same = open.find((x) => x.to === to && x.text === text && x.ref === ref);
      if (same) return same;
    }

    const askId = await allocateAskId(ctx);
    const docId = await ctx.db.insert("asks", {
      askId,
      fromActor: args.actor,
      fromLogin,
      to,
      text,
      body: bodyOf(args.text),
      ref,
      tenant,
      state: "open",
      createdAt: now,
      updatedAt: now,
    });

    if (tenant) await begin(ctx, { tenant, login: fromLogin, actor: args.actor, now }, (await ctx.db.get(docId))!);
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
    // Only agents come here with “done”; the web page has no such button. The name an agent gives itself proves nothing.
    const refused = args.decision === "done" && asked && !asker ? refuseAnswer(existing, false, "done") : null;
    if (refused) return { refused: refused.error as "parts_unresolved" | "needs_person", say: refused.say };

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
    if (tenant) {
      const c = { tenant, login, actor: args.actor, now };
      await settled(ctx, c, existing, args.decision);
      // An answer reaches whoever waits for it, through this door too.
      const other = existing.state === "counter" ? existing.repliedBy?.split("/")[0] : existing.fromLogin;
      const word = { yes: "Yes", no: "No", counter: "Suggests", done: "Done", withdrawn: "" }[args.decision];
      if (word) await notify(ctx, c, other, { kind: "reply", itemId: existing.ref && (await getItem(ctx, tenant, existing.ref)) ? existing.ref : undefined, needsYou: args.decision === "counter", text: `${login}: ${word}${cleanText ? `, ${cleanText}` : ""} — “${existing.text}”` });
    }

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
