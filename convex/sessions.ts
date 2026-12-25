import { v } from "convex/values";
import { internal } from "./_generated/api";
import { internalAction, internalMutation, internalQuery, mutation } from "./_generated/server";
import { askAccess } from "./lib/access";
import { MEMBER_RENEW_MS } from "./lib/constants";
import { ensurePersonAndActor } from "./lib/dbHelpers";
import { readAppCredentials } from "./lib/github";
import { sha256Hex } from "./lib/ids";
import { membershipAsApp } from "./lib/membership";
import { normalizeLogin } from "./lib/sanitize";
import { memberConfirmedAt, sessionTtlMs } from "./lib/session";
import { stamp } from "./lib/stamps";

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
    const expiresAt = now + sessionTtlMs();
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
      expiresAt,
      tenant,
    });
    if (tenant) await askAccess(ctx, { tenant, login, now });
    return { login, expiresAt };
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

/** People with a live web session whose membership has to be asked about. With a login: that one, whatever GitHub said before. */
export const membersToCheck = internalQuery({
  args: { tenant: v.string(), login: v.optional(v.string()), now: v.number() },
  handler: async (ctx, a): Promise<string[]> => {
    const login = a.login && normalizeLogin(a.login), due = new Set<string>();
    const rows = login
      ? await ctx.db.query("sessions").withIndex("by_login", (q) => q.eq("login", login)).collect()
      : await ctx.db.query("sessions").withIndex("by_tenant", (q) => q.eq("tenant", a.tenant)).collect();
    for (const r of rows) {
      if (r.tenant !== a.tenant || r.revokedAt !== undefined || r.expiresAt <= a.now || due.has(r.login)) continue;
      if (login || a.now - (await memberConfirmedAt(ctx, r)) >= MEMBER_RENEW_MS) due.add(r.login);
    }
    return [...due];
  },
});

/** Keeps GitHub's answers. A no ends every web session from before the question; machine sign-ins are not touched. */
export const keepMembers = internalMutation({
  args: { tenant: v.string(), answers: v.array(v.object({ login: v.string(), member: v.boolean(), askedAt: v.number() })) },
  handler: async (ctx, a): Promise<{ ended: number }> => {
    let ended = 0;
    for (const x of a.answers) {
      if (x.member) { await stamp(ctx, a.tenant, "member", x.login, x.askedAt); continue; }
      for (const r of await ctx.db.query("sessions").withIndex("by_login", (q) => q.eq("login", x.login)).collect()) {
        if (r.tenant !== a.tenant || r.revokedAt !== undefined || r.createdAt > x.askedAt) continue;
        await ctx.db.patch(r._id, { revokedAt: Date.now() });
        ended++;
      }
    }
    return { ended };
  },
});

/**
 * Hourly, and at once when GitHub reports a change about someone. When GitHub
 * cannot be asked nothing is written, and the last confirmation runs out by itself.
 */
export const checkMembers = internalAction({
  args: { login: v.optional(v.string()) },
  handler: async (ctx, a): Promise<{ checked: number; ended: number }> => {
    const none = { checked: 0, ended: 0 }, tenant = process.env.LATTICE_GITHUB_ORG?.trim().toLowerCase();
    if (!tenant) return none;
    const logins = await ctx.runQuery(internal.sessions.membersToCheck, { tenant, login: a.login, now: Date.now() });
    if (!logins.length) return none;
    const creds = readAppCredentials(process.env), isMember = creds && (await membershipAsApp(creds, tenant).catch(() => null));
    if (!isMember) {
      console.warn("Membership could not be checked: the GitHub App is not set up, not installed on the organization, or GitHub did not answer. Web sessions stop 8 hours after the last confirmation.");
      return none;
    }
    const answers: Array<{ login: string; member: boolean; askedAt: number }> = [];
    for (let n = 0; n < logins.length; n += 5) {
      await Promise.all(logins.slice(n, n + 5).map(async (login) => {
        const askedAt = Date.now(), member = await isMember(login).catch(() => undefined);
        if (member !== undefined) answers.push({ login, member, askedAt });
      }));
    }
    if (answers.length < logins.length) console.warn(`GitHub gave no clear answer about ${logins.length - answers.length} of ${logins.length} memberships. The App needs the Members: read permission.`);
    if (!answers.length) return none;
    return { checked: answers.length, ...(await ctx.runMutation(internal.sessions.keepMembers, { tenant, answers })) };
  },
});
