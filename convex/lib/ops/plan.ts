// One project as a place to work: its plan in its own order, what needs a
// person, who takes part and what is known about it. A person's page and an
// agent's answer are the same call, so both see the same thing.
import type { Doc } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { accessOf, atLeast, pagesFor, shutRepos } from "../access";
import { agentOf, notify, placeInPlan, record } from "../coord";
import { byWhom, goalNumber, goalsOf, goalText, lastGoal, weigh } from "../goals";
import { DAY_MS } from "../constants";
import { isClosedState, normalizeSlug } from "../projects";
import { sanitizeOneLine } from "../sanitize";
import { fit } from "../similar";
import { loadTenantMembership } from "../tenantScope";
import { pageRef } from "./context";
import { lastChange } from "./goal";
import { factsAbout, viewer } from "./fact";
import { belongs, sourceLink, toCheck } from "./know";
import { factsOf, firstOf, isFailure, LOOK, matcher, paging, partOf } from "./page";
import { mergingOf, undoRules } from "./merge";
import { needsYou } from "./people";
import { projectOf, stonesOf } from "./roadmap";
import { readyFor, withStart } from "./run";
import { latestTalks } from "./talk";
import { fail, FOLLOWS, ID, num, opt, pick, read, str, write, yes, type Caller, type Failure, type Op } from "./types";
import { loadWorld, nextOf, toView, wordsIn, type World } from "./views";
import { findItem, finishedBy, inPlan, logRow, readLog } from "./work";

type Item = Doc<"work_items">;
type Project = Doc<"projects">;
const PROJECT = str("Project id", 80);
const noProject = (id: string) => fail(404, "not_found", `There is no project ${id}.`, { choices: [`project.find "${id}"`] });
const isOpen = (p: Project) => p.status === "active" || p.status === "paused";

/** Ready is what somebody could start now: not what still waits for other work or for an answer. */
const SHOW = { all: () => true, active: (i: Item) => ["in_progress", "in_review", "blocked"].includes(i.state), ready: (i: Item, w: World, now: number) => i.state === "ready" && nextOf(w, i, now).kind === "free", free: (i: Item) => !i.ownerLogin };
const FILTERS = Object.keys(SHOW) as Array<keyof typeof SHOW>;
const countsOf = (plan: Item[], w: World, now: number) => Object.fromEntries(FILTERS.map((k) => [k, plan.filter((i) => SHOW[k](i, w, now)).length])) as Record<keyof typeof SHOW, number>;

// ---- what needs this person, project by project ----------------------------------

/** The inbox, cut down to one project. What names no work, or work in another project, stays in the inbox of the whole team. */
function needsIn(n: Awaited<ReturnType<typeof needsYou>>, w: World, projectId: string) {
  const here = (id?: string) => !!id && w.byId.get(id)?.projectId === projectId;
  const asks = n.asks.filter((a) => here(a.about?.id)), requests = n.requests.filter((r) => here(r.about?.id)), offers = n.offers.filter((o) => here(o.id));
  const yours = (n.yours ?? []).filter((y) => here(y.id)), approvals = n.approvals.filter((a) => a.mine && a.project === projectId), talks = n.talks.filter((t) => t.project === projectId), held = n.held.filter((f) => f.project === projectId);
  return { asks, requests, offers, yours, approvals, talks, held, count: asks.length + requests.length + offers.length + yours.length + approvals.length + talks.length + held.length };
}

// ---- what changed ------------------------------------------------------------------

