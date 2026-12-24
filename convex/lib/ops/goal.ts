// What a change of the goal caused, and taking it back. An agent says which of
// its changes follow from the new goal; only those go back with it. What others
// changed since, and work somebody has started, stays.
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { agentOf, attemptsOf, getItem, placeInPlan, record } from "../coord";
import { appendEvent } from "../dbHelpers";
import { byWhom, effectsOf, goalChanged, goalNumber, goalsOf, goalText, lastGoal, stillStands, type GoalChange } from "../goals";
import { hasDependencyCycle, isClosedState } from "../projects";
import { factsOf, firstOf } from "./page";
import { projectOf, stonesOf } from "./roadmap";
import { fail, num, opt, read, str, write, type Caller, type Op, type Outcome } from "./types";
import { dropItem, findItem, maySee, openAgain } from "./work";

type Item = Doc<"work_items">;
type Milestone = Doc<"milestones">;
type Project = Doc<"projects">;
type Effect = Doc<"goal_effects">;
type New = Pick<Effect, "itemId" | "milestoneId" | "field" | "before" | "after">;
const text = (v: unknown) => (v === undefined ? undefined : JSON.stringify(v));
const value = (s?: string) => (s === undefined ? undefined : JSON.parse(s));

// ---- keeping what a new goal caused ----------------------------------------

/** The words of an assignment. Once somebody has started, they work from these, so they stay. */
const WORDS = ["title", "description", "size", "labels", "repo"] as const;
const STONE = ["title", "summary", "targetDate", "after"] as const;
const ownWords = (i: Item) => Object.fromEntries([...WORDS, "milestoneId", "ownerLogin"].flatMap((k) => { const v = i[k as keyof Item]; return v === undefined ? [] : [[k, v]]; }));
const wasBeside = ({ above, below }: NonNullable<Item["planBack"]>) => (above ? { above } : { below: below! });

async function projectNow(ctx: QueryCtx, p: Project) {
  const [items, stones] = await Promise.all([
    ctx.db.query("work_items").withIndex("by_tenant_project", (q) => q.eq("tenant", p.tenant).eq("projectId", p.projectId)).collect(),
    ctx.db.query("milestones").withIndex("by_tenant_project", (q) => q.eq("tenant", p.tenant).eq("projectId", p.projectId)).collect(),
  ]);
  return { items, stones: stones.sort((a, b) => a.order - b.order) };
}

type Now = Awaited<ReturnType<typeof projectNow>>;
function changedBetween(a: Now, b: Now, now: number): New[] {
  const out: New[] = [], items = new Map(a.items.map((i) => [i.itemId, i])), stones = new Map(a.stones.map((m) => [m.milestoneId, m]));
  for (const i of b.items) {
    const was = items.get(i.itemId), itemId = i.itemId;
    if (!was) { out.push({ itemId, field: "made", after: text(ownWords(i)) }); continue; }
    if (was.state !== i.state && i.state === "dropped") out.push({ itemId, field: "state", before: text({ state: "open", ownerLogin: was.ownerLogin, stackRank: was.stackRank, byHand: was.byHand }), after: text({ state: "dropped", at: i.completedAt }) });
    if (i.planBack && i.planBack.at === now && text(i.planBack) !== text(was.planBack)) out.push({ itemId, field: "place", before: text(wasBeside(i.planBack)), after: text(now) });
    for (const k of [...WORDS, "milestoneId", "dependsOn"] as const) if (text(was[k]) !== text(i[k])) out.push({ itemId, field: k, before: text(was[k]), after: text(i[k]) });
  }
  for (const m of b.stones) {
    const was = stones.get(m.milestoneId), milestoneId = m.milestoneId;
    if (!was) { out.push({ milestoneId, field: "made", after: text({ title: m.title }) }); continue; }
    if (was.status !== m.status) out.push({ milestoneId, field: "state", before: text(was.status), after: text(m.status) });
    for (const k of STONE) if (text(was[k]) !== text(m[k])) out.push({ milestoneId, field: k, before: text(was[k]), after: text(m[k]) });
  }
  const order = (n: Now) => n.stones.filter((m) => stones.has(m.milestoneId)).map((m) => m.milestoneId), moved = order(b).find((id, n) => id !== order(a)[n]);
  if (moved) out.push({ milestoneId: moved, field: "order", before: text(order(a)), after: text(order(b)) });
  return out;
}

