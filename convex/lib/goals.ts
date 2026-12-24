// The goal of a project settles what comes first. This keeps every goal a
// project had, tells people when it changes, and decides whether an agent may
// move work that someone else placed. Every way to change a goal ends in
// `goalChanged`, so none of them can do it unseen.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { agentOf, notify, tenantItems, type Ident } from "./coord";
import { isClosedState } from "./projects";
import { normalizeLogin, parseActor, sanitizeOneLine } from "./sanitize";
import { loadTenantMembership } from "./tenantScope";

type Db = { db: QueryCtx["db"] };
type Project = Doc<"projects">;
type Item = Doc<"work_items">;
export type GoalChange = Doc<"goal_changes">;

export const goalText = (p: Pick<Project, "vision" | "summary">): string | undefined => p.vision?.summary ?? p.summary;
export const goalNumber = (p: Pick<Project, "vision" | "visionRevision">): number => p.visionRevision ?? (p.vision ? 1 : 0);

export const goalsOf = (ctx: Db, tenant: string, projectId: string): Promise<GoalChange[]> =>
  ctx.db.query("goal_changes").withIndex("by_project", (q) => q.eq("tenant", tenant).eq("projectId", projectId)).order("desc").collect();
export const lastGoal = (ctx: Db, tenant: string, projectId: string): Promise<GoalChange | null> =>
  ctx.db.query("goal_changes").withIndex("by_project", (q) => q.eq("tenant", tenant).eq("projectId", projectId)).order("desc").first();
export const effectsOf = (ctx: Db, tenant: string, projectId: string, revision: number): Promise<Doc<"goal_effects">[]> =>
  ctx.db.query("goal_effects").withIndex("by_change", (q) => q.eq("tenant", tenant).eq("projectId", projectId).eq("revision", revision)).collect();

/** Saving the same words again also counts up. A goal is the same one from the change that made it to the number it has now. */
export const stillStands = (p: Project, last: GoalChange | null, n: number): boolean => n <= goalNumber(p) && n >= (last?.revision ?? goalNumber(p));

