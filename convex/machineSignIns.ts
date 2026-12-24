// "See and cancel my sign-ins": a person lists the machines (CLI/agent
// tokens) signed in as them and revokes one remotely.
//
// Ownership rule, enforced in one place (ownedRows): a sign-in is visible or
// revocable only when its login AND tenant both equal the caller's. Another
// account in the same org, or the same login in another org, sees nothing and
// gets the same "not_found" as for an id that never existed.
import { v } from "convex/values";
import type { Doc } from "./_generated/dataModel";
import {
  internalMutation,
  internalQuery,
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { resolveSession } from "./lib/session";
import { withLastUse } from "./lib/stamps";

const MAX_LISTED = 100;

export interface MachineSignInView {
  /** Opaque, unique per sign-in even when machine names repeat. */
  id: string;
  /** Machine name given at login; may repeat across sign-ins. */
  machine: string;
  /** Short disambiguator for duplicate machine names. */
  ref: string;
  account: string;
  createdAt: number;
  lastUsedAt: number;
  /** True only for the credential that made this request (never in web). */
  current: boolean;
}

export type RevokeResult =
  | { ok: true; revoked: boolean; target: MachineSignInView }
  | { ok: false; error: "not_found" | "confirmation_required" | "unauthorized" };

/** Short, stable display reference derived from the whole id (FNV-1a, 6 hex). */
function shortRef(id: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < id.length; i++) {
    h ^= id.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, "0").slice(0, 6);
}

function view(row: Doc<"tokens">, currentHash?: string): MachineSignInView {
  return {
    id: row._id,
    machine: row.label?.trim() || "Unnamed machine",
    ref: shortRef(row._id),
    account: row.login,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt,
    current: currentHash !== undefined && row.tokenHash === currentHash,
  };
}

async function ownedRows(
  ctx: QueryCtx | MutationCtx,
  login: string,
  tenant: string,
): Promise<Doc<"tokens">[]> {
  const rows = await ctx.db
    .query("tokens")
    .withIndex("by_login", (q) => q.eq("login", login))
    .collect();
  return rows.filter((r) => r.tenant === tenant);
}

export async function listCore(
  ctx: QueryCtx | MutationCtx,
  args: { login: string; tenant: string; currentTokenHash?: string },
): Promise<MachineSignInView[]> {
  const open = (await ownedRows(ctx, args.login, args.tenant)).filter((r) => r.revokedAt === undefined);
  const rows = (await withLastUse(ctx, open))
    .sort((a, b) => b.lastUsedAt - a.lastUsedAt)
    .slice(0, MAX_LISTED);
  return rows.map((r) => view(r, args.currentTokenHash));
}

export async function revokeCore(
  ctx: MutationCtx,
  args: {
    login: string;
    tenant: string;
    signInId: string;
    confirm: boolean;
    currentTokenHash?: string;
    now?: number;
  },
): Promise<RevokeResult> {
  if (args.confirm !== true) return { ok: false, error: "confirmation_required" };
  const id = ctx.db.normalizeId("tokens", args.signInId);
  const row = id ? await ctx.db.get(id) : null;
  if (
    !row ||
    row.login !== args.login ||
    row.tenant !== args.tenant ||
    row.revokedAt !== undefined
  ) {
    return { ok: false, error: "not_found" };
  }
  await ctx.db.patch(row._id, { revokedAt: args.now ?? Date.now() });
  return { ok: true, revoked: true, target: view((await withLastUse(ctx, [row]))[0]!, args.currentTokenHash) };
}

// -- HTTP-facing (token already verified by the router) ---------------------

export const listForToken = internalQuery({
  args: { login: v.string(), tenant: v.string(), tokenHash: v.string() },
  handler: (ctx, a) =>
    listCore(ctx, { login: a.login, tenant: a.tenant, currentTokenHash: a.tokenHash }),
});

export const revokeForToken = internalMutation({
  args: {
    login: v.string(),
    tenant: v.string(),
    tokenHash: v.string(),
    signInId: v.string(),
    confirm: v.boolean(),
    now: v.optional(v.number()),
  },
  handler: (ctx, a) =>
    revokeCore(ctx, {
      login: a.login,
      tenant: a.tenant,
      signInId: a.signInId,
      confirm: a.confirm,
      currentTokenHash: a.tokenHash,
      now: a.now,
    }),
});

// -- Web (session secret) ----------------------------------------------------

export const list = query({
  args: { session: v.string() },
  handler: async (ctx, args) => {
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return { ok: false as const, error: "unauthorized" as const };
    return {
      ok: true as const,
      account: s.login,
      signIns: await listCore(ctx, { login: s.login, tenant: s.tenant }),
    };
  },
});

export const revoke = mutation({
  args: { session: v.string(), signInId: v.string(), confirm: v.boolean() },
  handler: async (ctx, args): Promise<RevokeResult> => {
    const s = await resolveSession(ctx, args.session);
    if (s.state !== "ok") return { ok: false, error: "unauthorized" };
    return revokeCore(ctx, {
      login: s.login,
      tenant: s.tenant,
      signInId: args.signInId,
      confirm: args.confirm,
    });
  },
});
