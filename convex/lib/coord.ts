// How agents share work without waiting for each other. The rules live here and
// every caller (actions, the GitHub receiver, the older intent API) uses them:
//   1. An assignment has one responsible person, but nobody can veto progress.
//   2. A file is held by one assignment at a time. Whoever comes second leaves
//      that one file and carries on with the rest.
//   3. Asking is not having: a request stays "asked" until it is confirmed.
//   4. Every claim has a number. A report from an earlier claim is refused, so
//      two agents never both believe they have the work.
import type { Doc } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { shutRepos } from "./access";
import { holdOf, isRun, reachable, runOf, type Claim } from "./claims";
import { HOUR_MS, MAX_ASK_LENGTH } from "./constants";
import { appendEvent } from "./dbHelpers";
import { compareWorkItems, isClosedState } from "./projects";
import { normalizeFilePath, parseActor, sanitizeOneLine } from "./sanitize";
import { CLOSE, closeness } from "./similar";

export const REQUEST_DUE_MS = 30 * 60_000;
export const OFFER_TTL_MS = 24 * HOUR_MS;
/** With no report for this long we say so, and another agent may carry on. */
export const SILENT_MS = 24 * HOUR_MS;
/** A report this recent shows as "reporting". */
export const FRESH_MS = 2 * HOUR_MS;

type Item = Doc<"work_items">;
type FileRow = Doc<"item_files">;
type Db = { db: QueryCtx["db"] };

export interface Ident {
  tenant: string;
  login: string;
  actor: string;
  now: number;
  /** The claim of the running agent this call comes from, when it was started by a watcher. */
  claim?: Claim;
}

export function newId(prefix: string, size = 5): string {
  const alphabet = "0123456789abcdefghjkmnpqrstvwxyz";
  const bytes = crypto.getRandomValues(new Uint8Array(size));
  return prefix + [...bytes].map((b) => alphabet[b % alphabet.length]).join("");
}

// ---- automations ----------------------------------------------------------

export const AUTOMATIONS = {
  next: ["Take the next assignment", "A free agent takes the highest one that nothing is holding up.", "Agents wait until someone gives them work."],
  files: ["Share files safely", "An agent starts on the files nobody else has, and leaves a shared one until the other work merges.", "Shared files are only pointed out, never held."],
  pickup: ["Start work without its person", "An agent that a watcher keeps ready starts what was given to its person, or the highest free work, by itself.", "Agents start only when a person starts them."],
  resume: ["Pick up work that went silent", "When an agent has not reported for a day, or a run that started by itself stopped checking in, another can carry on. The responsible person is told, not asked.", "Silent work waits until someone moves it."],
  close: ["Finish work when it merges", "When GitHub says the pull request merged and every part of the request was shown, the assignment is done and whatever waited for it can start.", "Someone marks each one done."],
  asks: ["Deal with questions", "A running agent takes a question sent to you, does it and answers. What needs a person is brought to you with the whole text.", "Every question waits for a person."],
  chase: ["Notice missing answers", "If a request is not confirmed in 30 minutes, whoever asked is told.", "Requests stay open until someone looks."],
  vault: ["Keep knowledge up to date", "Connected repositories are read again when they change.", "Pages stay as they were last read."],
} as const;
export type AutomationKey = keyof typeof AUTOMATIONS;

export async function automationOn(ctx: Db, tenant: string, key: AutomationKey): Promise<boolean> {
  const row = await ctx.db.query("automations").withIndex("by_key", (q) => q.eq("tenant", tenant).eq("key", key)).first();
  return row?.on ?? true;
}

// ---- telling people -------------------------------------------------------

/** News carries a whole answer; what cut it before was the only place some people read it. */
const NEWS_MAX = MAX_ASK_LENGTH + 400;

