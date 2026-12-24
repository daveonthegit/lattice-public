// How one assignment looks, computed once for the list, the open panel, the
// roadmap and the pack an agent reads before it starts.
import type { Doc } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { shutRepos } from "../access";
import {
  activeProjects, agentOf, base, byPlan, byStack, closeTo, lastHeard, openStack, presenceOf, prRef, tenantItems, unmetDeps, type Presence,
} from "../coord";
import { holdOf, reachable, runOf } from "../claims";
import { coverageOf, type PartState } from "../coverage";
import { BUILTINS } from "../guards";
import { isClosedState } from "../projects";
import { parseActor } from "../sanitize";
import type { Caller } from "./types";

type Item = Doc<"work_items">;
export interface Ref { id: string; n: number | null; title: string; owner?: string; agent?: string; dropped?: boolean }
export interface Next { text: string; who?: string; kind: "do" | "wait" | "settle" | "review" | "ask" | "free" | "silent" | "connect" | "done"; /** The next step of the work itself, though no agent is on it yet. */ step?: boolean }
export interface SharedFile { path: string; mine: "holding" | "waiting"; other: Ref; both: boolean; asked?: boolean }

export interface ItemView {
  id: string; n: number | null; /** Its place in the plan of its own project. */ plan: number | null; title: string; brief?: string;
  projectId: string; project: string; milestoneId?: string; repo?: string; areas: string[]; size?: string;
  state: Item["state"]; owner?: string; agent?: string; presence: Presence; heardAt: number | null; nextStep?: string;
  progress?: { text: string; by: string; at: number }; next: Next;
  waitsOn: Ref[]; holdingUp: Ref[]; shared: SharedFile[]; closeTo: Ref[];
  offer?: Item["offer"]; earlier?: Item["earlier"]; helpers: NonNullable<Item["helpers"]>;
  moved?: { by: string; at: number; from: number }; /** Who placed it in the plan of its project last, and what for. */ placed?: { by: string; at: number; why?: string }; prs: Array<{ ref: string; url: string }>;
  branch?: string; /** Where the earlier work is, until the new agent has reported from its own branch. */ startFrom?: string; version: number; blockedReason?: string; note?: { text: string; by: string; at: number };
  /** One for each part that was asked for, in that order: whether evidence shows it. Absent when it was asked for as one thing. */ proofs?: PartState[];
  /** The run that started by itself. `alive`: it checks in. `ended`: it stopped in good order. */ run?: { at: number; until: number; alive: boolean; ended?: number; runner?: string };
  /** A person does it without an agent. */ byHand?: boolean; head?: Item["head"]; tries?: number;
  /** What starts it, when nobody is on it yet (ops/run). */ start?: Start;
  proof?: Item["proof"]; doneAt?: number; summary?: string; createdBy: string; createdAt: number;
}

/** `soon`: an agent that can start it checks in now. `waiting`: the last one that could is away. `nobody`: none ever could. `off`: the team switched it off. */
export interface Start { how: "soon" | "waiting" | "nobody" | "off"; login?: string; agent?: string; at?: number; /** It has other work first. */ busy?: boolean }

export interface World {
  me: string;
  items: Item[]; byId: Map<string, Item>; /** Every assignment's state, also of those the viewer may not see: they still hold others up. */ states: Map<string, Pick<Item, "state">>; stack: Item[]; place: Map<string, number>;
  /** Open work of each project in the project's own order, and each one's place in it. */ plans: Map<string, Item[]>; planPlace: Map<string, number>;
  projects: Map<string, Doc<"projects">>;
  /** Open work that waits for each assignment, in the order of the list. */ waiting: Map<string, Item[]>;
  files: Doc<"item_files">[]; requests: Doc<"coord_requests">[]; asks: Doc<"asks">[]; prs: Map<string, Doc<"pull_requests">>;
}

/** The only kind of link that is ever shown as one. */
export const PR_LINK = /^https:\/\/[a-z0-9.-]+\/[\w.-]+\/[\w.-]+\/pull\/\d+$/i;

