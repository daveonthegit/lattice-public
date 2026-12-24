import { v } from "convex/values";
import { internalMutation } from "./_generated/server";
import { askAccess } from "./lib/access";
import { ensurePersonAndActor } from "./lib/dbHelpers";
import { stamp } from "./lib/stamps";
import { formatActor, normalizeLogin, sanitizeOneLine } from "./lib/sanitize";

export const issueToken = internalMutation({
  args: {
    tokenHash: v.string(),
    login: v.string(),
    name: v.optional(v.string()),
    agent: v.optional(v.string()),
    label: v.optional(v.string()),
    tenant: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const login = normalizeLogin(args.login);
    const actor = formatActor(login, args.agent);
    const tenant = args.tenant ? args.tenant.trim().toLowerCase() : undefined;

    await ensurePersonAndActor(ctx, {
      login,
      name: args.name,
      actor,
      now,
      tenant,
    });

    await ctx.db.insert("tokens", {
      tokenHash: args.tokenHash,
      login,
      createdAt: now,
      lastUsedAt: now,
      label: args.label ? sanitizeOneLine(args.label, 64) : undefined,
      tenant,
    });

    if (tenant) await askAccess(ctx, { tenant, login, now });
    return { login, actor };
  },
});

export const verifyToken = internalMutation({
  args: {
    tokenHash: v.string(),
    agent: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const record = await ctx.db
      .query("tokens")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .first();

    if (!record || record.revokedAt !== undefined) {
      return null;
    }

    // Not on the sign-in itself: every page that shows the team reads those.
    await stamp(ctx, record.tenant, "token", record._id, now);
    const actor = formatActor(record.login, args.agent);
    await ensurePersonAndActor(ctx, {
      login: record.login,
      actor,
      now,
      tenant: record.tenant,
    });

    return {
      login: record.login,
      actor,
      tenant: record.tenant,
    };
  },
});

export const revokeToken = internalMutation({
  args: {
    tokenHash: v.string(),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const record = await ctx.db
      .query("tokens")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", args.tokenHash))
      .first();

    if (!record || record.revokedAt !== undefined) {
      return { revoked: false };
    }

    await ctx.db.patch(record._id, { revokedAt: now });
    return { revoked: true, login: record.login };
  },
});
