// Who may open what. GitHub decides; this only remembers its last answer, for a
// few hours, and treats a missing or old answer as no.
import { internal } from "../_generated/api";
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { HOUR_MS } from "./constants";
import { readAppCredentials } from "./github";

export const ACCESS_TTL_MS = 6 * HOUR_MS;
export type Level = Doc<"repo_access">["level"];
const ORDER: Level[] = ["none", "read", "write", "maintain", "admin"];
export const atLeast = (have: Level | undefined, need: Level) => !!have && ORDER.indexOf(have) >= ORDER.indexOf(need);

export async function accessOf(ctx: { db: QueryCtx["db"] }, c: { tenant: string; login: string; now: number }): Promise<Map<string, Level>> {
  const rows = await ctx.db.query("repo_access").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).collect();
  return new Map(rows.filter((r) => c.now - r.checkedAt < ACCESS_TTL_MS).map((r) => [r.repo, r.level]));
}

/**
 * Repositories whose work this person may not see now. Once GitHub decides about
 * a repository, only a fresh yes opens it: a missing, old or withdrawn answer is
 * a no. A repository nobody has connected has no such answer, and stays open to
 * the organization unless GitHub refused this person. `untilRead` also shuts one
 * that is connected but was never read.
 */
export async function shutRepos(ctx: { db: QueryCtx["db"] }, c: { tenant: string; login: string; now?: number }, untilRead = false): Promise<Set<string>> {
  const now = c.now ?? Date.now();
  const [rows, sources] = await Promise.all([
    ctx.db.query("repo_access").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).collect(),
    ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect(),
  ]);
  const open = new Set(rows.filter((r) => r.level !== "none" && now - r.checkedAt < ACCESS_TTL_MS).map((r) => r.repo));
  const decided = sources.filter((s) => untilRead || s.syncedAt !== undefined || s.state === "ready");
  return new Set([...rows.filter((r) => r.level === "none").map((r) => r.repo), ...decided.map((s) => s.repo).filter((r) => !open.has(r))]);
}

/** Asks GitHub about someone it has not answered for, so a new person does not wait for the hourly round. */
export async function askAccess(ctx: MutationCtx, c: { tenant: string; login: string; now: number }): Promise<boolean> {
  const [can, sources] = await Promise.all([accessOf(ctx, c), ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect()]);
  const unknown = sources.some((s) => s.state !== "disconnected" && !can.has(s.repo));
  // An instance with no GitHub App has nobody to ask.
  if (unknown && readAppCredentials(process.env)) await ctx.scheduler.runAfter(0, internal.vaultSync.refreshAccess, { tenant: c.tenant, login: c.login });
  return unknown;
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