const keep = async (ctx: MutationCtx, c: Caller, p: Project, revision: number, rows: New[]) => { for (const r of rows) await ctx.db.insert("goal_effects", { tenant: c.tenant, projectId: p.projectId, revision, actor: c.actor, at: c.now, ...r }); };

/** Runs an action that follows from the goal that stands, and keeps what it changed with that goal. */
export async function following(ctx: MutationCtx, c: Caller, a: Record<string, any>, run: () => Promise<Outcome>): Promise<Outcome> {
  // Found as the action finds it, so work this caller cannot open is no more there than work that does not exist.
  const item = a.project || !a.id ? null : await findItem(ctx, c, a.id), id = a.project ?? (item && !("ok" in item) ? item.projectId : undefined), p = id ? await projectOf(ctx, c, id) : null;
  if (!p) return run(); // the action itself says that there is no such thing
  const last = await lastGoal(ctx, c.tenant, p.projectId), n = goalNumber(p), now = goalText(p);
  if (!last && a.follows === n) return fail(409, "goal_not_new", `The goal of ${p.name} has not changed, so nothing follows from a change of it. Leave out follows.`, { goal: n });
  if (!last || !stillStands(p, last, a.follows)) return fail(409, "goal_changed", `The goal of ${p.name} is another one than you read. ${now ? `Goal ${n} is: “${now}”.` : "It has none now."} See whether this still follows from it.`, { goal: n, ...(now ? { text: now } : {}) });
  const before = await projectNow(ctx, p), out = await run();
  if (!out.ok) return out;
  await keep(ctx, c, p, last.revision, changedBetween(before, await projectNow(ctx, p), c.now));
  return { ...out, follows: last.revision };
}

// ---- saying what followed -----------------------------------------------------

const SAID: Record<string, string> = { place: "Moved", made: "Added", title: "Renamed", description: "Changed what done looks like", size: "Changed its size", labels: "Changed its areas", repo: "Changed its repository", milestoneId: "Changed its milestone", dependsOn: "Changed what it waits for", order: "Moved", summary: "Changed its details", targetDate: "Changed its date", after: "Changed what it waits for" };
const saidOf = (e: Pick<Effect, "field" | "after">) => (e.field === "state" ? ((e.after ?? "").includes("dropped") ? "Dropped" : "Opened again") : SAID[e.field] ?? "Changed");

/** One change of the goal, with what followed from it. Work the viewer cannot open is counted and not named. */
export async function goalView(ctx: QueryCtx, c: Caller, g: GoalChange, can: (id: string) => boolean, stands: boolean) {
  const things = new Map<string, { id?: string; milestone?: string; title: string; said: string[] }>(), rows = await effectsOf(ctx, c.tenant, g.projectId, g.revision);
  let hidden = false;
  for (const e of rows) {
    if (e.itemId && !can(e.itemId)) hidden = true;
    const key = e.itemId ?? `m:${e.milestoneId}`, had = things.get(key), said = saidOf(e);
    if (had) { if (!had.said.includes(said)) had.said.push(said); continue; }
    const item = e.itemId ? await getItem(ctx, c.tenant, e.itemId) : null, stone = e.milestoneId ? (await stonesOf(ctx, c, g.projectId)).find((m) => m.milestoneId === e.milestoneId) : undefined;
    things.set(key, { ...(item ? { id: item.itemId } : stone ? { milestone: stone.milestoneId } : {}), title: item?.title ?? stone?.title ?? "", said: [said] });
  }
  return {
    goal: g.revision, by: g.actor, at: g.at, why: g.why, from: g.fromText, to: g.toText, ...(g.undoes !== undefined ? { undoes: g.undoes } : {}), ...(g.undoneBy ? { undoneBy: g.undoneBy, undoneAt: g.undoneAt } : {}), stands,
    followed: { total: things.size, rows: [...things].filter(([key]) => key.startsWith("m:") || can(key)).slice(0, 20).map(([, x]) => ({ ...x, said: x.said.join(", ") })), ...(hidden ? { hidden } : {}) },
  };
}
export type GoalView = Awaited<ReturnType<typeof goalView>>;

