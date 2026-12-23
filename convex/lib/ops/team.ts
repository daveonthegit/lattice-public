// What one person has, what happens in one repository, and what everyone did.
import type { Doc } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { accessOf, atLeast, pagesFor, shutRepos } from "../access";
import { agentOf, tenantItems } from "../coord";
import { DAY_MS, UNANNOUNCED_GRACE_MS } from "../constants";
import { isClosedState } from "../projects";
import { loadTenantMembership } from "../tenantScope";
import { normalizeLogin } from "../sanitize";
import { badCursor, factsOf, firstOf, isFailure, LOOK, matcher, paging, partOf, sizeOf, type Order } from "./page";
import { fail, num, opt, read, str, type Caller, type Op } from "./types";
import { loadWorld, toView, type World } from "./views";
import { byFinish, finishedBy, helps, inStack, logRow, readLog } from "./work";

/** Branches with pushes that no assignment explains yet, in repositories this person may open. */
export async function looseBranches(ctx: QueryCtx, c: Caller) {
  const [rows, m, shut] = await Promise.all([
    ctx.db.query("gh_activity").withIndex("by_tenant", (q) => q.eq("tenant", c.tenant)).collect(),
    loadTenantMembership(ctx, c.tenant, { viewerLogin: c.login, now: c.now }), shutRepos(ctx, c),
  ]);
  return rows.filter((r) => !r.matchedIntentId && !r.ignored && !shut.has(r.repo) && c.now - r.firstSeenAt >= UNANNOUNCED_GRACE_MS)
    .map((r) => ({ id: r._id as string, repo: r.repo, branch: r.branch, pr: r.pr, by: m.ownerOf(r.author), at: r.firstSeenAt }));
}

/** Every repository this person may know of, with what is open in it. The sidebar and the list ask here, so both count the same ones. */
export async function knownRepos(ctx: QueryCtx, c: Caller) {
  const tenant = c.tenant;
  const [items, projects, loose, sources, live, quiet, landings, shut, can] = await Promise.all([
    tenantItems(ctx, tenant), ctx.db.query("projects").withIndex("by_tenant_projectId", (q) => q.eq("tenant", tenant)).collect(), looseBranches(ctx, c),
    ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", tenant)).collect(),
    ctx.db.query("intents").withIndex("by_tenant_state", (q) => q.eq("tenant", tenant).eq("state", "live")).collect(), ctx.db.query("intents").withIndex("by_tenant_state", (q) => q.eq("tenant", tenant).eq("state", "quiet")).collect(),
    ctx.db.query("landings").withIndex("by_tenant_landedAt", (q) => q.eq("tenant", tenant).gte("landedAt", c.now - 7 * DAY_MS)).collect(), shutRepos(ctx, c), accessOf(ctx, c),
  ]);
  const out = new Map<string, { repo: string; what?: string; open: number; working: number; branches: number; /** Live announcements. */ live: number }>();
  const put = (repo: string | undefined) => {
    if (!repo || shut.has(repo)) return undefined;
    const row = out.get(repo) ?? { repo, open: 0, working: 0, branches: 0, live: 0 };
    out.set(repo, row);
    return row;
  };
  for (const i of items) {
    const row = put(i.repo);
    if (row && !isClosedState(i.state)) { row.open++; if (i.state === "in_progress" || i.state === "in_review") row.working++; }
  }
  for (const p of projects) if (p.status === "active" || p.status === "paused") for (const r of p.repos) put(r);
  for (const b of loose) { const row = put(b.repo); if (row) row.branches++; }
  for (const s of sources) if (s.state !== "disconnected" && atLeast(can.get(s.repo), "read")) { const row = put(s.repo); if (row) row.what = s.what; }
  for (const x of live) { const row = put(x.repo); if (row) row.live++; }
  for (const x of [...quiet, ...landings]) put(x.repo);
  // By name: a place in a long list that stays put while work comes and goes.
  return [...out.values()].sort((a, b) => (a.repo.toLowerCase() < b.repo.toLowerCase() ? -1 : 1));
}

const recent = (w: World, c: Caller, pickOne: (i: Doc<"work_items">) => boolean) => w.items.filter((i) => i.state === "done" && (i.completedAt ?? 0) > c.now - 14 * DAY_MS && pickOne(i));
const byPush = (b: { at: number; id: string }): Order => [-b.at, b.id];

