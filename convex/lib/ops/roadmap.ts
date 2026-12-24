// Projects as a roadmap: a goal, milestones in order, what blocks them, what is
// next, and progress counted from finished work rather than from opinion.
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { record, tenantItems } from "../coord";
import { hasDependencyCycle, isClosedState, normalizeSlug, type ProjectVision } from "../projects";
import { sanitizeOneLine } from "../sanitize";
import { updateVisionCore, upsertMilestoneCore, upsertProjectCore } from "../../projects";
import { pagesFor, shutRepos } from "../access";
import { byWhom, goalNumber, goalText, lastGoal, sameGoal, takenBack } from "../goals";
import { pageRef } from "./context";
import { lastChange } from "./goal";
import { fail, FOLLOWS, list, num, opt, pick, read, str, write, yes, type Caller, type Op } from "./types";
import { factsOf, firstOf, inOrder, isFailure, LOOK, matcher, paging, partOf, type Order } from "./page";
import { loadWorld, toView, type ItemView, type World, wordsIn } from "./views";
import { byFinish, inPlan } from "./work";

type Milestone = Doc<"milestones">;
const PROJECT = str("Project id", 80), STONE = str("Milestone id", 80);

export const projectOf = (ctx: { db: QueryCtx["db"] }, c: Caller, id: string) =>
  ctx.db.query("projects").withIndex("by_tenant_projectId", (q) => q.eq("tenant", c.tenant).eq("projectId", normalizeSlug(id) ?? id)).first();
export const stonesOf = async (ctx: { db: QueryCtx["db"] }, c: Caller, projectId: string) =>
  (await ctx.db.query("milestones").withIndex("by_tenant_project", (q) => q.eq("tenant", c.tenant).eq("projectId", projectId)).collect()).sort((a, b) => a.order - b.order);

export interface Tally { total: number; done: number; proved: number; working: number; percent: number }
export function tally(items: Pick<Doc<"work_items">, "state" | "proof" | "ownerActor">[]): Tally {
  const live = items.filter((i) => i.state !== "dropped");
  const done = live.filter((i) => i.state === "done");
  return {
    total: live.length, done: done.length, proved: done.filter((i) => i.proof?.kind === "merged").length,
    working: live.filter((i) => i.state === "in_progress" || i.state === "in_review").length,
    percent: live.length ? Math.round((100 * done.length) / live.length) : 0,
  };
}

/** Whether the date and what is left fit together, said as a fact. Undefined while there is more than a week. */
export function pressing(m: Pick<Milestone, "targetDate" | "status">, t: Pick<Tally, "total" | "done">, now: number): string | undefined {
  if (!m.targetDate || m.status === "done" || m.status === "dropped" || (t.total > 0 && t.done === t.total)) return undefined;
  const days = Math.ceil((Date.parse(m.targetDate) + 86_400_000 - now) / 86_400_000) - 1;
  if (!(days >= 0 && days <= 7)) return undefined;
  return `${days === 0 ? "Due today" : days === 1 ? "1 day left" : `${days} days left`}, ${!t.total ? "nothing planned" : t.done ? `${t.total - t.done} still open` : "none done"}`;
}

/** How many rows of one milestone come with the roadmap; project.items has the rest. */
const SHOWN = 20;
/** Open work in the order of the project's plan, then what finished last. */
const inProject = (w: World) => (i: Doc<"work_items">): Order => (w.place.has(i.itemId) ? [0, ...inPlan(i)] : [1, ...byFinish(i)]);