const MATERIAL = new Set(["item.finished", "item.done", "item.takeover", "item.reopen", "item.drop", "project.move"]);
const WEEK = 7 * DAY_MS;
/** The last week of one project. What changes a plan is told; starting, reporting and filing are only counted. */
async function changesIn(ctx: QueryCtx, c: Caller, w: World, projectId: string) {
  let routine = 0;
  // A goal that changed is told with its reason, once, from where the reason is kept.
  const told = new Set<string>(), goals = (await goalsOf(ctx, c.tenant, projectId)).filter((g) => g.at > c.now - WEEK);
  const log = await readLog(ctx, c, { since: c.now - WEEK, limit: 5000, look: 1500 }, (e) => {
    const p = JSON.parse(e.payloadJson) as Record<string, any>, item = p.itemId ? w.byId.get(p.itemId) : undefined;
    if (!item) {
      if (p.itemId || p.projectId !== projectId) return null;
      if (p.op === "merge.rules") return { id: e._id as string, at: e.at, by: e.actor, op: p.op as string, text: `Changed how work gets merged: ${String(p.text).replace(/^./, (x) => x.toLowerCase())}`, ...(c.person && w.projects.get(projectId)?.merging?.at === e.at ? { undo: undoRules(c, w.projects.get(projectId)!, p.before) } : {}) };
      if (e.type === "project.vision.updated") return goals.some((g) => g.revision === p.visionRevision) ? null : { id: e._id as string, at: e.at, by: e.actor, op: "project.goal", text: "Changed the goal" };
      return p.op === "milestone.done" ? { id: e._id as string, at: e.at, by: e.actor, op: p.op as string, text: `Reached “${p.title}”` } : null;
    }
    const row = item.projectId === projectId ? logRow(e, item) : null;
    // What went back with a goal is part of that, not news of its own.
    if (!row || row.op === "goal.undo") return null;
    // Finishing is recorded twice, once by each layer. It happened once.
    const key = row.op === "item.finished" || row.op === "item.done" ? `done ${item.itemId} ${item.completedAt}` : row.id;
    if (!MATERIAL.has(row.op)) { routine++; return null; }
    if (told.has(key)) return null;
    told.add(key);
    // The last move of open work can be taken back where it is told.
    const undo = row.op === "project.move" && c.person && item.planBack?.at === e.at && !isClosedState(item.state) ? { op: "project.move", args: { id: item.itemId, back: e.at } } : undefined;
    return { ...row, item: { id: item.itemId, title: item.title }, ...(undo ? { undo } : {}) };
  });
  const rows = [...(log?.rows ?? []), ...goals.map((g) => ({ id: g._id as string, at: g.at, by: g.actor, op: "project.goal", text: `${g.undoes !== undefined ? "Brought back the goal" : g.fromText ? "Changed the goal" : "Wrote the goal"}${g.why ? `: ${g.why}` : ""}` }))].sort((a, b) => b.at - a.at);
  return { days: 7, rows: rows.slice(0, 5), total: rows.length, routine, ...(log?.next ? { more: true } : {}) };
}

// ---- who takes part ----------------------------------------------------------------