export async function notify(
  ctx: MutationCtx,
  c: Ident,
  to: string | undefined,
  n: { kind: string; text: string; itemId?: string; link?: string; needsYou?: boolean; evenSelf?: boolean },
): Promise<void> {
  if (!to || (to === c.login && !n.evenSelf)) return;
  await ctx.db.insert("notices", {
    tenant: c.tenant, login: to, kind: n.kind, text: sanitizeOneLine(n.text, NEWS_MAX), itemId: n.itemId, link: n.link,
    needsYou: n.needsYou ?? false, actor: c.actor, at: c.now,
  });
}

export async function record(ctx: MutationCtx, c: Ident, op: string, payload: Record<string, unknown>): Promise<void> {
  await appendEvent(ctx, { at: c.now, actor: c.actor, type: "coord", tenant: c.tenant, payload: { op, ...payload } });
}

/** The title of other work, for news to someone who may not be allowed to know it. */
export async function titleFor(ctx: Db, tenant: string, login: string | undefined, other: Item): Promise<string> {
  return other.repo && login && (await shutRepos(ctx, { tenant, login })).has(other.repo) ? "other work" : `“${other.title}”`;
}

// ---- items and their order ------------------------------------------------

export async function getItem(ctx: Db, tenant: string, itemId: string): Promise<Item | null> {
  const row = await ctx.db.query("work_items").withIndex("by_itemId", (q) => q.eq("itemId", itemId)).first();
  return row && row.tenant === tenant ? row : null;
}

export async function tenantItems(ctx: Db, tenant: string): Promise<Item[]> {
  return ctx.db.query("work_items").withIndex("by_tenant_project", (q) => q.eq("tenant", tenant)).collect();
}

export async function activeProjects(ctx: Db, tenant: string): Promise<Map<string, Doc<"projects">>> {
  const rows = await ctx.db.query("projects").withIndex("by_tenant_projectId", (q) => q.eq("tenant", tenant)).collect();
  return new Map(rows.filter((p) => p.status === "active" || p.status === "paused").map((p) => [p.projectId, p]));
}

/** Ranked rows first, in their order; anything never ranked follows by priority. */
export function byStack(a: Item, b: Item): number {
  if (a.stackRank !== undefined && b.stackRank !== undefined) return a.stackRank - b.stackRank || compareWorkItems(a, b);
  if (a.stackRank !== undefined) return -1;
  if (b.stackRank !== undefined) return 1;
  return compareWorkItems(a, b);
}

export function openStack(items: Item[], projects: Map<string, unknown>): Item[] {
  return items.filter((i) => !isClosedState(i.state) && projects.has(i.projectId)).sort(byStack);
}

/** Puts `itemId` at `position` (1 is the top) and returns where it was and is. */
export async function placeInStack(ctx: MutationCtx, c: Ident, itemId: string, position: number): Promise<{ from: number; to: number }> {
  const stack = openStack(await tenantItems(ctx, c.tenant), await activeProjects(ctx, c.tenant));
  const from = stack.findIndex((i) => i.itemId === itemId);
  if (from < 0) return { from: 0, to: 0 };
  const [moved] = stack.splice(from, 1);
  const to = Math.max(0, Math.min(stack.length, Math.round(position) - 1));
  stack.splice(to, 0, moved!);
  const before = stack[to - 1]?.stackRank, after = stack[to + 1]?.stackRank;
  const ranked = stack.every((i) => i === moved || i.stackRank !== undefined);
  const mid = before === undefined ? (after ?? 1024) - 1024 : after === undefined ? before + 1024 : (before + after) / 2;
  if (ranked && (before === undefined || mid > before) && (after === undefined || mid < after)) {
    await ctx.db.patch(moved!._id, { stackRank: mid });
  } else {
    // Someone was never ranked, or there is no room left between two numbers.
    for (const [n, i] of stack.entries()) await ctx.db.patch(i._id, { stackRank: (n + 1) * 1024 });
  }
  return { from: from + 1, to: to + 1 };
}