/** The change that made the goal what it is, for the page of the project and for whoever reads it before they start. */
export async function lastChange(ctx: QueryCtx, c: Caller, p: Project): Promise<GoalView | undefined> {
  const g = await lastGoal(ctx, c.tenant, p.projectId);
  return g ? goalView(ctx, c, g, await maySee(ctx, c), true) : undefined;
}

// ---- taking it back -------------------------------------------------------------

type Back = { did: New } | { kept: string } | null;
const STARTED = "somebody has started on it", LATER = "it was changed again since";

const untouched = async (ctx: QueryCtx, i: Item) => i.state === "ready" && !agentOf(i.ownerActor) && !i.offer && !i.helpers?.length && !i.linkedPrUrls.length && !i.linkedIntentIds.length && !(await attemptsOf(ctx, i.tenant, i.itemId)).length;

async function itemBack(ctx: MutationCtx, c: Caller, e: Effect, why: string, placed: Set<string>): Promise<Back> {
  const i = await getItem(ctx, c.tenant, e.itemId!), before = value(e.before), after = value(e.after), did = (x: Omit<New, "itemId">): Back => ({ did: { itemId: e.itemId, ...x } }), touch = { updatedAt: c.now, updatedBy: c.actor };
  if (!i) return null;
  if (e.field === "made" || (e.field === "state" && before.state === "dropped")) {
    if (i.state === "dropped") return null;
    if (!(await untouched(ctx, i))) return { kept: STARTED };
    if (e.field === "made" && text(ownWords(i)) !== text(after)) return { kept: LATER };
    const waits = (await ctx.db.query("work_items").withIndex("by_tenant_project", (q) => q.eq("tenant", c.tenant)).collect()).some((x) => !isClosedState(x.state) && x.dependsOn.includes(i.itemId));
    if (waits) return { kept: "other work waits for it" };
    await dropItem(ctx, c, i, why);
    return did({ field: "state", before: text({ state: "open", ownerLogin: i.ownerLogin, stackRank: i.stackRank, byHand: i.byHand }), after: text({ state: "dropped", at: c.now }) });
  }
  if (e.field === "state") {
    if (i.state !== "dropped" || i.completedAt !== after.at) return i.state === "dropped" ? { kept: LATER } : null;
    await openAgain(ctx, c, i, why);
    // Whoever was responsible is so again. An agent that had stopped does not start by this.
    await ctx.db.patch(i._id, { ownerLogin: before.ownerLogin, stackRank: before.stackRank, byHand: before.byHand });
    return did({ field: "state", before: text({ state: "dropped" }), after: text({ state: "open" }) });
  }
  if (isClosedState(i.state)) return null;
  if (e.field === "place") {
    if (i.planBack?.at !== after && !placed.has(i.itemId)) return { kept: "it was moved again since" };
    await placeInPlan(ctx, c, i, before);
    const now = (await getItem(ctx, c.tenant, i.itemId))!;
    if (now.planBack?.at !== c.now) return { kept: "the place it had is gone" };
    placed.add(i.itemId);
    await ctx.db.patch(i._id, { planMove: undefined });
    return did({ field: "place", before: text(wasBeside(now.planBack)), after: text(c.now) });
  }
  const free = await untouched(ctx, i);
  if (e.field === "dependsOn") {
    const [old, set] = [before as string[], after as string[]], added = set.filter((d) => !old.includes(d) && i.dependsOn.includes(d)), gone = old.filter((d) => !set.includes(d) && !i.dependsOn.includes(d));
    if (gone.length && !free) return { kept: STARTED };
    const next = [...i.dependsOn.filter((d) => !added.includes(d)), ...gone];
    if (text(next) === text(i.dependsOn)) return null;
    const all = await ctx.db.query("work_items").withIndex("by_tenant_project", (q) => q.eq("tenant", c.tenant)).collect();
    if (hasDependencyCycle(i.itemId, next, new Map(all.map((x) => [x.itemId, x.dependsOn])))) return { kept: LATER };
    await ctx.db.patch(i._id, { dependsOn: next, ...touch });
    return did({ field: "dependsOn", before: text(i.dependsOn), after: text(next) });
  }
  const k = e.field as (typeof WORDS)[number] | "milestoneId";
  if (text(i[k]) === e.before) return null;
  if (text(i[k]) !== e.after) return { kept: LATER };
  if (k !== "milestoneId" && !free) return { kept: STARTED };
  await ctx.db.patch(i._id, { [k]: before, ...touch });
  return did({ field: k, before: e.after, after: e.before });
}