/** A branch named at takeover may hold nothing yet: the earlier agent's stays the place to start until an agent reports again. */
export const startFrom = (i: Pick<Item, "branch" | "earlier" | "progress">) =>
  i.earlier?.branch && !(i.progress && i.progress.at > i.earlier.at && agentOf(i.progress.by)) ? i.earlier.from ?? i.earlier.branch : i.branch;

export async function loadWorld(ctx: QueryCtx, c: { tenant: string; login: string; now?: number }): Promise<World> {
  const [all, projects, shut] = await Promise.all([tenantItems(ctx, c.tenant), activeProjects(ctx, c.tenant), shutRepos(ctx, c)]);
  const items = all.filter((i) => !i.repo || !shut.has(i.repo));
  const stack = openStack(items, projects);
  const repos = [...new Set(items.flatMap((i) => (i.repo && !isClosedState(i.state) ? [i.repo] : [])))];
  const files = (await Promise.all(repos.flatMap((repo) => (["holding", "waiting", "planned"] as const).map((state) =>
    ctx.db.query("item_files").withIndex("by_repo_state", (q) => q.eq("tenant", c.tenant).eq("repo", repo).eq("state", state)).collect())))).flat();
  const [asks, prs, requests] = await Promise.all([
    ctx.db.query("asks").withIndex("by_tenant_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect(),
    ctx.db.query("pull_requests").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect(),
    Promise.all(stack.filter((i) => i.ownerLogin || i.earlier).map((i) =>
      ctx.db.query("coord_requests").withIndex("by_item", (q) => q.eq("tenant", c.tenant).eq("itemId", i.itemId)).collect())),
  ]);
  const plans = new Map<string, Item[]>();
  for (const i of stack) { const plan = plans.get(i.projectId); if (plan) plan.push(i); else plans.set(i.projectId, [i]); }
  for (const plan of plans.values()) plan.sort(byPlan);
  const waiting = new Map<string, Item[]>();
  for (const i of items.filter((o) => !isClosedState(o.state)).sort(byStack)) for (const d of new Set(i.dependsOn)) waiting.set(d, [...(waiting.get(d) ?? []), i]);
  return {
    me: c.login, plans, planPlace: new Map([...plans.values()].flatMap((plan) => plan.map((i, n): [string, number] => [i.itemId, n + 1]))),
    waiting, items, byId: new Map(items.map((i) => [i.itemId, i])), states: new Map(all.map((i) => [i.itemId, { state: i.state }])), stack, place: new Map(stack.map((i, n) => [i.itemId, n + 1])),
    projects, files, asks, requests: requests.flat().filter((r) => r.state === "open"), prs: new Map(prs.filter((p) => !shut.has(p.repo)).map((p) => [p.url, p])),
  };
}

export function refTo(w: World, id: string): Ref | null {
  const i = w.byId.get(id);
  return i ? { id, n: w.place.get(id) ?? null, title: i.title, owner: i.ownerLogin, agent: agentOf(i.ownerActor), ...(i.state === "dropped" ? { dropped: true } : {}) } : null;
}
const refs = (w: World, ids: string[]) => ids.flatMap((id) => refTo(w, id) ?? []);

export function toView(w: World, i: Item, now: number): ItemView {
  const asked = coverageOf(i).parts, hold = holdOf(i);
  const presence = presenceOf(i, now);
  const waitsOn = refs(w, unmetDeps(i, w.states));
  const own = w.files.filter((f) => f.itemId === i.itemId);
  const shared: SharedFile[] = own.flatMap((f) => {
    const other = f.state === "waiting"
      ? w.files.find((o) => o.itemId === f.waitsFor && o.repo === f.repo)
      : f.state === "holding" ? w.files.find((o) => o.itemId !== i.itemId && o.state === "waiting" && o.waitsFor === i.itemId && o.path === f.path) : undefined;
    const ref = other && refTo(w, other.itemId);
    if (!ref) return [];
    const theirs = w.files.find((o) => o.itemId === ref.id && o.repo === f.repo && o.path === f.path);
    return [{
      path: f.path, mine: f.state as "holding" | "waiting", other: ref,
      both: f.editedAt !== undefined && theirs?.editedAt !== undefined && !f.sharedWith.includes(ref.id),
      asked: w.requests.some((r) => r.kind === "leave_file" && r.path === f.path && [i.itemId, ref.id].includes(r.itemId)),
    }];
  });
  return {
    id: i.itemId, n: w.place.get(i.itemId) ?? null, plan: w.planPlace.get(i.itemId) ?? null, title: i.title, brief: i.description, projectId: i.projectId,
    project: w.projects.get(i.projectId)?.name ?? i.projectId, milestoneId: i.milestoneId, repo: i.repo, areas: i.labels, size: i.size,
    state: i.state, owner: i.ownerLogin, agent: agentOf(i.ownerActor), presence, heardAt: agentOf(i.ownerActor) ? lastHeard(i) : null,
    nextStep: i.nextStep, progress: i.progress, next: nextOf(w, i, now), waitsOn, shared,
    holdingUp: refs(w, (w.waiting.get(i.itemId) ?? []).map((o) => o.itemId)),
    closeTo: isClosedState(i.state) ? [] : refs(w, closeTo(i, w.stack).map((x) => x.item.itemId)),
    offer: i.offer, earlier: i.earlier && !i.earlier.stopped ? i.earlier : undefined, helpers: i.helpers ?? [],
    moved: i.movedBy && i.movedAt && i.movedFrom ? { by: i.movedBy, at: i.movedAt, from: i.movedFrom } : undefined,
    ...(i.planMove && !i.planMove.undone ? { placed: { by: i.planMove.actor, at: i.planMove.at, ...(i.planMove.why ? { why: i.planMove.why } : {}) } } : {}),
    prs: i.linkedPrUrls.filter((url) => PR_LINK.test(url)).map((url) => ({ ref: prRef(url), url })), branch: i.branch, startFrom: startFrom(i), version: i.claimVersion,
    ...(hold ? { run: { at: hold.at, until: hold.until, alive: reachable(hold, now), ...(hold.ended !== undefined ? { ended: hold.ended } : {}), ...(hold.login === w.me ? { runner: hold.runner } : {}) } } : {}),
    ...(i.byHand ? { byHand: true } : {}), ...(i.head ? { head: i.head } : {}), ...(i.tries ? { tries: i.tries } : {}),
    blockedReason: i.blockedReason, ...(asked.length ? { proofs: asked.map((p) => p.state) } : {}), proof: i.proof, doneAt: i.completedAt, summary: i.completedSummary,
    note: i.handoffNote && i.handoffBy && i.handoffAt ? { text: i.handoffNote, by: i.handoffBy, at: i.handoffAt } : undefined,
    createdBy: i.createdBy, createdAt: i.createdAt,
  };
}

/** The newest commit of its open pull request has a review that asks for something. */
export const changesAsked = (w: Pick<World, "prs">, i: Item) => i.linkedPrUrls.some((u) => { const pr = w.prs.get(u); return pr?.state === "open" && pr.reviews.some((r) => r.sha === pr.headSha && r.by !== pr.author && r.state === "changes_requested"); });

export function nextOf(w: World, i: Item, now: number): Next {
  if (i.state === "done" || i.state === "dropped") return { kind: "done", text: i.state === "done" ? "Done" : "Dropped" };
  const settle = w.requests.find((r) => r.itemId === i.itemId && (r.kind === "settle" || r.kind === "rebase"));
  if (settle) return { kind: "settle", text: `${settle.kind === "settle" ? "Settle" : "Rebase"} ${base(settle.path ?? "the shared file")}`, who: settle.toLogin };
  const unmet = unmetDeps(i, w.states), waits = refs(w, unmet), gone = waits.find((r) => w.byId.get(r.id)?.state === "dropped");
  if (gone) return { kind: "wait", text: `Waits for “${gone.title}”, which was dropped`, who: i.ownerLogin };
  if (waits.length) return { kind: "wait", text: `Waits for ${waits.map((r) => (r.n ? `#${r.n}` : `“${r.title}”`)).join(", ")}` };
  if (unmet.length) return { kind: "wait", text: "Waits for other work" };
  if (i.state === "blocked") return { kind: "wait", text: i.blockedReason ?? "Blocked", who: i.ownerLogin };
  const q = w.asks.find((a) => a.ref === i.itemId);
  if (q) return { kind: "ask", text: q.to === "@all" ? "Waits on anyone’s answer" : "Waits on an answer", who: q.to === "@all" ? undefined : q.to };
  if (!i.ownerLogin) return { kind: "free", text: "Any agent can take it" };
  const pr = i.linkedPrUrls.map((u) => w.prs.get(u)).find((p) => p?.state === "open");
  if (pr) {
    const seen = pr.reviews.filter((r) => r.sha === pr.headSha && r.by !== pr.author);
    if (seen.some((r) => r.state === "changes_requested")) return { kind: "do", text: `Answer the review on ${pr.repo}#${pr.number}`, who: i.ownerLogin };
    if (seen.some((r) => r.state === "approved")) return { kind: "review", text: `Merge ${pr.repo}#${pr.number}`, who: i.ownerLogin };
    return { kind: "review", text: `Review ${pr.repo}#${pr.number}` };
  }
  if (!agentOf(i.ownerActor) && i.byHand) return { kind: "do", text: i.nextStep ?? "Done by hand", who: i.ownerLogin };
  if (!agentOf(i.ownerActor)) return { kind: "connect", text: i.nextStep ?? "No agent has started", ...(i.nextStep ? { step: true } : {}), who: i.ownerLogin };
  if (presenceOf(i, now) === "silent" && runOf(i)) return { kind: "silent", text: "Its agent stopped checking in", who: i.ownerLogin };
  if (presenceOf(i, now) === "silent") return { kind: "silent", text: `No report for ${Math.floor((now - lastHeard(i)) / 3_600_000)}h`, who: i.ownerLogin };
  return { kind: "do", text: i.nextStep ?? (i.state === "in_review" ? "Get it reviewed" : "Keep building"), who: i.ownerLogin };
}

/** Whether a person should look: silent, stuck, in review, offered or without an agent. */
export const needsLook = (w: World, i: Item, now: number) => presenceOf(i, now) === "silent" || ["settle", "ask", "review", "connect"].includes(nextOf(w, i, now).kind) || !!i.offer;

/** The words a search of the list goes through. */
export const wordsIn = (w: World, i: Item): Array<string | undefined> => [i.title, i.itemId, i.repo, w.projects.get(i.projectId)?.name, i.projectId, i.ownerLogin, i.completedBy, ...i.labels, i.branch, i.completedSummary];

export const agentName = (actor: string) => parseActor(actor).agent;

/** What failed on the newest checked revision of an assignment. Whoever continues it has to know. */
export async function problemsOf(ctx: QueryCtx, c: Caller, itemId: string): Promise<{ sha: string; problems: string[] } | undefined> {
  const shut = await shutRepos(ctx, c), all = await ctx.db.query("change_checks").withIndex("by_item", (q) => q.eq("tenant", c.tenant).eq("itemId", itemId)).collect();
  const k = all.filter((x) => !shut.has(x.repo)).sort((x, y) => y.at - x.at)[0];
  if (!k) return undefined;
  const named = (id: string) => BUILTINS.find((b) => b.id === id)?.name ?? id;
  const problems = k.rows.filter((r) => r.state === "failed").map((r) => `${named(r.id)}: ${r.text}`);
  if (k.reviews.at(-1)?.verdict === "changes") problems.push(`Review: ${k.reviews.at(-1)!.note}`);
  return { sha: k.sha, problems };
}