/** The order inside one project. What has no place of its own yet follows in the order of the team. */
export function byPlan(a: Item, b: Item): number {
  if (a.planRank !== undefined && b.planRank !== undefined) return a.planRank - b.planRank || byStack(a, b);
  if (a.planRank !== undefined) return -1;
  if (b.planRank !== undefined) return 1;
  return byStack(a, b);
}
export const openPlan = (items: Item[], projectId: string): Item[] => items.filter((i) => i.projectId === projectId && !isClosedState(i.state)).sort(byPlan);

/** Every assignment of a project in the order of its plan. Finished work keeps its place, so that opening it again puts it back there. */
const wholePlan = async (ctx: MutationCtx, tenant: string, projectId: string): Promise<Item[]> =>
  (await ctx.db.query("work_items").withIndex("by_tenant_project", (q) => q.eq("tenant", tenant).eq("projectId", projectId)).collect()).sort(byPlan);

/** Keeps a project's present order as its own, so that a change to the list of the team no longer changes it. */
export async function keepPlan(ctx: MutationCtx, tenant: string, projectId: string): Promise<Item[]> {
  const plan = await wholePlan(ctx, tenant, projectId);
  let last = 0;
  // What has a place keeps its number. The rest stands behind it, in the order it is shown.
  for (const [n, i] of plan.entries()) {
    last = i.planRank ?? last + 1024;
    if (i.planRank === undefined) { await ctx.db.patch(i._id, { planRank: last }); plan[n] = { ...i, planRank: last }; }
  }
  return plan;
}

/** Puts an assignment right above or below another one of its project. Everything else keeps its order. */
export async function placeInPlan(ctx: MutationCtx, c: Ident, item: Item, where: { above: string } | { below: string }): Promise<void> {
  const whole = await keepPlan(ctx, c.tenant, item.projectId), was = whole.findIndex((i) => i.itemId === item.itemId), plan = whole.filter((i) => i.itemId !== item.itemId);
  const anchor = plan.findIndex((i) => i.itemId === ("above" in where ? where.above : where.below));
  if (anchor < 0) return;
  const at = "above" in where ? anchor : anchor + 1, before = plan[at - 1]?.planRank, after = plan[at]?.planRank;
  const mid = before === undefined ? after! - 1024 : after === undefined ? before + 1024 : (before + after) / 2;
  // Its true neighbour, also when that is finished or hidden from whoever moves it: Undo goes back there.
  const planBack = { at: c.now, ...(plan[was] ? { above: plan[was]!.itemId } : { below: plan[was - 1]!.itemId }) };
  if ((before === undefined || mid > before) && (after === undefined || mid < after)) return void (await ctx.db.patch(item._id, { planRank: mid, planBack }));
  // There is no room left between two numbers.
  await ctx.db.patch(item._id, { planBack });
  for (const [n, i] of [...plan.slice(0, at), item, ...plan.slice(at)].entries()) await ctx.db.patch(i._id, { planRank: (n + 1) * 1024 });
}
/** A part that was split off stands right below the original, also in a project with an order of its own. */
export async function followInPlan(ctx: MutationCtx, c: Ident, part: Item, original: Item): Promise<void> {
  if (original.planRank !== undefined) await placeInPlan(ctx, c, part, { below: original.itemId });
}

export function agentOf(actor: string | undefined): string | undefined {
  const agent = actor && parseActor(actor).agent;
  // "handoff" marks a named handoff nobody has picked up; "web" is a person.
  return agent && agent !== "handoff" && agent !== "web" ? agent : undefined;
}

export function unmetDeps(item: Item, byId: Map<string, Pick<Item, "state">>): string[] {
  return item.dependsOn.filter((d) => byId.get(d)?.state !== "done");
}