/** `Jordan’s codex`, or the person alone. The page puts names in place of logins. */
export const byWhom = (actor: string): string => { const agent = agentOf(actor), login = parseActor(actor).login; return agent ? `${login}’s ${agent}` : login; };
const plainWords = (s?: string) => (s ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** What a goal says in all its parts, so that the same goal saved again is not news. */
const wholeGoal = (p: Pick<Project, "vision" | "summary">) => {
  const v = { ...p.vision, summary: goalText(p) } as Record<string, string | string[] | undefined>;
  return JSON.stringify(Object.keys(v).sort().flatMap((k) => (v[k]?.length ? [[k, v[k]]] : [])));
};
export const sameGoal = (a: Pick<Project, "vision" | "summary">, b: Pick<Project, "vision" | "summary">): boolean => wholeGoal(a) === wholeGoal(b);

/** Whoever has a part in it: who leads it, who wrote the goal before, and who has, helps with or was offered open work. */
async function affected(ctx: MutationCtx, c: Ident, p: Project, also: Array<string | undefined>): Promise<string[]> {
  const known = (await loadTenantMembership(ctx, c.tenant, { now: c.now })).authorizedLogins, open = (await tenantItems(ctx, c.tenant)).filter((i) => i.projectId === p.projectId && !isClosedState(i.state));
  const all = [c.login, p.lead, ...also, ...open.flatMap((i) => [i.ownerLogin, i.offer?.to, ...(i.helpers ?? []).map((h) => h.actor)])];
  return [...new Set(all.flatMap((x) => (x ? [normalizeLogin(parseActor(x).login)] : [])))].filter((l) => l === c.login || known.has(l));
}

/** After a project was saved: writes down that its goal is another one, and tells everyone with a part in it at once. */
export async function goalChanged(ctx: MutationCtx, c: Ident, before: Project, how: { why?: string; undoes?: GoalChange; /** How many changes went back with it. */ back?: number } = {}): Promise<GoalChange | null> {
  const p = (await ctx.db.get(before._id))!;
  if (goalNumber(p) === goalNumber(before) || sameGoal(before, p)) return null;
  const was = goalText(before), now = goalText(p), why = how.why ? sanitizeOneLine(how.why, 280) : undefined;
  const id = await ctx.db.insert("goal_changes", {
    tenant: c.tenant, projectId: p.projectId, revision: goalNumber(p), actor: c.actor, login: c.login, at: c.now, why,
    fromBy: before.visionUpdatedBy, fromText: was, toText: now, from: before.vision, to: p.vision, undoes: how.undoes?.revision,
  });
  if (how.undoes) await ctx.db.patch(how.undoes._id, { undoneBy: c.actor, undoneAt: c.now });
  // Where there was no goal, nothing anyone relied on has changed.
  if (was) {
    const said = !now ? `${byWhom(c.actor)} took the goal of ${p.name} away.` : how.undoes ? `${byWhom(c.actor)} brought back the goal of ${p.name}: “${now}”.` : now === was ? `${byWhom(c.actor)} changed what the goal of ${p.name} includes. It is still “${now}”.` : `${byWhom(c.actor)} changed the goal of ${p.name} to “${now}”.`;
    for (const to of await affected(ctx, c, p, [before.visionUpdatedBy, how.undoes?.login])) {
      await notify(ctx, c, to, { kind: "goal", evenSelf: true, link: goalLink(p.projectId, goalNumber(p)), text: `${said}${how.back ? ` ${how.back} ${how.back === 1 ? "change" : "changes"} in the plan went back with it.` : ""} ${why ? `Reason: ${why.replace(/[.\s]+$/, "")}.` : "No reason was given."}` });
    }
  }
  return ctx.db.get(id);
}

/** News of a goal says which one it is about. */
const goalLink = (projectId: string, revision: number) => `/p/${projectId}?goal=${revision}`;
export const goalOfLink = (link?: string): { project: string; goal: number } | undefined => { const m = link?.match(/^\/p\/([^/?]+)\?goal=(\d+)$/); return m ? { project: m[1]!, goal: Number(m[2]) } : undefined; };

/** The goal these words set was taken back. Only a person brings it back. */
export async function takenBack(ctx: Db, p: Project, text: string): Promise<GoalChange | undefined> {
  const same = (await goalsOf(ctx, p.tenant, p.projectId)).filter((g) => plainWords(g.toText) === plainWords(text));
  return same.length && same[0]!.undoneAt !== undefined ? same[0] : undefined;
}

// ---- who may move work that someone placed --------------------------------

export type Beside = { above: string } | { below: string };
export interface Weighed { goal: number; over?: true }
export type No = { error: string; say: string; more?: Record<string, unknown> };

const stands = (order: string[], id: string, b: { above?: string; below?: string }): boolean | undefined => {
  const at = order.indexOf(id), other = order.indexOf(b.above ?? b.below ?? "");
  return at < 0 || other < 0 ? undefined : b.above ? at < other : at > other;
};

/**
 * Whether the goal lets an agent move `item`. It has to name the goal that
 * stands and a reason. Another agent's move under the same goal is not simply
 * reversed: first its reason is read, and when both have had their say, the
 * goal does not settle it and a person does.
 */
export async function weigh(ctx: Db, c: Ident, p: Project, item: Item, order: { now: string[]; next: string[] }, plan: Item[], a: { goal?: number; why?: string; over?: boolean }): Promise<No | Weighed> {
  const last = await lastGoal(ctx, c.tenant, p.projectId), text = goalText(p), n = goalNumber(p), epoch = last?.revision ?? n;
  const is = text ? `Goal ${n} of ${p.name} is: “${text}”.` : "", more = { goal: n, ...(text ? { text } : {}) };
  if (text && a.goal === undefined) return { error: "say_goal", say: `Say which goal you weighed this against. ${is} Send it again with goal ${n} if this order serves it.`, more };
  if (text && !stillStands(p, last, a.goal!)) return { error: "goal_changed", say: `The goal is another one than you read. ${is}${last?.why ? ` It changed because: ${last.why}` : ""} Weigh the order again.`, more };
  if (!a.why?.trim()) return { error: "say_why", say: "Say in a few words why this order serves the goal. People read it beside the move.", more };
  let over: true | undefined;
  for (const x of plan) {
    const m = x.planMove;
    if (!m || m.goal !== epoch || (m.actor === c.actor && !m.undone)) continue;
    const own = x.itemId === item.itemId, held = stands(order.now, x.itemId, m), then = stands(order.next, x.itemId, m);
    if (m.undone) {
      if (own || (then && !held)) return { error: "taken_back", say: `${byWhom(m.undone)} took back an agent’s move of “${x.title}”. It stays where it is until the goal changes or a person moves it.`, more };
      continue;
    }
    if (!own && !(held && then === false)) continue;
    const said = `${byWhom(m.actor)} placed “${x.title}”${m.why ? `: ${m.why.replace(/[.\s]+$/, "")}` : " there"}.`;
    if (m.over) return { error: "goal_unclear", say: `Two sides have already moved “${x.title}” under this goal, so the goal does not settle it. ${said} Ask a person which comes first, or whether the goal should say more.`, more: { ...more, placedBy: m.actor, choices: [`ask.send ${p.lead ?? "@all"} "Which comes first in ${p.name}, and why?"`] } };
    if (!a.over) return { error: "weighed_already", say: `${said} ${is} If the goal still says otherwise, send it again with over, and give the reason that is missing from theirs.`, more: { ...more, placedBy: m.actor, why: m.why } };
    over = true;
  }
  return { goal: epoch, ...(over ? { over } : {}) };
}