async function peopleIn(ctx: QueryCtx, c: Caller, w: World, p: Project) {
  const m = await loadTenantMembership(ctx, c.tenant, { viewerLogin: c.login, now: c.now }), open = w.plans.get(p.projectId) ?? [], ready = await readyFor(ctx, c, p.projectId);
  const lately = w.items.filter((i) => i.projectId === p.projectId && i.state === "done" && (i.completedAt ?? 0) > c.now - 14 * DAY_MS);
  const logins = new Set([p.lead, ...ready.filter((r) => r.named).map((r) => r.login), ...open.flatMap((i) => [i.ownerLogin, ...(i.helpers ?? []).map((h) => h.actor.split("/")[0])]), ...lately.map((i) => (i.completedBy ?? i.ownerLogin)?.split("/")[0])].filter((l): l is string => !!l && m.authorizedLogins.has(l)));
  return [...logins].map((login) => {
    const own = open.filter((i) => i.ownerLogin === login), helping = open.filter((i) => i.ownerLogin !== login && i.helpers?.some((h) => h.actor.split("/")[0] === login));
    const agents = new Map<string, { agent: string; /** The last report on work here. Nothing is known about it in between. */ heardAt: number; presence: string; /** It can start work by itself: there now, or away since `seenAt`. */ there?: boolean; seenAt?: number; /** It has work it began by itself. */ busy?: boolean; on: Array<{ id: string; title: string }> }>();
    for (const i of own) {
      const v = toView(w, i, c.now);
      if (!v.agent) continue;
      const x = agents.get(v.agent) ?? { agent: v.agent, heardAt: 0, presence: "silent", on: [] };
      if ((v.heardAt ?? 0) > x.heardAt) { x.heardAt = v.heardAt!; x.presence = v.presence; }
      x.on.push({ id: i.itemId, title: i.title });
      agents.set(v.agent, x);
    }
    for (const r of ready.filter((x) => x.login === login)) {
      const x = agents.get(r.agent) ?? { agent: r.agent, heardAt: 0, presence: "none", on: [] };
      if (!x.there || r.there) { x.there = r.there; x.seenAt = Math.max(x.seenAt ?? 0, r.at); x.busy = r.busy; }
      agents.set(r.agent, x);
    }
    return { login, name: m.nameOf.get(login) ?? login, lead: p.lead === login, you: c.login === login, open: own.length, helping: helping.length, done: lately.filter((i) => finishedBy(i, login)).length, agents: [...agents.values()].map((x) => ({ ...x, on: x.on.slice(0, 3), onTotal: x.on.length })) };
  }).sort((a, b) => Number(b.lead) - Number(a.lead) || b.open - a.open || b.helping - a.helping || (a.login < b.login ? -1 : 1));
}

// ---- what is known -------------------------------------------------------------------

/** Where a page stands, in the words a reader needs before trusting it. */
const STANDING: Record<string, [string, number]> = { conflict: ["Sources disagree", 0], disputed: ["Disagrees with a source you cannot open", 0], stale: ["May be out of date", 1], proposed: ["Not checked", 2], inferred: ["Worked out from the code", 3], verified: ["From the source", 4], decided: ["Decided", 4], superseded: ["Replaced", 5] };
function knownPage(p: Doc<"vault_pages">, pages: Map<string, Doc<"vault_pages">>, sources: Doc<"vault_sources">[], project: Project) {
  // The other side of a disagreement is only named to someone who may open it.
  const conflicts = p.conflicts.flatMap((x) => { const other = pages.get(x.pageId); return other ? [{ id: other.pageId, title: other.title, repo: other.repo, path: other.path, why: x.why }] : []; }), next = p.supersededBy ? pages.get(p.supersededBy) : undefined;
  const standing = p.status === "superseded" ? "superseded" : conflicts.length ? "conflict" : p.conflicts.length ? "disputed" : p.status === "verified" && p.kind === "decision" ? "decided" : p.status;
  return {
    ...pageRef(p), path: p.path, scope: p.projectId === project.projectId ? "project" : "repository", standing, says: STANDING[standing]![0], ...(conflicts.length ? { conflicts, why: conflicts[0]!.why } : p.conflicts.length ? { why: p.flagged } : {}),
    ...(next ? { replacedBy: { id: next.pageId, title: next.title } } : {}), ...(p.commit ? { commit: p.commit } : {}), ...(p.by ? { by: p.by } : { source: sourceLink(p, sources) }), ...(p.checkedBy ? { checkedBy: p.checkedBy, checkedAt: p.checkedAt } : {}),
  };
}
/** What to read first: a disagreement, then what was written for the project itself, then what was decided. */
const firstToRead = (p: Project) => (x: Doc<"vault_pages">) => (x.status === "superseded" ? 9 : x.conflicts.length ? 0 : x.projectId === p.projectId ? 1 : { decision: 2, setup: 3, architecture: 4, conventions: 5 }[x.kind] ?? 6);
async function knowledgeOf(ctx: QueryCtx, c: Caller, p: Project) {
  const [{ pages }, sources] = await Promise.all([pagesFor(ctx, c), ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect()]);
  const byId = new Map(pages.map((x) => [x.pageId, x])), own = pages.filter((x) => belongs(x, p));
  return { own, sources, view: (x: Doc<"vault_pages">) => knownPage(x, byId, sources, p) };
}