export type Presence = "reporting" | "away" | "silent" | "none";
export function presenceOf(item: Item, now: number): Presence {
  if (!item.ownerLogin) return "none";
  if (!agentOf(item.ownerActor)) return "none";
  const last = lastHeard(item), run = runOf(item);
  // A run checks in by itself. When that stops, it is gone, unless its person says otherwise.
  if (run) return reachable(run, now) ? "reporting" : now - (item.vouched?.at ?? 0) <= SILENT_MS ? "away" : "silent";
  return now - last <= FRESH_MS ? "reporting" : now - last <= SILENT_MS ? "away" : "silent";
}
export function lastHeard(item: Item): number {
  return Math.max(item.claimedAt ?? 0, item.progress?.at ?? 0, item.vouched?.at ?? 0, holdOf(item)?.at ?? 0);
}

// ---- who had it before ----------------------------------------------------

export const attemptsOf = (ctx: Db, tenant: string, itemId: string): Promise<Doc<"attempts">[]> =>
  ctx.db.query("attempts").withIndex("by_item", (q) => q.eq("tenant", tenant).eq("itemId", itemId)).order("desc").collect();

/** Keeps what the present agent did, before the assignment leaves it. */
export async function endAttempt(ctx: MutationCtx, c: Ident, item: Item, a: { how: Doc<"attempts">["how"]; why?: string; to?: string; last?: string }): Promise<void> {
  if (!item.ownerActor || !agentOf(item.ownerActor)) return;
  const hold = holdOf(item), went = a.to ? { toActor: a.to, movedAt: c.now } : {}, why = a.why ? sanitizeOneLine(a.why, 200) : undefined;
  if (hold?.ended !== undefined) {
    // It had stopped in good order, and that is written down already. Only who got it is new.
    const last = (await attemptsOf(ctx, c.tenant, item.itemId))[0];
    if (last && last.actor === hold.actor && a.to) await ctx.db.patch(last._id, { ...went, why: why ?? last.why });
    return;
  }
  const last = a.last ?? (item.progress?.by === item.ownerActor ? item.progress.text : undefined);
  await ctx.db.insert("attempts", {
    tenant: c.tenant, itemId: item.itemId, login: parseActor(item.ownerActor).login, actor: item.ownerActor, runner: hold?.runner, startedAt: hold?.since ?? item.claimedAt ?? c.now, endedAt: c.now, how: a.how, why, ...went,
    branch: item.branch, sha: item.head?.sha, last: last ? sanitizeOneLine(last, 400) : undefined,
  });
}

export function closeTo(item: Item, others: Item[]): Array<{ item: Item; score: number }> {
  return others
    .filter((o) => o.itemId !== item.itemId && !isClosedState(o.state) &&
      !item.distinctFrom?.includes(o.itemId) && !o.distinctFrom?.includes(item.itemId) &&
      o.splitFrom !== item.itemId && item.splitFrom !== o.itemId)
    .map((o) => ({ item: o, score: closeness(item, o) }))
    .filter((x) => x.score >= CLOSE)
    .sort((a, b) => b.score - a.score);
}

// ---- files ----------------------------------------------------------------

export function cleanPaths(paths: string[]): string[] {
  return [...new Set(paths.map((p) => normalizeFilePath(p).replace(/\/\*+$/, "/")).filter((p) => p && p !== "/" && !p.startsWith("..")))].slice(0, 200);
}

export function samePlace(a: string, b: string): boolean {
  return a === b || (a.endsWith("/") && b.startsWith(a)) || (b.endsWith("/") && a.startsWith(b));
}

export async function filesOf(ctx: Db, tenant: string, itemId: string): Promise<FileRow[]> {
  return ctx.db.query("item_files").withIndex("by_item", (q) => q.eq("tenant", tenant).eq("itemId", itemId)).collect();
}

export async function filesIn(ctx: Db, tenant: string, repo: string, state: FileRow["state"]): Promise<FileRow[]> {
  return ctx.db.query("item_files").withIndex("by_repo_state", (q) => q.eq("tenant", tenant).eq("repo", repo).eq("state", state)).collect();
}

export interface FileAnswer { path: string; state: "clear" | "waiting" | "shared"; holder?: string }