function stoneView(w: World, c: Caller, m: Milestone, all: Milestone[]) {
  const own = w.items.filter((i) => i.projectId === m.projectId && i.milestoneId === m.milestoneId);
  const part = firstOf(own, inProject(w), SHOWN), views = inOrder(own, inProject(w)).map((i) => toView(w, i, c.now));
  const waitsFor = (m.after ?? []).flatMap((id) => { const x = all.find((o) => o.milestoneId === id); return x && x.status !== "done" ? [{ id, title: x.title }] : []; });
  const t = tally(own);
  const open = views.filter((v) => v.state !== "done" && v.state !== "dropped");
  const ready = t.total > 0 && t.done === t.total && m.status !== "done";
  return {
    id: m.milestoneId, title: m.title, summary: m.summary, status: m.status, order: m.order, target: m.targetDate, after: m.after ?? [], waitsFor,
    late: !!m.targetDate && m.status !== "done" && Date.parse(m.targetDate) + 86_400_000 < c.now, pressing: pressing(m, t, c.now),
    stage: m.status === "done" ? "reached" : m.status === "dropped" ? "dropped" : waitsFor.length ? "waiting" : ready ? "ready" : t.working || t.done ? "under way" : "not started",
    progress: t, items: views.slice(0, SHOWN), itemsTotal: views.length, itemsNext: part.next, blockers: blockersOf(open), next: open.filter((v) => v.next.kind === "free" || v.next.kind === "do" || v.next.kind === "review" || v.next.kind === "connect").slice(0, 3),
  };
}
const STUCK = ["wait", "settle", "ask", "silent"];
/** Left out before a few are taken: the first five may all wait while the sixth does not. */
const movable = (open: ItemView[]) => open.filter((v) => !STUCK.includes(v.next.kind));
/** What cannot go on, and work nobody has reported on. Silence does not say that it stopped, so it is never counted as held up. */
const blockersOf = (open: ItemView[]) => open.filter((v) => STUCK.includes(v.next.kind)).map((v) => ({ id: v.id, n: v.n, title: v.title, kind: v.next.kind, why: v.next.kind === "wait" && v.waitsOn.length && !v.waitsOn.some((r) => r.dropped) ? `Waits for ${v.waitsOn.map((r) => `${r.n ? `#${r.n} ` : ""}“${r.title}”`).join(", ")}` : v.next.text, who: v.next.who, holdingUp: v.holdingUp.length }));

/** Work in a repository the caller cannot open still holds a project up. That it exists is said, and nothing else about it. */
async function workLeft(ctx: QueryCtx, c: Caller, open: Doc<"work_items">[], where = "") {
  const shut = await shutRepos(ctx, c), seen = open.filter((i) => !i.repo || !shut.has(i.repo)), one = open.length === 1;
  const names = `${seen.slice(0, 3).map((i) => `“${i.title}”`).join(", ")}${seen.length > 3 ? " and more" : ""}`;
  return fail(409, "work_left", seen.length < open.length ? `Work is still open${where}, some of it in a repository you cannot open${seen.length ? `. You can see: ${names}` : ""}. It has to be finished, moved or dropped first.`
    : `${open.length} ${one ? "assignment is" : "assignments are"} still open${where}: ${names}. Finish, move or drop ${one ? "it" : "them"} first.`, { open: seen.map((i) => ({ id: i.itemId, title: i.title })) });
}

async function editStone(ctx: MutationCtx, c: Caller, m: Milestone, patch: Partial<Milestone>) {
  await ctx.db.patch(m._id, { ...patch, updatedBy: c.actor, updatedAt: c.now });
  await record(ctx, c, "milestone.edit", { projectId: m.projectId, milestoneId: m.milestoneId, status: patch.status });
}

