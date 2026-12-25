import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { DAY_MS, DEFAULT_SESSION_DAYS, MAX_SESSION_DAYS, MEMBER_TTL_MS } from "./constants";
import { sha256Hex } from "./ids";
import { stampedAt } from "./stamps";

export type SessionState =
  | { state: "ok"; login: string; name: string; tenant: string; expiresAt: number }
  | { state: "expired" }
  | { state: "none" };

/** How long a new web sign-in lasts: LATTICE_WEB_SESSION_DAYS, or the default when that is unset or not a positive number. */
export function sessionTtlMs(env: Record<string, string | undefined> = process.env): number {
  const days = Number(env.LATTICE_WEB_SESSION_DAYS?.trim() || NaN);
  return (days > 0 ? Math.min(days, MAX_SESSION_DAYS) : DEFAULT_SESSION_DAYS) * DAY_MS;
}

/** When GitHub last said that the person of this session is a member: at sign-in, or in a later check. */
export async function memberConfirmedAt(ctx: QueryCtx | MutationCtx, row: Doc<"sessions">): Promise<number> {
  return Math.max(row.createdAt, (await stampedAt(ctx, row.tenant, "member", row.login)) ?? 0);
}

/** Resolves a web session secret. Never throws; callers decide what to do. */
export async function resolveSession(
  ctx: QueryCtx | MutationCtx,
  secret: string | null | undefined,
  now: number = Date.now(),
): Promise<SessionState> {
  if (!secret || secret.length < 16 || secret.length > 200) {
    return { state: "none" };
  }
  const tokenHash = await sha256Hex(secret);
  const row = await ctx.db
    .query("sessions")
    .withIndex("by_tokenHash", (q) => q.eq("tokenHash", tokenHash))
    .first();
  if (!row || row.revokedAt !== undefined) return { state: "none" };
  if (row.expiresAt <= now) return { state: "expired" };
  const tenant = row.tenant?.trim().toLowerCase() || undefined;
  // Require a verified team/organization on every web session.
  if (!tenant) return { state: "none" };
  const configuredOrg = process.env.LATTICE_GITHUB_ORG?.trim().toLowerCase() || undefined;
  if (configuredOrg && tenant !== configuredOrg) return { state: "none" };
  // Without a recent confirmation of membership the session stops, and goes on once GitHub confirms it.
  if (now - row.createdAt >= MEMBER_TTL_MS && now - (await memberConfirmedAt(ctx, row)) >= MEMBER_TTL_MS) return { state: "expired" };
  const person = await ctx.db
    .query("people")
    .withIndex("by_login", (q) => q.eq("login", row.login))
    .first();
  return {
    state: "ok",
    login: row.login,
    name: person?.name ?? row.login,
    tenant,
    expiresAt: row.expiresAt,
  };
}