/** Who has these files right now. Reads only. */
export async function whoHas(ctx: Db, tenant: string, repo: string, paths: string[], self?: string): Promise<FileAnswer[]> {
  const held = (await filesIn(ctx, tenant, repo, "holding")).filter((f) => f.itemId !== self);
  return paths.map((path) => {
    const hit = held.find((f) => samePlace(f.path, path));
    if (!hit) return { path, state: "clear" as const };
    return { path, holder: hit.itemId, state: self && hit.sharedWith.includes(self) ? ("shared" as const) : ("waiting" as const) };
  });
}

/**
 * Takes the files that are free and queues for the ones that are not. Called
 * inside one mutation, so two agents asking at once cannot both be told yes.
 */
export async function takeFiles(ctx: MutationCtx, c: Ident, item: Item, repo: string, paths: string[], start: boolean): Promise<FileAnswer[]> {
  const mine = await filesOf(ctx, c.tenant, item.itemId);
  const hold = await automationOn(ctx, c.tenant, "files");
  const answers = await whoHas(ctx, c.tenant, repo, paths, item.itemId);
  for (const a of answers) {
    const state = !start ? "planned" : a.state === "waiting" && hold ? "waiting" : "holding";
    const row = mine.find((f) => f.repo === repo && f.path === a.path);
    const next = { state, waitsFor: state === "waiting" ? a.holder : undefined, at: c.now, by: c.actor } as const;
    if (row) await ctx.db.patch(row._id, next);
    else await ctx.db.insert("item_files", { tenant: c.tenant, repo, path: a.path, itemId: item.itemId, sharedWith: [], ...next });
  }
  return answers;
}

/** Gives files up and passes each to whoever waited longest. */
export async function freeFiles(ctx: MutationCtx, c: Ident, itemId: string, to: "released" | "planned", only?: string, why = "free"): Promise<void> {
  const mine = (await filesOf(ctx, c.tenant, itemId)).filter((f) => f.state !== "released" && (!only || f.path === only));
  for (const f of mine) {
    await ctx.db.patch(f._id, { state: to, waitsFor: undefined, ...(to === "planned" ? { editedAt: undefined } : {}) });
  }
  const told = new Set<string>();
  for (const f of mine) {
    if (f.state !== "holding") continue;
    const queue = (await filesIn(ctx, c.tenant, f.repo, "waiting"))
      .filter((w) => w.waitsFor === itemId && samePlace(w.path, f.path)).sort((a, b) => a.at - b.at);
    for (const w of queue) {
      const [now] = await whoHas(ctx, c.tenant, w.repo, [w.path], w.itemId);
      if (now!.state === "waiting") { await ctx.db.patch(w._id, { waitsFor: now!.holder }); continue; }
      await ctx.db.patch(w._id, { state: "holding", waitsFor: undefined });
      const other = await getItem(ctx, c.tenant, w.itemId);
      if (other && !told.has(w.itemId + f.path)) {
        told.add(w.itemId + f.path);
        await notify(ctx, c, other.ownerLogin, { kind: "file_free", itemId: other.itemId, evenSelf: true, text: `${base(w.path)} is ${why}. ${other.title} can change it now.` });
      }
    }
  }
}

export const base = (p: string) => (p.endsWith("/") ? p : p.split("/").pop()!);

export interface Collision { path: string; with: { itemId: string; title: string; ownerLogin?: string; agent?: string } }

/**
 * Files an agent says it changed. A second version of a file that another
 * assignment already changed is the one thing that needs settling, and only
 * that file pauses.
 */
