// When something was last used or looked at (see the table `stamps`). The row it
// is about may hold an older time of its own, from before or from a full read.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";

type Db = { db: QueryCtx["db"] };
type Kind = Doc<"stamps">["kind"];

const rowOf = (ctx: Db, tenant: string | undefined, kind: Kind, ref: string) =>
  ctx.db.query("stamps").withIndex("by_ref", (q) => q.eq("tenant", tenant ?? "").eq("kind", kind).eq("ref", ref)).first();

export async function stamp(ctx: MutationCtx, tenant: string | undefined, kind: Kind, ref: string, at: number): Promise<void> {
  const row = await rowOf(ctx, tenant, kind, ref);
  if (row) await ctx.db.patch(row._id, { at: Math.max(row.at, at) });
  else await ctx.db.insert("stamps", { tenant: tenant ?? "", kind, ref, at });
}

export const stampedAt = async (ctx: Db, tenant: string | undefined, kind: Kind, ref: string): Promise<number | undefined> =>
  (await rowOf(ctx, tenant, kind, ref))?.at;

/** The same sign-ins, each with the time it was really last used. */
export const withLastUse = (ctx: Db, rows: Doc<"tokens">[]): Promise<Doc<"tokens">[]> =>
  Promise.all(rows.map(async (r) => ({ ...r, lastUsedAt: Math.max(r.lastUsedAt, (await rowOf(ctx, r.tenant, "token", r._id))?.at ?? 0) })));

/** The same repositories, each with the time it was last found to be up to date. */
export async function withLastLook(ctx: Db, tenant: string, sources: Doc<"vault_sources">[]): Promise<Doc<"vault_sources">[]> {
  const seen = new Map((await ctx.db.query("stamps").withIndex("by_ref", (q) => q.eq("tenant", tenant).eq("kind", "source")).collect()).map((x) => [x.ref, x.at]));
  return sources.map((s) => (s.syncedAt === undefined ? s : { ...s, syncedAt: Math.max(s.syncedAt, seen.get(s.repo) ?? 0) }));
}