export const TEAM: Op[] = [
  read({
    name: "people.show", title: "See what one person has", typed: ["login"], args: { login: str("Login", 80) },
    run: async (ctx, c, a) => {
      const login = normalizeLogin(a.login), m = await loadTenantMembership(ctx, c.tenant, { viewerLogin: c.login, now: c.now });
      if (!m.authorizedLogins.has(login)) return fail(404, "unknown_person", `${login} has not used Lattice in this organization.`);
      const [w, branches, actors] = await Promise.all([loadWorld(ctx, c), looseBranches(ctx, c), ctx.db.query("actors").withIndex("by_login", (q) => q.eq("login", login)).collect()]);
      const items = firstOf(w.stack.filter((i) => i.ownerLogin === login), inStack), helping = firstOf(w.stack.filter((i) => helps(i, login)), inStack);
      const done = firstOf(recent(w, c, (i) => finishedBy(i, login)), byFinish, 30), loose = firstOf(branches.filter((b) => b.by === login), byPush);
      return {
        ok: true, at: c.now, login, name: m.nameOf.get(login) ?? login, you: login === c.login,
        // The same clock as the rows below: the latest of a sign of life and a report on their work.
        agents: actors.flatMap((x) => { const seen = x.seenTenants?.find((t) => t.tenant === c.tenant)?.lastSeenAt; const said = Math.max(seen ?? 0, ...w.stack.filter((i) => i.ownerActor === x.actorId).map((i) => toView(w, i, c.now).heardAt ?? 0)); return said && agentOf(x.actorId) ? [{ agent: x.agent, seenAt: said }] : []; }).sort((x, y) => y.seenAt - x.seenAt),
        items: items.rows.map((i) => toView(w, i, c.now)), helping: helping.rows.map((i) => toView(w, i, c.now)), done: done.rows.map((i) => toView(w, i, c.now)), branches: loose.rows,
        // How many there are of each, and where stack.list, done.list and branch.list go on with the same person.
        totals: { items: items.total, helping: helping.total, done: done.total, everDone: w.items.filter((i) => i.state === "done" && finishedBy(i, login)).length, branches: loose.total },
        next: { items: items.next, helping: helping.next, done: done.next, branches: loose.next },
      };
    },
  }),
  read({
    name: "repo.show", title: "See what happens in one repository", typed: ["repo"], args: { repo: str("Repository name", 100) },
    run: async (ctx, c, a) => {
      if ((await shutRepos(ctx, c)).has(a.repo)) return fail(404, "not_found", `There is nothing about ${a.repo} that you can open.`);
      const [w, branches, { pages }] = await Promise.all([loadWorld(ctx, c), looseBranches(ctx, c), pagesFor(ctx, c)]);
      const own = pages.filter((p) => p.repo === a.repo), items = w.stack.filter((i) => i.repo === a.repo), loose = branches.filter((b) => b.repo === a.repo);
      const known = own.length || loose.length || w.items.some((i) => i.repo === a.repo) || [...w.projects.values()].some((p) => p.repos.includes(a.repo)) || (await knownRepos(ctx, c)).some((r) => r.repo === a.repo);
      if (!known) return fail(404, "not_found", `Nothing is known about ${a.repo} yet.`);
      const open = firstOf(items, inStack), done = firstOf(recent(w, c, (i) => i.repo === a.repo), byFinish, 30), pushed = firstOf(loose, byPush);
      return {
        ok: true, at: c.now, repo: a.repo, items: open.rows.map((i) => toView(w, i, c.now)), done: done.rows.map((i) => toView(w, i, c.now)), branches: pushed.rows,
        changing: w.files.filter((f) => f.repo === a.repo && f.state === "holding" && w.byId.has(f.itemId)).map((f) => ({ path: f.path, id: f.itemId, title: w.byId.get(f.itemId)!.title, n: w.place.get(f.itemId) ?? null })),
        totals: { items: open.total, done: done.total, everDone: w.items.filter((i) => i.state === "done" && i.repo === a.repo).length, branches: pushed.total },
        next: { items: open.next, done: done.next, branches: pushed.next },
        projects: [...w.projects.values()].filter((p) => p.repos.includes(a.repo)).map((p) => ({ id: p.projectId, name: p.name })),
        pages: own.length, main: (own.find((p) => p.kind === "architecture") ?? own[0])?.pageId,
      };
    },
  }),
  read({
    name: "repo.list", title: "See repositories", core: true, typed: ["q"], args: { q: LOOK, ...paging() },
    run: async (ctx, c, a) => {
      const all = await knownRepos(ctx, c), fits = matcher(a.q);
      const part = partOf(all.filter((r) => fits(r.repo, r.what)), (r) => [r.repo.toLowerCase(), r.repo], a);
      return isFailure(part) ? part : { ok: true, at: c.now, repos: part.rows, ...factsOf(part), known: all.length };
    },
  }),
  read({
    name: "log.list", title: "See what everyone did", typed: ["login"], args: { login: opt(str("Only this person", 80)), days: opt(num("How far back; 7 days if left out, 0 for everything")), q: LOOK, project: opt(str("Only this project", 80)), ...paging() },
    run: async (ctx, c, a) => {
      const since = a.days === 0 ? 0 : c.now - Math.max(1, a.days ?? 7) * DAY_MS, only = a.login && normalizeLogin(a.login), shut = await shutRepos(ctx, c), fits = matcher(a.q);
      const items = new Map((await tenantItems(ctx, c.tenant)).filter((i) => !i.repo || !shut.has(i.repo)).map((i) => [i.itemId, i]));
      const log = await readLog(ctx, c, { since, after: a.after, limit: sizeOf(a.limit) }, (e) => {
        if (only && e.actor.split("/")[0] !== only) return null;
        const item = items.get((JSON.parse(e.payloadJson) as Record<string, any>).itemId), row = item && (!a.project || item.projectId === a.project) && logRow(e, item);
        return item && row && fits(row.text, item.title, item.repo, e.actor) ? { ...row, projectId: item.projectId, item: { id: item.itemId, title: item.title } } : null;
      });
      if (!log) return badCursor();
      return { ok: true, at: c.now, since, log: log.rows, more: !!log.next, ...(log.next ? { next: log.next, readTo: log.readTo } : {}) };
    },
  }),
];