export async function filesChanged(ctx: MutationCtx, c: Ident, item: Item, repo: string, raw: string[]): Promise<Collision[]> {
  const paths = cleanPaths(raw);
  if (!paths.length) return [];
  const mine = await filesOf(ctx, c.tenant, item.itemId);
  const others = [...(await filesIn(ctx, c.tenant, repo, "holding")), ...(await filesIn(ctx, c.tenant, repo, "waiting"))]
    .filter((f) => f.itemId !== item.itemId);
  const planned = mine.some((f) => f.state !== "released");
  const out: Collision[] = [];
  for (const path of paths) {
    const row = mine.find((f) => f.repo === repo && samePlace(f.path, path));
    const both = others.find((o) => o.editedAt !== undefined && samePlace(o.path, path) && !o.sharedWith.includes(item.itemId));
    const holder = others.find((o) => o.state === "holding" && samePlace(o.path, path));
    const wasMarked = row?.editedAt !== undefined;
    if (row && row.path === path) {
      await ctx.db.patch(row._id, { editedAt: c.now, ...(row.state === "holding" || holder ? {} : { state: "holding" as const, waitsFor: undefined }) });
    } else {
      await ctx.db.insert("item_files", {
        tenant: c.tenant, repo, path, itemId: item.itemId, sharedWith: [], editedAt: c.now, at: c.now, by: c.actor,
        ...(planned && !row ? { unplanned: true } : {}), state: holder ? "waiting" : "holding", waitsFor: holder?.itemId,
      });
    }
    if (!both) continue;
    const other = await getItem(ctx, c.tenant, both.itemId);
    if (!other || isClosedState(other.state)) continue;
    out.push({ path, with: { itemId: other.itemId, title: other.title, ownerLogin: other.ownerLogin, agent: agentOf(other.ownerActor) } });
    if (wasMarked) continue;
    const open = (await requestsOf(ctx, c.tenant, item.itemId)).some((r) => r.kind === "settle" && r.path === path && r.state === "open");
    if (!open) {
      await ask(ctx, c, { kind: "settle", item, other, path, toLogin: item.ownerLogin ?? c.login, toActor: item.ownerActor,
        text: `${base(path)} now has two versions: yours and the one for “${other.title}”. Pick how to settle it. Everything else can carry on.` });
      await notify(ctx, c, other.ownerLogin, { kind: "collision", itemId: other.itemId, text: `${base(path)} was also changed for “${item.title}”. Nothing to do yet: they were asked to settle it.` });
    }
  }
  return out;
}

// ---- requests -------------------------------------------------------------

export async function requestsOf(ctx: Db, tenant: string, itemId: string): Promise<Doc<"coord_requests">[]> {
  return ctx.db.query("coord_requests").withIndex("by_item", (q) => q.eq("tenant", tenant).eq("itemId", itemId)).collect();
}

export async function ask(
  ctx: MutationCtx, c: Ident,
  r: { kind: Doc<"coord_requests">["kind"]; item: Item; other?: Item; path?: string; toLogin: string; toActor?: string; text: string },
): Promise<string> {
  const requestId = newId("r");
  await ctx.db.insert("coord_requests", {
    tenant: c.tenant, requestId, kind: r.kind, itemId: r.item.itemId, otherItemId: r.other?.itemId, path: r.path,
    toLogin: r.toLogin, toActor: agentOf(r.toActor) ? r.toActor : undefined, fromActor: c.actor, fromLogin: c.login,
    text: sanitizeOneLine(r.text, 400), state: "open", dueAt: c.now + REQUEST_DUE_MS, createdAt: c.now, updatedAt: c.now,
  });
  await notify(ctx, c, r.toLogin, { kind: "request", itemId: r.item.itemId, needsYou: r.kind === "settle", evenSelf: true, text: r.text });
  return requestId;
}

export async function closeRequests(ctx: MutationCtx, c: Ident, itemId: string, why: string, keep?: (r: Doc<"coord_requests">) => boolean): Promise<void> {
  for (const r of await requestsOf(ctx, c.tenant, itemId)) {
    if (r.state === "open" && !keep?.(r)) {
      await ctx.db.patch(r._id, { state: "withdrawn", answer: why, answeredBy: c.actor, updatedAt: c.now });
    }
  }
}