async function stoneBack(ctx: MutationCtx, c: Caller, p: Project, e: Effect): Promise<Back> {
  const all = await stonesOf(ctx, c, p.projectId), m = all.find((x) => x.milestoneId === e.milestoneId), touch = { updatedAt: c.now, updatedBy: c.actor }, did = (x: Omit<New, "milestoneId">): Back => ({ did: { milestoneId: e.milestoneId, ...x } });
  if (!m) return null;
  if (e.field === "order") {
    const [old, set] = [value(e.before) as string[], value(e.after) as string[]], now = all.map((x) => x.milestoneId);
    if (text(now.filter((id) => set.includes(id))) !== text(set)) return { kept: "they were put in another order since" };
    // Milestones that came later keep their place between the others.
    const next = [...old], order = now.map((id) => (set.includes(id) ? next.shift()! : id));
    for (const [n, id] of order.entries()) await ctx.db.patch(all.find((x) => x.milestoneId === id)!._id, { order: n + 1, ...touch });
    return did({ field: "order", before: text(set), after: text(old) });
  }
  if (m.status === "done") return { kept: "it was reached" };
  if (e.field === "made") {
    if (m.status === "dropped") return null;
    const used = (await ctx.db.query("work_items").withIndex("by_tenant_project", (q) => q.eq("tenant", c.tenant).eq("projectId", p.projectId)).collect()).some((i) => i.milestoneId === m.milestoneId && i.state !== "dropped");
    if (used) return { kept: "it has work in it" };
    if (m.title !== value(e.after).title) return { kept: LATER };
    await ctx.db.patch(m._id, { status: "dropped", ...touch });
    return did({ field: "state", before: text(m.status), after: text("dropped") });
  }
  const k = e.field === "state" ? "status" : (e.field as (typeof STONE)[number]);
  if (text(m[k]) === e.before) return null;
  if (text(m[k]) !== e.after) return { kept: LATER };
  if (k === "after" && hasDependencyCycle(m.milestoneId, value(e.before) ?? [], new Map(all.map((x) => [x.milestoneId, x.after ?? []])))) return { kept: LATER };
  await ctx.db.patch(m._id, { [k]: value(e.before), ...touch } as Partial<Milestone>);
  return did({ field: e.field, before: e.after, after: e.before });
}

const things = (n: number) => `${n} ${n === 1 ? "change" : "changes"}`;

