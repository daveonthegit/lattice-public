// What one person has, what happens in one repository, and what everyone did.
import type { Doc } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { pagesFor, shutRepos } from "../access";
import { agentOf, tenantItems } from "../coord";
import { DAY_MS, UNANNOUNCED_GRACE_MS } from "../constants";
import { loadTenantMembership } from "../tenantScope";
import { normalizeLogin } from "../sanitize";
import { fail, num, opt, read, str, type Caller, type Op } from "./types";
import { loadWorld, toView, type World } from "./views";
import { storyOf } from "./work";

/** Branches with pushes that no assignment explains yet, in repositories this person may open. */
export async function looseBranches(ctx: QueryCtx, c: Caller) {
  const [rows, m, shut] = await Promise.all([
    ctx.db.query("gh_activity").withIndex("by_tenant", (q) => q.eq("tenant", c.tenant)).collect(),
    loadTenantMembership(ctx, c.tenant, { viewerLogin: c.login, now: c.now }), shutRepos(ctx, c),
  ]);
  return rows.filter((r) => !r.matchedIntentId && !r.ignored && !shut.has(r.repo) && c.now - r.firstSeenAt >= UNANNOUNCED_GRACE_MS)
    .map((r) => ({ id: r._id as string, repo: r.repo, branch: r.branch, pr: r.pr, by: m.ownerOf(r.author), at: r.firstSeenAt }));
}

const byLogin = (i: Doc<"work_items">, login: string) => i.completedBy?.split("/")[0] === login || i.ownerLogin === login;
const finished = (w: World, c: Caller, days: number, pickOne: (i: Doc<"work_items">) => boolean) =>
  w.items.filter((i) => i.state === "done" && (i.completedAt ?? 0) > c.now - days * DAY_MS && pickOne(i))
    .sort((a, b) => (b.completedAt ?? 0) - (a.completedAt ?? 0)).slice(0, 30).map((i) => toView(w, i, c.now));

export const TEAM: Op[] = [
  read({
    name: "people.show", title: "See what one person has", typed: ["login"], args: { login: str("Login", 80) },
    run: async (ctx, c, a) => {
      const login = normalizeLogin(a.login), m = await loadTenantMembership(ctx, c.tenant, { viewerLogin: c.login, now: c.now });
      if (!m.authorizedLogins.has(login)) return fail(404, "unknown_person", `${login} has not used Lattice in this organization.`);
      const [w, branches, actors] = await Promise.all([loadWorld(ctx, c), looseBranches(ctx, c), ctx.db.query("actors").withIndex("by_login", (q) => q.eq("login", login)).collect()]);
      return {
        ok: true, at: c.now, login, name: m.nameOf.get(login) ?? login, you: login === c.login,
        // The same clock as the rows below: the latest of a sign of life and a report on their work.
        agents: actors.flatMap((x) => { const seen = x.seenTenants?.find((t) => t.tenant === c.tenant)?.lastSeenAt; const said = Math.max(seen ?? 0, ...w.stack.filter((i) => i.ownerActor === x.actorId).map((i) => toView(w, i, c.now).heardAt ?? 0)); return said && agentOf(x.actorId) ? [{ agent: x.agent, seenAt: said }] : []; }).sort((x, y) => y.seenAt - x.seenAt),
        items: w.stack.filter((i) => i.ownerLogin === login).map((i) => toView(w, i, c.now)),
        helping: w.stack.filter((i) => i.ownerLogin !== login && i.helpers?.some((h) => h.actor.split("/")[0] === login)).map((i) => toView(w, i, c.now)),
        done: finished(w, c, 14, (i) => byLogin(i, login)), branches: branches.filter((b) => b.by === login),
      };
    },
  }),
  read({
    name: "repo.show", title: "See what happens in one repository", typed: ["repo"], args: { repo: str("Repository name", 100) },
    run: async (ctx, c, a) => {
      if ((await shutRepos(ctx, c)).has(a.repo)) return fail(404, "not_found", `There is nothing about ${a.repo} that you can open.`);
      const [w, branches, { pages }] = await Promise.all([loadWorld(ctx, c), looseBranches(ctx, c), pagesFor(ctx, c)]);
      const own = pages.filter((p) => p.repo === a.repo), items = w.stack.filter((i) => i.repo === a.repo), loose = branches.filter((b) => b.repo === a.repo);
      const known = own.length || loose.length || w.items.some((i) => i.repo === a.repo) || [...w.projects.values()].some((p) => p.repos.includes(a.repo));
      if (!known) return fail(404, "not_found", `Nothing is known about ${a.repo} yet.`);
      return {
        ok: true, at: c.now, repo: a.repo, items: items.map((i) => toView(w, i, c.now)), done: finished(w, c, 14, (i) => i.repo === a.repo), branches: loose,
        changing: w.files.filter((f) => f.repo === a.repo && f.state === "holding" && w.byId.has(f.itemId)).map((f) => ({ path: f.path, id: f.itemId, title: w.byId.get(f.itemId)!.title, n: w.place.get(f.itemId) ?? null })),
        projects: [...w.projects.values()].filter((p) => p.repos.includes(a.repo)).map((p) => ({ id: p.projectId, name: p.name })),
        pages: own.length, main: (own.find((p) => p.kind === "architecture") ?? own[0])?.pageId,
      };
    },
  }),
  read({
    name: "log.list", title: "See what everyone did", typed: ["login"], args: { login: opt(str("Only this person", 80)), days: opt(num("How far back; 7 days if left out, 30 at most")) },
    run: async (ctx, c, a) => {
      const since = c.now - Math.min(30, Math.max(1, a.days ?? 7)) * DAY_MS, only = a.login && normalizeLogin(a.login), shut = await shutRepos(ctx, c);
      const items = new Map((await tenantItems(ctx, c.tenant)).filter((i) => !i.repo || !shut.has(i.repo)).map((i) => [i.itemId, i]));
      const rows = await ctx.db.query("events").withIndex("by_tenant_at", (q) => q.eq("tenant", c.tenant).gt("at", since)).order("desc").take(800);
      const log = rows.flatMap((e) => {
        if (only && e.actor.split("/")[0] !== only) return [];
        const p = JSON.parse(e.payloadJson) as Record<string, any>, item = items.get(p.itemId), text = item && storyOf(e.type, p);
        return item && text ? [{ at: e.at, by: e.actor, text, ...(p.op === "item.report" ? { said: true } : {}), item: { id: item.itemId, title: item.title } }] : [];
      });
      return { ok: true, at: c.now, since, log: log.slice(0, 150), more: log.length > 150 || rows.length === 800 };
    },
  }),
];