/** The few facts to know before anything else: where two answers stand against each other, then the newest. */
async function knownIn(ctx: QueryCtx, c: Caller, p: Project) {
  const v = await viewer(ctx, c), here = v.all.filter((f) => !f.projectId || f.projectId === p.projectId), disputed = v.groups.filter((g) => g.some((f) => here.includes(f)));
  return { total: here.length, disputed: disputed.length, top: await factsAbout(ctx, c, p.projectId, undefined, 5, v) };
}

/** Whether this person may work in each repository, as far as anybody asked GitHub. A mapping is not a permission. */
async function reposOf(ctx: QueryCtx, c: Caller, p: Project) {
  const [can, shut, sources] = await Promise.all([accessOf(ctx, c), shutRepos(ctx, c), ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect()]);
  return p.repos.map((repo) => {
    const level = can.get(repo), s = sources.find((x) => x.repo === repo && x.state !== "disconnected");
    if (shut.has(repo)) return { repo, access: "none" as const, say: "GitHub has not confirmed that you may open it. Ask the lead of the project." };
    if (!level) return { repo, access: "unknown" as const, say: "Nobody asked GitHub yet whether you may open it." };
    return { repo, access: atLeast(level, "write") ? ("write" as const) : ("read" as const), ...(s ? { clone: `https://github.com/${s.owner}/${s.repo}.git`, what: s.what } : {}) };
  });
}

// ---- finding a project ------------------------------------------------------------------

const plainName = (s: string) => s.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
/** `owner/repo`, an address of a repository, or its name alone. */
function repoIn(q: string): { owner?: string; name: string } | undefined {
  const m = /^(?:https?:\/\/[^/\s]+\/|git@[^:\s]+:|ssh:\/\/[^/\s]+\/)?(?:([\w.-]+)\/)?([\w.-]+?)(?:\.git)?\/?$/i.exec(q.trim());
  return m ? { ...(m[1] ? { owner: m[1].toLowerCase() } : {}), name: m[2]!.toLowerCase() } : undefined;
}

/** Why a project may be the one that was meant, best reason first. 1 is its own name; 5 and more is only words that fit. */
function reasonsFor(p: Project, q: string, what: Map<string, string | undefined>, ownerOf: (repo: string) => string): { at: number; why: string } | null {
  const want = plainName(q), repo = repoIn(q), found: Array<[number, string]> = [];
  if (!want) return null;
  const words = matcher(want), says = (...x: Array<string | undefined>) => words(plainName(x.filter(Boolean).join(" ")));
  if (normalizeSlug(q) === p.projectId || plainName(p.name) === want) found.push([1, "Its name"]);
  for (const a of p.aliases ?? []) { if (plainName(a) === want) found.push([1, `Also called “${a}”`]); else if (says(a)) found.push([4, `Also called “${a}”`]); }
  for (const r of p.repos) {
    if ((r.toLowerCase() === repo?.name && (!repo.owner || repo.owner === ownerOf(r))) || plainName(r) === want) found.push([2, `Uses the repository ${r}`]);
    else if (says(r)) found.push([5, `Uses the repository ${r}`]);
    else if (what.get(r) && says(what.get(r))) found.push([6, `${r}: ${what.get(r)}`]);
  }
  if (fit(p.name, q.trim()) <= 3 || says(p.name)) found.push([3, "Its name has these words"]);
  else if (fit(p.name, q.trim()) < 9) found.push([7, "Its name is close to this"]);
  if (says(p.vision?.summary, p.summary, p.name)) found.push([6, "Its goal has these words"]);
  const best = found.sort((a, b) => a[0] - b[0])[0];
  return best ? { at: best[0], why: best[1] } : null;
}

// ---- the actions ------------------------------------------------------------------------------