export const ROADMAP: Op[] = [
  read({
    name: "project.list", title: "See projects", core: true, args: { all: opt(yes("Include finished ones")), old: opt(yes("Only finished and stored away ones")), q: LOOK, ...paging() },
    run: async (ctx, c, a) => {
      const [w, rows] = await Promise.all([loadWorld(ctx, c), ctx.db.query("projects").withIndex("by_tenant_projectId", (q) => q.eq("tenant", c.tenant)).collect()]), fits = matcher(a.q);
      const part = partOf(rows.filter((p) => (a.old ? p.status !== "active" && p.status !== "paused" : a.all || p.status === "active" || p.status === "paused") && fits(p.name, p.projectId, p.summary, p.vision?.summary, p.lead, ...p.repos)), (p) => [p.projectId], a);
      if (isFailure(part)) return part;
      const out = await Promise.all(part.rows.map(async (p) => {
        const items = w.items.filter((i) => i.projectId === p.projectId), stones = await stonesOf(ctx, c, p.projectId);
        const now = stones.find((m) => m.status !== "done" && m.status !== "dropped");
        const open = items.filter((i) => !isClosedState(i.state)).map((i) => toView(w, i, c.now)).sort((x, y) => (x.plan ?? 1e9) - (y.plan ?? 1e9));
        const stuck = blockersOf(open), next = movable(open)[0], reached = stones.filter((m) => m.status === "done");
        return {
          id: p.projectId, name: p.name, goal: p.vision?.summary ?? p.summary, status: p.status, lead: p.lead, target: p.targetDate, repos: p.repos,
          progress: tally(items), milestone: now && { id: now.milestoneId, title: now.title, pressing: pressing(now, tally(items.filter((i) => i.milestoneId === now.milestoneId)), c.now) }, milestones: stones.filter((m) => m.status !== "dropped").length, reached: reached.length,
          unproved: reached.filter((m) => { const t = tally(items.filter((i) => i.milestoneId === m.milestoneId)); return t.done > t.proved; }).length,
          blockers: stuck.filter((b) => b.kind !== "silent").length, silent: stuck.filter((b) => b.kind === "silent").length, people: [...new Set(open.flatMap((v) => v.owner ?? []))], next: next && { id: next.id, title: next.title, text: next.next.text },
        };
      }));
      return { ok: true, at: c.now, projects: out, ...factsOf(part) };
    },
  }),
  read({
    name: "project.items", title: "See the work of one project", typed: ["project"],
    args: { project: PROJECT, milestone: opt(str("Only this milestone; “none” for work outside every milestone", 80)), q: LOOK, ...paging() },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const [w, stones] = await Promise.all([loadWorld(ctx, c), stonesOf(ctx, c, p.projectId)]), known = new Set(stones.map((m) => m.milestoneId)), fits = matcher(a.q);
      const own = w.items.filter((i) => i.projectId === p.projectId && (!a.milestone || (a.milestone === "none" ? (!i.milestoneId || !known.has(i.milestoneId)) && i.state !== "dropped" : i.milestoneId === a.milestone)) && fits(...wordsIn(w, i)));
      const part = partOf(own, inProject(w), a);
      return isFailure(part) ? part : { ok: true, at: c.now, items: part.rows.map((i) => toView(w, i, c.now)), ...factsOf(part) };
    },
  }),
  read({
    name: "project.roadmap", title: "Open a project’s roadmap", core: true, typed: ["project"], args: { project: PROJECT },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const [w, stones, { pages }, change] = await Promise.all([loadWorld(ctx, c), stonesOf(ctx, c, p.projectId), pagesFor(ctx, c), lastChange(ctx, c, p)]);
      const items = w.items.filter((i) => i.projectId === p.projectId);
      const milestones = stones.map((m) => stoneView(w, c, m, stones));
      const known = new Set(stones.map((m) => m.milestoneId));
      const loose = firstOf(items.filter((i) => (!i.milestoneId || !known.has(i.milestoneId)) && i.state !== "dropped"), inProject(w), SHOWN);
      const open = items.filter((i) => !isClosedState(i.state)).map((i) => toView(w, i, c.now)).sort((x, y) => (x.plan ?? 1e9) - (y.plan ?? 1e9));
      const proof = items.filter((i) => i.state === "done").sort((x, y) => (y.completedAt ?? 0) - (x.completedAt ?? 0)).slice(0, 12)
        .map((i) => ({ id: i.itemId, title: i.title, summary: i.completedSummary, at: i.completedAt, proof: i.proof?.kind ?? "said", ref: i.proof?.ref }));
      return {
        ok: true, at: c.now,
        project: { id: p.projectId, name: p.name, status: p.status, lead: p.lead, target: p.targetDate, repos: p.repos, summary: p.summary, goal: p.vision?.summary ?? p.summary, outcomes: p.vision?.goals ?? [], notGoals: p.vision?.nonGoals ?? [], vision: p.vision, revision: goalNumber(p), ...(change ? { change } : {}) },
        progress: tally(items), milestones, loose: loose.rows.map((i) => toView(w, i, c.now)), looseTotal: loose.total, looseNext: loose.next, proofTotal: items.filter((i) => i.state === "done").length, blockers: blockersOf(open), next: movable(open).slice(0, 5), proof,
        reading: pages.filter((x) => x.projectId === p.projectId || (x.kind === "architecture" && p.repos.includes(x.repo))).slice(0, 6).map(pageRef),
      };
    },
  }),
  write({
    name: "project.add", title: "Start a project", typed: ["id", "name"], args: { id: str("Short id, such as reader-v2", 60), name: str("Name", 120), goal: opt(str("What is true when it is finished", 400)), repos: opt(list("Repository names", 100)), lead: opt(str("Login of the lead")), target: opt(str("Target date, YYYY-MM-DD", 10)) },
    run: async (ctx, c, a) => {
      const r = await upsertProjectCore(ctx, { ...c, projectId: a.id, name: a.name, summary: a.goal, vision: a.goal ? ({ summary: a.goal } as ProjectVision) : undefined, repos: a.repos, lead: a.lead ?? c.login, targetDate: a.target, createOnly: true });
      if (!r.ok) return fail(r.status, r.error, r.error === "already_exists" ? `There is already a project ${a.id}.` : `It could not be started (${r.error.replace(/_/g, " ")}).`);
      return { ok: true, id: normalizeSlug(a.id), say: `Started ${a.name}.` };
    },
  }),
  write({
    name: "project.edit", title: "Change a project", typed: ["project"], args: { project: PROJECT, name: opt(str("Name", 120)), status: opt(pick("Status", ["active", "paused", "done", "archived"])), repos: opt(list("Repository names", 100)), lead: opt(str("Lead")), target: opt(str("Target date, YYYY-MM-DD", 10)), aliases: opt(list("Other names people use for it, such as a service or an earlier name", 80)) },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const open = (await tenantItems(ctx, c.tenant)).filter((i) => i.projectId === p.projectId && !isClosedState(i.state));
      if (a.status === "done" && open.length) return workLeft(ctx, c, open, ` in ${p.name}`);
      const r = await upsertProjectCore(ctx, { ...c, projectId: p.projectId, name: a.name ?? p.name, summary: p.summary, status: a.status ?? p.status, repos: a.repos ?? p.repos, lead: a.lead ?? p.lead, targetDate: a.target ?? p.targetDate });
      if (r.ok && a.aliases) await ctx.db.patch(p._id, { aliases: [...new Set((a.aliases as string[]).map((x) => sanitizeOneLine(x, 80)).filter(Boolean))].slice(0, 20) });
      return r.ok ? { ok: true, id: p.projectId, say: `Changed ${a.name ?? p.name}.` } : fail(r.status, r.error, `It could not be changed (${r.error.replace(/_/g, " ")}).`);
    },
  }),
  write({
    name: "project.goal", title: "Set the goal", core: true, typed: ["project", "goal"], args: { project: PROJECT, goal: str("What is true when it is finished", 400), why: opt(str("Why it changes; everyone it concerns reads it at once", 280)), outcomes: opt(list("Things people can then do", 200)), notGoals: opt(list("What it will not do", 200)), revision: opt(num("Goal number you last saw; refused if it changed")) },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const vision = { ...p.vision, summary: a.goal, ...(a.outcomes ? { goals: a.outcomes } : {}), ...(a.notGoals ? { nonGoals: a.notGoals } : {}) } as ProjectVision, was = goalText(p), n = goalNumber(p);
      const stale = a.revision !== undefined && a.revision !== n;
      if (!stale && sameGoal(p, { ...p, vision })) return { ok: true, id: p.projectId, revision: n, say: `That is already the goal of ${p.name}. Nobody was told.` };
      if (!stale && was && !c.person) {
        const last = await lastGoal(ctx, c.tenant, p.projectId), back = await takenBack(ctx, p, a.goal);
        if (!a.why?.trim()) return fail(400, "say_why", `Say why the goal changes: what was said, by whom. Everyone it concerns reads it at once. Goal ${n} is now: “${was}”.`, { goal: n, text: was });
        if (back) return fail(403, "taken_back", `${byWhom(back.undoneBy!)} took this goal back. Only a person brings it back.`, { goal: n, text: was });
        // Someone else changed it: whoever writes over that has to have read it.
        if (a.revision === undefined && last?.fromText && last.actor !== c.actor) return fail(409, "say_revision", `${byWhom(last.actor)} changed this goal${last.why ? `: ${last.why.replace(/[.\s]+$/, "")}` : ""}. Goal ${n} is now: “${was}”. If it still has to change, send revision ${n}.`, { goal: n, text: was });
      }
      const r = await updateVisionCore(ctx, { ...c, projectId: p.projectId, vision, expectedVisionRevision: a.revision, why: a.why });
      return r.ok ? { ok: true, id: p.projectId, revision: r.visionRevision, say: !was ? `The goal of ${p.name} is set. Agents see it with every assignment.` : `The goal of ${p.name} changed, and everyone it concerns was told.${c.person ? "" : ` Now look at the plan. Send follows ${r.visionRevision} with each change this goal is the reason for, so that one step takes all of it back.`}`, ...(was ? { undo: { op: "goal.undo", args: { project: p.projectId, goal: r.visionRevision } } } : {}) }
        : fail(r.status, r.error, r.error === "vision_revision_conflict" ? `Someone changed the goal since you read it. It now says: ${p.vision?.summary ?? ""}` : "The goal could not be saved.", { revision: p.visionRevision ?? 0 });
    },
  }),
  write({
    name: "milestone.add", title: "Add a milestone", typed: ["project", "title"], args: { project: PROJECT, title: str("What is true when it is reached", 120), summary: opt(str("More detail", 1000)), after: opt(list("Milestones that must be reached first", 80)), target: opt(str("Target date, YYYY-MM-DD", 10)), follows: FOLLOWS },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const stones = await stonesOf(ctx, c, p.projectId);
      const missing = (a.after ?? []).find((id: string) => !stones.some((m) => m.milestoneId === id));
      if (missing) return fail(404, "not_found", `There is no milestone ${missing} in ${p.name}.`);
      const same = stones.find((m) => m.title === sanitizeOneLine(a.title, 120) && m.status !== "dropped");
      if (same) return { ok: true, id: same.milestoneId, say: "That milestone already exists." };
      const r = await upsertMilestoneCore(ctx, { ...c, projectId: p.projectId, title: a.title, summary: a.summary, targetDate: a.target });
      if (!r.ok) return fail(r.status, r.error, `It could not be added (${r.error.replace(/_/g, " ")}).`);
      const row = (await stonesOf(ctx, c, p.projectId)).find((m) => m.milestoneId === r.milestone.milestoneId)!;
      if (a.after?.length) await ctx.db.patch(row._id, { after: a.after });
      return { ok: true, id: row.milestoneId, say: `Added “${row.title}”.` };
    },
  }),
  write({
    name: "milestone.edit", title: "Change a milestone", typed: ["project", "milestone"],
    args: { project: PROJECT, milestone: STONE, title: opt(str("Title", 120)), summary: opt(str("More detail", 1000)), after: opt(list("Milestones that must be reached first", 80)), target: opt(str("Target date, or none", 10)), at: opt(num("Place on the roadmap; 1 is first")), drop: opt(yes("Drop it")), reopen: opt(yes("Open it again")), follows: FOLLOWS },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project), stones = p ? await stonesOf(ctx, c, p.projectId) : [];
      const m = stones.find((x) => x.milestoneId === a.milestone);
      if (!p || !m) return fail(404, "not_found", `There is no milestone ${a.milestone} in ${a.project}.`);
      if (a.after) {
        const missing = a.after.find((id: string) => !stones.some((x) => x.milestoneId === id));
        if (missing) return fail(404, "not_found", `There is no milestone ${missing} in ${p.name}.`);
        if (hasDependencyCycle(m.milestoneId, a.after, new Map(stones.map((x) => [x.milestoneId, x.after ?? []])))) return fail(409, "would_loop", "Those milestones already wait for this one.");
      }
      if (a.target && a.target !== "none" && !(/^\d{4}-\d{2}-\d{2}$/.test(a.target) && !Number.isNaN(Date.parse(a.target)))) return fail(400, "invalid_target_date", "Write the date as YYYY-MM-DD.");
      if (a.at !== undefined) {
        const rest = stones.filter((x) => x !== m);
        rest.splice(Math.max(0, Math.round(a.at) - 1), 0, m);
        for (const [n, x] of rest.entries()) if (x.order !== n + 1) await ctx.db.patch(x._id, { order: n + 1 });
      }
      await editStone(ctx, c, m, {
        ...(a.title ? { title: sanitizeOneLine(a.title, 120) } : {}), ...(a.summary !== undefined ? { summary: a.summary || undefined } : {}), ...(a.after ? { after: a.after } : {}),
        ...(a.target ? { targetDate: a.target === "none" ? undefined : a.target } : {}), ...(a.drop ? { status: "dropped" as const } : a.reopen ? { status: "active" as const } : {}),
      });
      return { ok: true, id: m.milestoneId, say: a.drop ? `Dropped “${m.title}”. Its assignments stay on the list.` : `Changed “${a.title ?? m.title}”.` };
    },
  }),
  write({
    name: "milestone.done", title: "Mark a milestone reached", typed: ["project", "milestone", "evidence"], args: { project: PROJECT, milestone: STONE, evidence: str("What shows it was reached: a link, a result, what someone tried", 400) },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      const m = p && (await stonesOf(ctx, c, p.projectId)).find((x) => x.milestoneId === a.milestone);
      if (!p || !m) return fail(404, "not_found", `There is no milestone ${a.milestone} in ${a.project}.`);
      if (m.status === "done") return { ok: true, id: m.milestoneId, say: `“${m.title}” was already reached.` };
      const items = (await tenantItems(ctx, c.tenant)).filter((i) => i.projectId === p.projectId && i.milestoneId === m.milestoneId);
      const open = items.filter((i) => !isClosedState(i.state));
      if (open.length) return workLeft(ctx, c, open);
      const t = tally(items);
      await editStone(ctx, c, m, { status: "done", summary: [m.summary, `Reached: ${sanitizeOneLine(a.evidence, 400)}`].filter(Boolean).join("\n\n") });
      await record(ctx, c, "milestone.done", { projectId: p.projectId, milestoneId: m.milestoneId, title: m.title, evidence: a.evidence, proved: t.proved, done: t.done });
      const opened = (await stonesOf(ctx, c, p.projectId)).filter((x) => x.after?.includes(m.milestoneId) && x.status !== "done").map((x) => x.title);
      return { ok: true, id: m.milestoneId, proved: t.proved, done: t.done, say: `“${m.title}” is reached. ${t.proved} of ${t.done} ${t.done === 1 ? "assignment" : "assignments"} merged on GitHub.${opened.length ? ` Next: ${opened.join(", ")}.` : ""}` };
    },
  }),
];
