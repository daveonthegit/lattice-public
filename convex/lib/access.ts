// Who may open what. GitHub decides; this only remembers its last answer, for a
// few hours, and treats a missing or old answer as no.
import type { Doc } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";
import { HOUR_MS } from "./constants";

export const ACCESS_TTL_MS = 6 * HOUR_MS;
export type Level = Doc<"repo_access">["level"];
const ORDER: Level[] = ["none", "read", "write", "maintain", "admin"];
export const atLeast = (have: Level | undefined, need: Level) => !!have && ORDER.indexOf(have) >= ORDER.indexOf(need);

export async function accessOf(ctx: { db: QueryCtx["db"] }, c: { tenant: string; login: string; now: number }): Promise<Map<string, Level>> {
  const rows = await ctx.db.query("repo_access").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).collect();
  return new Map(rows.filter((r) => c.now - r.checkedAt < ACCESS_TTL_MS).map((r) => [r.repo, r.level]));
}

type Meta = Pick<Doc<"vault_pages">, "repo" | "citeRepos">;
/** A page drawn from several repositories needs all of them. */
export const mayOpen = (p: Meta, can: Map<string, Level>) =>
  (!p.repo || atLeast(can.get(p.repo), "read")) && p.citeRepos.every((r) => atLeast(can.get(r), "read"));

export async function pagesFor(ctx: { db: QueryCtx["db"] }, c: { tenant: string; login: string; now: number }) {
  const can = await accessOf(ctx, c);
  const all = await ctx.db.query("vault_pages").withIndex("by_pageId", (q) => q.eq("tenant", c.tenant)).collect();
  return { can, pages: all.filter((p) => mayOpen(p, can)) };
}

export async function openPage(ctx: { db: QueryCtx["db"] }, c: { tenant: string; login: string; now: number }, pageId: string) {
  const page = await ctx.db.query("vault_pages").withIndex("by_pageId", (q) => q.eq("tenant", c.tenant).eq("pageId", pageId)).first();
  return page && mayOpen(page, await accessOf(ctx, c)) ? page : null;
}

export async function textOf(ctx: { db: QueryCtx["db"] }, tenant: string, pageId: string) {
  return ctx.db.query("vault_texts").withIndex("by_pageId", (q) => q.eq("tenant", tenant).eq("pageId", pageId)).first();
}