/** Where a place in the plan is, said with the assignment that stands there: places move, neighbours are what was meant. */
async function whereTo(ctx: QueryCtx, c: Caller, a: Record<string, any>): Promise<Failure | { item: Item; from: number; plan: Item[]; anchor: { above: string } | { below: string } }> {
  const item = await findItem(ctx, c, a.id);
  if ("ok" in item) return item;
  if (isClosedState(item.state)) return fail(409, "already_closed", `“${item.title}” is already ${item.state === "done" ? "done" : "dropped"}.`);
  if (a.back !== undefined) {
    // Where it stood may be beside work that an agent, or this person, cannot see. Only taking back a move of your own needs no name for it.
    const b = item.planBack;
    if (!c.person && !(item.planMove?.actor === c.actor && item.planMove.at === a.back)) return fail(403, "not_yours", "An agent takes back only its own last move. To move it again, name a place and the reason.");
    if (!b || b.at !== a.back) return fail(409, "changed_since", `“${item.title}” was moved again since. Nothing changed.`);
    const w = await loadWorld(ctx, c), plan = w.plans.get(item.projectId) ?? [];
    return { item, from: w.planPlace.get(item.itemId) ?? 0, anchor: b.above ? { above: b.above } : { below: b.below! }, plan };
  }
  if ([a.to, a.above, a.below].filter((x) => x !== undefined).length !== 1) return fail(400, "bad_argument", "Say one place: a number, --above or --below another assignment.");
  const w = await loadWorld(ctx, c), plan = w.plans.get(item.projectId) ?? [], from = plan.findIndex((i) => i.itemId === item.itemId) + 1, rest = plan.filter((i) => i.itemId !== item.itemId);
  if (!from) return fail(409, "project_closed", `The project of “${item.title}” is finished or stored away.`);
  if (a.to !== undefined) {
    if (!rest.length) return fail(409, "already_there", `“${item.title}” is the only open assignment.`);
    const at = Math.max(0, Math.min(rest.length, Math.round(a.to) - 1));
    return { item, from, plan, anchor: rest[at] ? { above: rest[at]!.itemId } : { below: rest.at(-1)!.itemId } };
  }
  const id = a.above ?? a.below, other = rest.find((i) => i.itemId === id);
  if (id === item.itemId) return fail(400, "bad_argument", "Name another assignment.");
  if (!other) {
    const seen = w.byId.get(id);
    return seen ? fail(409, "changed_since", `“${seen.title}” is no longer in this plan, so the place is gone. Refuse this, or choose another place.`) : fail(404, "not_found", `There is no assignment ${id}.`);
  }
  return { item, from, plan, anchor: a.above ? { above: id } : { below: id } };
}