export const GOAL: Op[] = [
  read({
    name: "goal.list", title: "See how a goal changed, why, and what followed", typed: ["project"], args: { project: str("Project id", 80) },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const all = await goalsOf(ctx, c.tenant, p.projectId), can = await maySee(ctx, c), part = firstOf(all, (g) => [-g.revision], 20);
      return { ok: true, at: c.now, project: { id: p.projectId, name: p.name }, goal: goalNumber(p), text: goalText(p), changes: await Promise.all(part.rows.map((g) => goalView(ctx, c, g, can, g === all[0]))), ...factsOf(part) };
    },
  }),
  write({
    name: "goal.undo", title: "Take a goal back, with what followed from it", core: true, typed: ["project", "goal"], args: { project: str("Project id", 80), goal: num("Number of the goal to take back; project.open shows it"), why: opt(str("Reason; everyone it concerns reads it", 280)) },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const all = await goalsOf(ctx, c.tenant, p.projectId), last = all[0], g = last && (stillStands(p, last, a.goal) ? last : all.find((x) => x.revision === a.goal)), n = goalNumber(p);
      if (!g) return fail(404, "not_found", `Nobody has changed the goal of ${p.name} to number ${a.goal}, so there is nothing to take back.`, { goal: n });
      // Two people press it at the same moment: both have what they wanted.
      if (g.undoneBy) return { ok: true, id: p.projectId, goal: n, already: true, say: `${byWhom(g.undoneBy)} has taken that goal back already.` };
      if (g !== last) return fail(409, "changed_since", `The goal was changed again since. Goal ${n} is: “${goalText(p) ?? ""}”. Take that one back first, or set the goal you mean.`, { goal: n });
      if (!c.person && g.undoes !== undefined) return fail(403, "taken_back", `${byWhom(g.actor)} took the newer goal back${g.why ? `: ${g.why}` : ""}. Only a person brings it back.`, { goal: n });
      if (!c.person && !a.why?.trim()) return fail(400, "say_why", "Say why the goal goes back. Everyone it concerns reads it.");

      const next = n + 1;
      await ctx.db.patch(p._id, { vision: g.from, visionRevision: next, visionUpdatedAt: c.now, visionUpdatedBy: c.actor, projectRevision: (p.projectRevision ?? 1) + 1, updatedAt: c.now, updatedBy: c.actor });
      await appendEvent(ctx, { at: c.now, actor: c.actor, type: "project.vision.updated", tenant: c.tenant, payload: { tenant: c.tenant, projectId: p.projectId, visionRevision: next, summary: g.fromText } });
      const why = a.why?.trim() || (g.undoes !== undefined ? "The newer goal was brought back" : "The goal it was for was taken back"), can = await maySee(ctx, c);
      const placed = new Set<string>(), done = new Map<string, true>(), kept = new Map<string, { id?: string; title: string; why: string }>(), rows: New[] = [];
      // The last change goes back first, so each finds what it left behind.
      for (const e of (await effectsOf(ctx, c.tenant, p.projectId, g.revision)).reverse()) {
        const key = e.itemId ?? `m:${e.milestoneId}`, r = e.itemId ? await itemBack(ctx, c, e, why, placed) : await stoneBack(ctx, c, p, e);
        if (!r) continue;
        if ("kept" in r) {
          const i = e.itemId ? await getItem(ctx, c.tenant, e.itemId) : null, m = e.milestoneId ? (await stonesOf(ctx, c, p.projectId)).find((x) => x.milestoneId === e.milestoneId) : undefined;
          if (!i || can(i.itemId)) kept.set(key, { ...(i ? { id: i.itemId } : {}), title: i?.title ?? m?.title ?? "", why: r.kept });
          continue;
        }
        rows.push(r.did); done.set(key, true);
        if (e.itemId) await record(ctx, c, "goal.undo", { itemId: e.itemId, projectId: p.projectId, field: e.field });
      }
      await keep(ctx, c, p, next, rows);
      const now = await goalChanged(ctx, c, p, { why: a.why, undoes: g, back: done.size }), left = [...kept.values()];
      if (!now) return fail(409, "nothing_changed", "The goal already says this.");
      return {
        ok: true, id: p.projectId, goal: next, back: done.size, kept: left,
        say: `${g.fromText ? `The goal of ${p.name} is “${g.fromText}” again` : `${p.name} has no goal again`}${done.size ? `, and ${things(done.size)} went back with it` : ""}. ${left.length ? `${left.slice(0, 3).map((x) => `“${x.title}” stays as it is: ${x.why}.`).join(" ")}${left.length > 3 ? ` ${left.length - 3} more stay as well.` : ""}` : "Everyone it concerns was told."}`,
        undo: { op: "goal.undo", args: { project: p.projectId, goal: next } },
      };
    },
  }),
];
