import type { MutationCtx, QueryCtx } from "../_generated/server";
import { sha256Hex } from "./ids";

export type SessionState =
  | { state: "ok"; login: string; name: string; tenant: string; expiresAt: number }
  | { state: "expired" }
  | { state: "none" };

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
