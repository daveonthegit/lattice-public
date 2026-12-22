import { v } from "convex/values";
import { internalMutation, mutation } from "./_generated/server";
import { askAccess } from "./lib/access";
import { SESSION_TTL_MS } from "./lib/constants";
import { ensurePersonAndActor } from "./lib/dbHelpers";
import { sha256Hex } from "./lib/ids";
import { normalizeLogin } from "./lib/sanitize";

/** Called only after org membership was verified (see webAuth.completeSignIn). */
export const createSession = internalMutation({
  args: {
    tokenHash: v.string(),
    login: v.string(),
    name: v.optional(v.string()),
    tenant: v.optional(v.string()),
    now: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    const now = args.now ?? Date.now();
    const login = normalizeLogin(args.login);
    const tenant = args.tenant?.trim().toLowerCase() || undefined;
    await ensurePersonAndActor(ctx, {
      login,
      name: args.name,
      actor: `${login}/web`,
      now,
      tenant,
    });
    await ctx.db.insert("sessions", {
      tokenHash: args.tokenHash,
      login,
      createdAt: now,
      expiresAt: now + SESSION_TTL_MS,
      tenant,
    });
    if (tenant) await askAccess(ctx, { tenant, login, now });
    return { login, expiresAt: now + SESSION_TTL_MS };
  },
});

export const signOut = mutation({
  args: { session: v.string() },
  handler: async (ctx, args) => {
    const tokenHash = await sha256Hex(args.session);
    const row = await ctx.db
      .query("sessions")
      .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
      .first();
    if (row && row.revokedAt === undefined) {
      await ctx.db.patch(row._id, { revokedAt: Date.now() });
    }
    return { ok: true };
  },
});