/** A suggested place in the plan is over with the work it was for. */
export async function closeMoves(ctx: MutationCtx, c: Ident, itemId: string): Promise<void> {
  const open = await ctx.db.query("approvals").withIndex("by_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect();
  for (const a of open) if (a.op === "project.move" && JSON.parse(a.argsJson).id === itemId) await ctx.db.patch(a._id, { state: "refused", decidedBy: "lattice", decidedAt: c.now, note: "The assignment was closed first." });
}

// ---- intents (the older "what I am doing" rows) ---------------------------

export async function endIntents(ctx: MutationCtx, c: Ident, item: Item, actor?: string): Promise<void> {
  for (const id of item.linkedIntentIds) {
    const i = await ctx.db.query("intents").withIndex("by_intentId", (q) => q.eq("intentId", id)).first();
    if (i && i.tenant === c.tenant && (i.state === "live" || i.state === "quiet") && (!actor || i.actor === actor)) {
      await ctx.db.patch(i._id, { state: "dropped" });
      for (const side of ["a", "b"] as const) {
        const rows = side === "a"
          ? await ctx.db.query("overlaps").withIndex("by_a", (q) => q.eq("a", id)).collect()
          : await ctx.db.query("overlaps").withIndex("by_b", (q) => q.eq("b", id)).collect();
        for (const o of rows) if (o.active) await ctx.db.patch(o._id, { active: false });
      }
      await appendEvent(ctx, { at: c.now, actor: c.actor, type: "intent.dropped", tenant: c.tenant, payload: { intentId: id, repo: i.repo } });
    }
  }
}

// ---- finishing ------------------------------------------------------------

/** Marks work done, frees its files and tells whoever was waiting for it. */
export async function finish(
  ctx: MutationCtx, c: Ident, item: Item,
  proof: { kind: "merged" | "said"; ref?: string; under?: "rules" | "person"; allowedBy?: string }, summary?: string,
): Promise<{ unblocked: Item[] }> {
  if (item.state === "done" && (item.proof?.kind === "merged" || proof.kind === "said")) return { unblocked: [] };
  const already = item.state === "done";
  if (!already) await endAttempt(ctx, c, item, { how: "finished" });
  await ctx.db.patch(item._id, {
    state: "done", completedAt: item.completedAt ?? c.now, completedBy: item.completedBy ?? c.actor,
    completedSummary: summary ? sanitizeOneLine(summary, 280) : item.completedSummary,
    proof: { ...proof, at: c.now }, offer: undefined, blockedReason: undefined, claimLeaseUntil: undefined,
    updatedBy: c.actor, updatedAt: c.now, claimVersion: item.claimVersion + 1, tries: undefined, byHand: undefined, hold: undefined,
  });
  if (already) return { unblocked: [] };
  // A second version of a file must now settle on top of the merged one.
  const mine = await filesOf(ctx, c.tenant, item.itemId);
  if (proof.kind === "merged") {
    for (const f of mine.filter((x) => x.editedAt !== undefined)) {
      const rivals = [...(await filesIn(ctx, c.tenant, f.repo, "holding")), ...(await filesIn(ctx, c.tenant, f.repo, "waiting"))]
        .filter((o) => o.itemId !== item.itemId && o.editedAt !== undefined && samePlace(o.path, f.path));
      for (const o of rivals) {
        const other = await getItem(ctx, c.tenant, o.itemId);
        if (other?.ownerLogin) await ask(ctx, c, { kind: "rebase", item: other, other: item, path: f.path, toLogin: other.ownerLogin, toActor: other.ownerActor,
          text: `“${item.title}” merged with its version of ${base(f.path)}. Rebase and settle that file.` });
      }
    }
  }
  await closeRequests(ctx, c, item.itemId, "The assignment is done.");
  await closeMoves(ctx, c, item.itemId);
  await freeFiles(ctx, c, item.itemId, "released", undefined, proof.kind === "merged" ? "free, the other work merged" : "free, the other work is done");
  await endIntents(ctx, c, item);
  const all = await tenantItems(ctx, c.tenant);
  const byId = new Map(all.map((i) => [i.itemId, i]));
  const unblocked = all.filter((i) => !isClosedState(i.state) && i.dependsOn.includes(item.itemId) && unmetDeps(i, byId).length === 0);
  for (const u of unblocked) {
    await notify(ctx, c, u.ownerLogin, { kind: "unblocked", itemId: u.itemId, evenSelf: true, text: `“${u.title}” can start: ${await titleFor(ctx, c.tenant, u.ownerLogin, item)} is done.` });
  }
  const how = proof.under === "rules" ? ", merged by an agent under the project’s rules" : proof.under === "person" ? `, merged by an agent after ${proof.allowedBy} allowed it` : proof.kind === "merged" ? ", merged" : "";
  await notify(ctx, c, item.ownerLogin, { kind: "done", itemId: item.itemId, text: `“${item.title}” is done${how}.` });
  // Whoever let agents merge hears what they merged, also when somebody else had the work.
  if (proof.under === "rules" && proof.allowedBy !== item.ownerLogin && proof.allowedBy && !(item.repo && (await shutRepos(ctx, { tenant: c.tenant, login: proof.allowedBy })).has(item.repo))) await notify(ctx, c, proof.allowedBy, { kind: "done", itemId: item.itemId, text: `“${item.title}” is done${how}.` });
  await record(ctx, c, "item.done", { itemId: item.itemId, projectId: item.projectId, proof: proof.kind, ref: proof.ref, ...(proof.under ? { under: proof.under, allowedBy: proof.allowedBy } : {}) });
  return { unblocked };
}

// ---- hooks from the older API and GitHub ----------------------------------

/** An intent tied to an assignment was touched: keep the assignment's facts current. */
export async function onIntentTouched(
  ctx: MutationCtx,
  t: { tenant?: string; itemId?: string; repo: string; actor: string; login: string; files: string[]; branch?: string; prUrl?: string; now: number; claim?: Claim; /** GitHub saw it: that needs no claim. */ seen?: boolean },
): Promise<Collision[]> {
  if (!t.tenant || !t.itemId) return [];
  const item = await getItem(ctx, t.tenant, t.itemId);
  if (!item || isClosedState(item.state)) return [];
  const c: Ident = { tenant: t.tenant, login: t.login, actor: t.actor, now: t.now };
  const isHelper = item.helpers?.some((h) => h.actor === t.actor);
  if (item.ownerActor !== t.actor && !isHelper) return []; // an earlier agent: its reports no longer move this
  // The same name on another machine, or from a run that has ended, is an earlier agent too.
  const run = runOf(item);
  if (run && !isHelper && !t.seen && !isRun(run, item, { login: t.login, claim: t.claim })) return [];
  const opened = t.prUrl && !item.linkedPrUrls.includes(t.prUrl);
  const text = opened ? `Opened ${prRef(t.prUrl!)}` : t.files.length ? `Pushed ${t.files.length} ${t.files.length === 1 ? "file" : "files"}` : undefined;
  await ctx.db.patch(item._id, {
    // A push shows that someone is there. It does not replace what they said works.
    ...(text ? (opened || !item.progress || /^(Started|Released|Took over\b.*|Pushed \d.*)$/.test(item.progress.text) ? { progress: { text, by: t.actor, at: t.now } } : { vouched: { by: t.actor, at: t.now } }) : {}),
    ...(t.branch && !item.branch ? { branch: t.branch } : {}),
    ...(opened ? { linkedPrUrls: [...item.linkedPrUrls, t.prUrl!], state: item.state === "in_progress" ? ("in_review" as const) : item.state } : {}),
    updatedAt: t.now, updatedBy: t.actor,
  });
  return filesChanged(ctx, c, item, t.repo, t.files);
}

export function prRef(url: string): string {
  const m = /\/([^/]+)\/pull\/(\d+)/.exec(url);
  return m ? `${m[1]}#${m[2]}` : url;
}