export const PLAN: Op[] = [
  read({
    name: "project.open", title: "Open a project: its plan, what needs you, who takes part", core: true, typed: ["project"], args: { project: PROJECT },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return noProject(a.project);
      const w = await loadWorld(ctx, c), [change, stones, needs, known, repos, talks, facts] = await Promise.all([lastChange(ctx, c, p), stonesOf(ctx, c, p.projectId), needsYou(ctx, c, w), knowledgeOf(ctx, c, p), reposOf(ctx, c, p), latestTalks(ctx, c, w, p.projectId), knownIn(ctx, c, p)]);
      const plan = w.plans.get(p.projectId) ?? [], part = firstOf(plan, inPlan), all = w.items.filter((i) => i.projectId === p.projectId);
      const goals = stones.filter((m) => m.status !== "dropped").map((m) => {
        const own = all.filter((i) => i.milestoneId === m.milestoneId && i.state !== "dropped"), left = own.filter((i) => i.state !== "done").length;
        return { id: m.milestoneId, title: m.title, target: m.targetDate, reached: m.status === "done", open: left, total: own.length, under: own.some((i) => SHOW.active(i)) };
      });
      return {
        ok: true, at: c.now, project: { id: p.projectId, name: p.name, status: p.status, goal: goalText(p), goalNumber: goalNumber(p), ...(p.vision && p.visionUpdatedBy ? { goalBy: p.visionUpdatedBy, goalAt: p.visionUpdatedAt } : {}), ...(change ? { change } : {}), lead: p.lead, target: p.targetDate, aliases: p.aliases ?? [], merging: await mergingOf(ctx, c, p) },
        now: goals.find((g) => !g.reached), goals, counts: countsOf(plan, w, c.now), finished: all.filter((i) => i.state === "done").length,
        plan: await withStart(ctx, c, w, part.rows.map((i) => toView(w, i, c.now))), ...factsOf(part),
        needs: needsIn(needs, w, p.projectId), changes: await changesIn(ctx, c, w, p.projectId), people: await peopleIn(ctx, c, w, p), repos, talks, facts,
        knowledge: { total: known.own.length, check: known.own.filter(toCheck).length, top: [...known.own].filter((x) => x.status !== "superseded").sort((x, y) => firstToRead(p)(x) - firstToRead(p)(y) || y.changedAt - x.changedAt || (x.pageId < y.pageId ? -1 : 1)).slice(0, 4).map(known.view).map(({ id, title, standing, says }) => ({ id, title, standing, says })) },
      };
    },
  }),
  read({
    name: "project.plan", title: "See a project’s plan in order", typed: ["project"], args: { project: PROJECT, filter: opt(pick("Which part of the plan", FILTERS)), q: LOOK, ...paging() },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return noProject(a.project);
      const w = await loadWorld(ctx, c), fits = matcher(a.q), all = (w.plans.get(p.projectId) ?? []).filter((i) => fits(...wordsIn(w, i)));
      const part = partOf(all.filter((i) => SHOW[(a.filter ?? "all") as keyof typeof SHOW](i, w, c.now)), inPlan, a);
      return isFailure(part) ? part : { ok: true, at: c.now, open: w.projects.has(p.projectId), items: await withStart(ctx, c, w, part.rows.map((i) => toView(w, i, c.now))), counts: countsOf(all, w, c.now), ...factsOf(part) };
    },
  }),
  read({
    name: "project.knowledge", title: "See what is known about a project, and how far to trust it", core: true, typed: ["project"], args: { project: PROJECT, q: LOOK, check: opt(yes("Only what someone should check")), ...paging(20) },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return noProject(a.project);
      const known = await knowledgeOf(ctx, c, p), fits = matcher(a.q), hits = known.own.filter((x) => fits(x.title, x.lead, x.path, x.repo, x.kind));
      const part = partOf(hits.filter((x) => !a.check || toCheck(x)), (x) => [firstToRead(p)(x), -x.changedAt, x.pageId], a, 20);
      return isFailure(part) ? part : { ok: true, at: c.now, pages: part.rows.map(known.view), counts: { all: hits.length, check: hits.filter(toCheck).length }, ...factsOf(part) };
    },
  }),
  read({
    name: "project.mine", title: "See which projects you may want to open", args: { q: LOOK, ...paging() },
    run: async (ctx, c, a) => {
      const w = await loadWorld(ctx, c), needs = await needsYou(ctx, c, w), fits = matcher(a.q);
      const rows = [...w.projects.values()].map((p) => {
        const plan = w.plans.get(p.projectId) ?? [], own = plan.filter((i) => i.ownerLogin === c.login).length, n = needsIn(needs, w, p.projectId).count;
        return { p, plan, own, n };
      }).filter(({ p }) => fits(p.name, p.projectId, p.lead, p.summary, p.vision?.summary, ...(p.aliases ?? []), ...p.repos));
      // Yours first, and among them what waits for you. Never by who was active last.
      const part = partOf(rows, (x) => [x.n || x.own || x.p.lead === c.login ? 0 : 1, -x.n, -x.own, x.p.lead === c.login ? 0 : 1, x.p.name.toLowerCase(), x.p.projectId], a);
      if (isFailure(part)) return part;
      return { ok: true, at: c.now, projects: part.rows.map(({ p, plan, own, n }) => ({ id: p.projectId, name: p.name, goal: p.vision?.summary ?? p.summary, status: p.status, lead: p.lead, repos: p.repos, needs: n, yours: own, active: plan.filter(SHOW.active).length, open: plan.length, first: plan[0] && { id: plan[0].itemId, title: plan[0].title } })), ...factsOf(part), known: w.projects.size };
    },
  }),
  read({
    name: "project.find", title: "Find the project someone means, before you have its code", core: true, typed: ["q"], args: { q: str("What people call it: a product, a service, a repository or its address, or a few words about it", 300) },
    run: async (ctx, c, a) => {
      const [rows, sources, shut, can] = await Promise.all([ctx.db.query("projects").withIndex("by_tenant_projectId", (q) => q.eq("tenant", c.tenant)).collect(), ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect(), shutRepos(ctx, c), accessOf(ctx, c)]);
      // What a closed repository is for is not said, and it is no reason for a match either.
      const what = new Map(sources.filter((s) => s.state !== "disconnected" && !shut.has(s.repo) && atLeast(can.get(s.repo), "read")).map((s) => [s.repo, s.what]));
      const hits = rows.flatMap((p) => { const r = reasonsFor(p, a.q, what, (repo) => sources.find((s) => s.repo === repo)?.owner.toLowerCase() ?? c.tenant.toLowerCase()); return r ? [{ p, ...r }] : []; }).sort((x, y) => Number(isOpen(y.p)) - Number(isOpen(x.p)) || x.at - y.at || (x.p.name.toLowerCase() < y.p.name.toLowerCase() ? -1 : 1));
      const you = { login: c.login, ...(agentOf(c.actor) ? { agent: agentOf(c.actor) } : {}), org: c.tenant, person: c.person };
      const best = hits.filter((h) => isOpen(h.p) && h.at === hits[0]!.at), named = hits.length > 0 && best.length === 1 && hits[0]!.at <= 2, only = best.length === 1 && hits.filter((h) => isOpen(h.p)).length === 1 && hits[0]!.at <= 3;
      // What was named may be the project that is finished. Another one is no answer to that.
      const past = hits.length && isOpen(hits[0]!.p) ? hits.find((h) => !isOpen(h.p) && h.at < hits[0]!.at) : undefined;
      const candidates = hits.slice(0, 8).map((h) => ({ id: h.p.projectId, name: h.p.name, goal: h.p.vision?.summary ?? h.p.summary, status: h.p.status, lead: h.p.lead, repos: h.p.repos, why: h.why }));
      // One clear name opens it. A few words that happen to fit are not enough to choose for someone.
      if (past || (!named && !only)) {
        const names = candidates.slice(0, 4).map((x) => `“${x.name}” (${x.id})`).join(", ");
        return { ok: true, at: c.now, you, match: null, candidates, total: hits.length, say: !hits.length ? `No project here goes by “${a.q}”. See them all with project.list, or ask a person which one is meant.` : past ? `“${past.p.name}” is finished or stored away. Others may be meant: ${names}. Ask before you start.` : `${hits.length === 1 ? "One project may be meant, but this is not its name" : `${hits.length} projects may be meant`}: ${names}. Ask which one before you start.` };
      }
      const p = hits[0]!.p, [w, stones, known, repos] = await Promise.all([loadWorld(ctx, c), stonesOf(ctx, c, p.projectId), knowledgeOf(ctx, c, p), reposOf(ctx, c, p)]);
      const plan = w.plans.get(p.projectId) ?? [], now = stones.find((m) => m.status !== "done" && m.status !== "dropped"), missing = repos.filter((r) => r.access !== "read" && r.access !== "write");
      return {
        ok: true, at: c.now, you, match: { ...candidates[0]!, now: now && { id: now.milestoneId, title: now.title }, aliases: p.aliases ?? [] }, others: hits.length - 1, repos, counts: countsOf(plan, w, c.now), plan: plan.slice(0, 5).map((i) => toView(w, i, c.now)),
        setup: known.own.filter((x) => ["setup", "commands", "conventions"].includes(x.kind) && x.status !== "superseded").sort((x, y) => ["setup", "commands", "conventions"].indexOf(x.kind) - ["setup", "commands", "conventions"].indexOf(y.kind) || (x.pageId < y.pageId ? -1 : 1)).slice(0, 6).map(known.view),
        do: [`lattice project open ${p.projectId}`, `lattice next --project ${p.projectId}`],
        say: `“${p.name}” (${p.projectId}): ${hits[0]!.why.slice(0, 1).toLowerCase()}${hits[0]!.why.slice(1)}. ${missing.length ? `Access is not confirmed for ${missing.map((r) => r.repo).join(", ")}. ` : ""}Nothing was started.`,
      };
    },
  }),
  write({
    name: "project.move", title: "Change the order of a project’s plan", core: true, typed: ["id", "to"],
    args: { id: ID, to: opt(num("New place in the plan of its project; 1 is the top")), above: opt(str("Right above this assignment", 40)), below: opt(str("Right below this assignment", 40)), why: opt(str("Why this order serves the goal; an agent always says it", 200)), goal: opt(num("Number of the goal you weighed this against; an agent always says it")), over: opt(yes("You read why another agent placed it, and the goal still says otherwise")), follows: FOLLOWS, back: opt(num("Takes back the move that was made at this time; Undo sends it")) },
    run: async (ctx, c, a) => {
      const x = await whereTo(ctx, c, a);
      if ("ok" in x) return x;
      const { item, from } = x, p = (await projectOf(ctx, c, item.projectId))!, back = a.back !== undefined, was = item.planMove;
      let goal = (await lastGoal(ctx, c.tenant, p.projectId))?.revision ?? goalNumber(p), over: true | undefined;
      if (!c.person && !back) {
        const now = x.plan.map((i) => i.itemId), next = now.filter((id) => id !== item.itemId), [side, other] = Object.entries(x.anchor)[0]!;
        next.splice(next.indexOf(other) + (side === "above" ? 0 : 1), 0, item.itemId);
        if (next.join() === now.join()) return { ok: true, id: item.itemId, from, to: from, say: `“${item.title}” is already ${from} in the plan.` };
        const weighed = await weigh(ctx, c, p, item, { now, next }, x.plan, { goal: a.goal ?? a.follows, why: a.why, over: a.over });
        if ("error" in weighed) return fail(409, weighed.error, weighed.say, weighed.more);
        ({ goal, over } = weighed);
      }
      await placeInPlan(ctx, c, item, x.anchor);
      const to = (await loadWorld(ctx, c)).planPlace.get(item.itemId)!;
      if (from === to) return { ok: true, id: item.itemId, from, to, say: `“${item.title}” is already ${to} in the plan.` };
      // Who placed it and why is what the next one who wants to move it reads. A move that was taken back counts against an agent, never against the person.
      await ctx.db.patch(item._id, { planMove: !back ? { actor: c.actor, at: c.now, goal, why: a.why ? sanitizeOneLine(a.why, 200) : undefined, ...x.anchor, over } : was && c.person && agentOf(was.actor) && was.at === a.back ? { ...was, undone: c.actor } : undefined });
      await notify(ctx, c, item.ownerLogin, { kind: "moved", itemId: item.itemId, text: `${c.person ? c.login : byWhom(c.actor)} moved “${item.title}” from ${from} to ${to} in its project${a.why ? `: ${a.why}` : ""}.` });
      await record(ctx, c, "project.move", { itemId: item.itemId, projectId: item.projectId, from, to, why: a.why });
      return { ok: true, id: item.itemId, from, to, say: `Moved from ${from} to ${to}: “${item.title}”.`, undo: { op: "project.move", args: { id: item.itemId, back: c.now } } };
    },
  }),
];
