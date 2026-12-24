// Assignments: one ranked list, taking work, sharing files, handing over.
import { goalNumber } from "../goals";
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { accessOf, atLeast, shutRepos } from "../access";
import { holdOf, isRun, reachable, runOf } from "../claims";
import {
  activeProjects, agentOf, ask, attemptsOf, automationOn, base, cleanPaths, closeMoves, closeRequests, closeTo, endAttempt, endIntents, filesChanged, filesOf, finish,
  followInPlan, freeFiles, getItem, keepPlan, lastHeard, notify, openStack, placeInStack, presenceOf, prRef, record, requestsOf, samePlace, takeFiles, tenantItems, titleFor, unmetDeps, whoHas,
  type Ident,
} from "../coord";
import { DAY_MS, EXPIRE_AFTER_TOUCH_MS, QUIET_AFTER_MS } from "../constants";
import { mergeView } from "../merging";
import { coverageFor, coverageOf, EVIDENCE_ABOUT, leftOpen, requestFor, some, unshown, withEvidence } from "../coverage";
import { allocateIntentId, appendEvent, ensurePersonAndActor, recomputeOverlapsForIntent } from "../dbHelpers";
import { hasDependencyCycle, isClosedState, normalizeDescription, normalizeSlug } from "../projects";
import { normalizeLogin, parseActor, sanitizeOneLine } from "../sanitize";
import { loadTenantMembership } from "../tenantScope";
import { changeItemCore, claimItemCore, createItemCore } from "../../projects";
import { briefFor } from "./context";
import { FOLLOWS, fail, ID, list, num, opt, pick, read, rows, str, write, yes, type Caller, type Failure, type Op, type Outcome } from "./types";
import { closeness, CLOSE, fit } from "../similar";
import { cursorOf, badCursor, factsOf, isFailure, LOOK, matcher, paging, partOf, readCursor, sizeOf, type Order } from "./page";
import { startText, withStart } from "./run";
import { loadWorld, needsLook, toView, wordsIn, type World, problemsOf, refTo, startFrom, changesAsked, nextOf, PR_LINK } from "./views";

type Item = Doc<"work_items">;

/** The order of the list, as something a reader can carry on from. */
export const inStack = (i: Item): Order => (i.stackRank !== undefined ? [0, i.stackRank, i.priority, i.rank, i.createdAt, i.itemId] : [1, i.priority, i.rank, i.createdAt, i.itemId]);
/** The order of one project's plan. */
export const inPlan = (i: Item): Order => (i.planRank !== undefined ? [0, i.planRank, ...inStack(i)] : [1, ...inStack(i)]);
/** Newest first. Work often finishes in the same minute, so the id decides between equals. */
export const byFinish = (i: Item): Order => [-(i.completedAt ?? i.updatedAt), i.itemId];
export const didIt = (i: Item) => (i.completedBy ? i.completedBy.split("/")[0]! : i.ownerLogin);
export const helps = (i: Item, login: string) => i.ownerLogin !== login && !!i.helpers?.some((h) => h.actor.split("/")[0] === login);
/** Finished by this person, or finished while it was theirs. */
export const finishedBy = (i: Item, login: string) => didIt(i) === login || i.ownerLogin === login;

/** The record, newest first, read on until enough of it fits. `next` is there as long as anything older is. */
export async function readLog<T>(ctx: QueryCtx, c: Caller, a: { since?: number; after?: string; limit: number; /** The most entries to read. */ look?: number }, keep: (e: Doc<"events">) => T | null): Promise<{ rows: T[]; next?: string; /** How far back this part looked. */ readTo?: number } | null> {
  const from = a.after ? readCursor(a.after) : undefined;
  if (from === null || (from && (typeof from[0] !== "number" || typeof from[1] !== "number"))) return null;
  const [at, made] = (from ?? []) as number[], rows: T[] = [];
  let last: Doc<"events"> | undefined, looked = 0;
  const some = ctx.db.query("events").withIndex("by_tenant_at", (q) => { const t = q.eq("tenant", c.tenant), lower = t.gt("at", a.since ?? 0); return at === undefined ? lower : lower.lte("at", at); }).order("desc");
  for await (const e of some) {
    if (at !== undefined && e.at === at && e._creationTime >= made!) continue;
    // Something older is left: say where, also when nothing in this stretch fits.
    if (rows.length >= a.limit || looked >= (a.look ?? 4000)) return { rows, next: cursorOf([last!.at, last!._creationTime]), readTo: last!.at };
    looked++; last = e;
    const row = keep(e);
    if (row) rows.push(row);
  }
  return { rows };
}
/** One line of the record. `op` and `state` say what it was, so nobody has to read it out of the words. */
export interface LogRow { id: string; at: number; by: string; op: string; state?: string; text: string; said?: true }
export function logRow(e: Doc<"events">, item?: Pick<Item, "completedAt">): LogRow | null {
  const p = JSON.parse(e.payloadJson) as Record<string, any>;
  // A later edit of finished work says "done" as well. Only the one that finished it carries that very time.
  const finished = e.type === "project.item.updated" && p.state === "done" && item?.completedAt === e.at;
  const text = finished ? "Marked done" : storyOf(e.type, p);
  return text ? { id: e._id, at: e.at, by: e.actor, op: finished ? "item.finished" : p.op ?? e.type, ...(typeof p.state === "string" ? { state: p.state } : {}), text, ...(p.op === "item.report" ? { said: true as const } : {}) } : null;
}
const historyOf = (ctx: QueryCtx, c: Caller, item: Item, a: { after?: string; limit?: number }) =>
  readLog(ctx, c, { after: a.after, limit: sizeOf(a.limit, 40) }, (e) => (e.payloadJson.includes(`"${item.itemId}"`) ? logRow(e, item) : null));

const PATHS = list("Files or folders in the repository, such as src/reader/ReaderScreen.tsx or src/reader/");

export async function findItem(ctx: QueryCtx, c: Caller, id: string, look = false): Promise<Item | Failure> {
  // A place in the list is enough to look at an assignment. To change one it is not: the order may have moved meanwhile.
  const place = /^#?(\d{1,6})$/.exec(id.trim())?.[1];
  const item = place ? (await loadWorld(ctx, c)).stack[Number(place) - 1] ?? null : await getItem(ctx, c.tenant, id.replace(/^#/, ""));
  if (!item || (item.repo && (await shutRepos(ctx, c)).has(item.repo))) return fail(404, "not_found", `There is no assignment ${id}.`);
  if (place && !look) return fail(409, "place_not_id", `#${place} is a place, and places move. It is “${item.title}” now; use its id, ${item.itemId}.`, { id: item.itemId });
  return item;
}
/** Tells which assignments this person may still hear about. */
export async function maySee(ctx: QueryCtx, c: Caller): Promise<(itemId: string) => boolean> {
  const shut = await shutRepos(ctx, c);
  if (!shut.size) return () => true;
  const closed = new Set((await tenantItems(ctx, c.tenant)).filter((i) => i.repo && shut.has(i.repo)).map((i) => i.itemId));
  return (id) => !closed.has(id);
}
export async function openItem(ctx: QueryCtx, c: Caller, id: string): Promise<Item | Failure> {
  const item = await findItem(ctx, c, id);
  if ("ok" in item) return item;
  if (isClosedState(item.state)) return fail(409, "already_closed", `“${item.title}” is already ${item.state === "done" ? "done" : "dropped"}.`, { state: item.state });
  return item;
}
/** Work goes only to someone who can pick it up. */
export async function unknownPerson(ctx: QueryCtx, c: Caller, login: string): Promise<Failure | null> {
  if (login === c.login || (await loadTenantMembership(ctx, c.tenant, { now: c.now })).authorizedLogins.has(login)) return null;
  return fail(404, "unknown_person", `${login} has not used Lattice in this organization. See people.list for who has.`);
}
const bad = (x: object): x is Failure => "ok" in x && (x as Failure).ok === false;
const core = (r: { ok: false; status: number; error: string }, say: string) => fail(r.status, r.error, say);
export const who = (i: Item) => (agentOf(i.ownerActor) ? `${i.ownerLogin}’s ${agentOf(i.ownerActor)}` : i.ownerLogin ?? "nobody");

/** The caller's own claim, a helper's, or the responsible person on the web. Anyone else has an old claim. */
export function mayReport(item: Item, c: Caller): Failure | null {
  const run = runOf(item);
  // A run that started by itself is one session, not everyone who signs in with the same name.
  if (run && item.ownerActor === c.actor && !c.person && !isRun(run, item, c)) return fail(409, "running_elsewhere", `Your ${agentOf(run.actor)} on ${run.runner} has “${item.title}” and works on it by itself. To do it here instead, take it over.`, {
    owner: item.ownerLogin, actor: item.ownerActor, version: item.claimVersion, do: `item.takeover ${item.itemId}`,
  });
  // It may sign its reports with another agent name; the claim says that it is the one.
  if (run && isRun(run, item, c)) return null;
  if (item.ownerActor === c.actor || item.helpers?.some((h) => h.actor === c.actor)) return null;
  if (c.person && item.ownerLogin === c.login) return null;
  if (!item.ownerLogin) return fail(409, "not_claimed", `Nobody has “${item.title}”. Start it first.`, { do: `item.start ${item.itemId}` });
  return fail(409, "moved_on", `${who(item)} has “${item.title}” now. Stop here, push what you have to your own branch, and say so with item.stopped.`, {
    owner: item.ownerLogin, actor: item.ownerActor, version: item.claimVersion, do: `item.stopped ${item.itemId}`,
  });
}

/**
 * An agent that works by itself and can be reached is asked before it loses the work.
 * Its own person's agents need not ask, and a person never does. An answer that
 * does not come in time counts as a yes.
 */
async function askFirst(ctx: QueryCtx, c: Caller, item: Item): Promise<Failure | null> {
  const run = runOf(item);
  if (!run || !reachable(run, c.now) || c.person || c.login === item.ownerLogin) return null;
  const asked = (await requestsOf(ctx, c.tenant, item.itemId)).find((r) => r.kind === "hand_over" && r.state === "open" && r.fromLogin === c.login && r.createdAt >= run.since);
  if (asked && asked.dueAt <= c.now) return null;
  return fail(409, "still_working", `${who(item)} is working on “${item.title}” and checked in ${minutes(c.now - run.at)} ago. ${asked ? "You asked for it already. If no answer comes within 30 minutes, you can take it over." : "Ask for it, or take a part of it."}`, {
    owner: item.ownerLogin, heardAt: run.at, ...(asked ? { request: asked.requestId, due: asked.dueAt } : {}),
    choices: [...(asked ? [] : [`item.request ${item.itemId} "<why>"`]), `item.join ${item.itemId}`, `item.split ${item.itemId} "<title>"`],
  });
}
export const minutes = (ms: number) => { const m = Math.max(1, Math.round(ms / 60_000)); return m < 90 ? `${m} ${m === 1 ? "minute" : "minutes"}` : m < 48 * 60 ? `${Math.round(m / 60)} hours` : `${Math.round(m / 1440)} days`; };

/** Why nobody was asked before an assignment moved on. */
export const goneFor = (i: Item, now: number) => { const run = runOf(i); return run ? `it stopped checking in ${minutes(now - run.at)} ago` : "no report for a day"; };

const badLink = (pr?: string): Failure | null => (pr === undefined || PR_LINK.test(pr) ? null : fail(400, "bad_link", "Give the whole link of the pull request, such as https://github.com/example-org/reader-app/pull/12."));

/** Opens the "what I am doing" row older tools read, linked to the assignment. */
async function openIntent(ctx: MutationCtx, c: Ident, item: Item, repo: string | undefined, branch?: string): Promise<void> {
  if (!repo) return;
  const intentId = await allocateIntentId(ctx);
  const id = await ctx.db.insert("intents", {
    intentId, actor: c.actor, login: c.login, repo, areas: item.labels, what: sanitizeOneLine(item.title, 120), size: item.size ?? "M",
    branch, files: [], task: item.itemId, workItemId: item.itemId, tenant: c.tenant, source: "cli", state: "live",
    createdAt: c.now, touchedAt: c.now, quietAt: c.now + QUIET_AFTER_MS, expiresAt: c.now + EXPIRE_AFTER_TOUCH_MS,
  });
  await appendEvent(ctx, { at: c.now, actor: c.actor, type: "intent.posted", tenant: c.tenant, payload: { intentId, repo, what: item.title, branch, workItemId: item.itemId } });
  await ctx.db.patch(item._id, { linkedIntentIds: [...item.linkedIntentIds, intentId] });
  await recomputeOverlapsForIntent(ctx, (await ctx.db.get(id))!, c.now);
}

/** The row an agent had before it was asked to stop is live again. */
async function resumeIntent(ctx: MutationCtx, c: Caller, item: Item, actor: string): Promise<void> {
  for (const id of [...item.linkedIntentIds].reverse()) {
    const i = await ctx.db.query("intents").withIndex("by_intentId", (q) => q.eq("intentId", id)).first();
    if (!i || i.tenant !== c.tenant || i.actor !== actor) continue;
    await ctx.db.patch(i._id, { state: "live", touchedAt: c.now, quietAt: c.now + QUIET_AFTER_MS, expiresAt: c.now + EXPIRE_AFTER_TOUCH_MS });
    await recomputeOverlapsForIntent(ctx, (await ctx.db.get(i._id))!, c.now);
    return;
  }
}

async function repoFor(ctx: QueryCtx, c: Caller, item: Item, given?: string): Promise<string | undefined> {
  if (given ?? item.repo) return given ?? item.repo;
  const shut = await shutRepos(ctx, c);
  return (await activeProjects(ctx, c.tenant)).get(item.projectId)?.repos.find((r) => !shut.has(r));
}

/** What works does not change with who has it: the last report stays, with its author, until the next one. */
const keepReport = (i: Item) => (i.progress && !/^(Started|Released|Took over\b.*)$/.test(i.progress.text) ? i.progress : undefined);

export async function begin(ctx: MutationCtx, c: Caller, item: Item, a: { branch?: string; repo?: string; paths?: string[] }): Promise<Outcome> {
  if (a.repo && (await shutRepos(ctx, c)).has(a.repo)) return fail(404, "not_found", `There is nothing about ${a.repo} that you can open.`);
  const repo = await repoFor(ctx, c, item, a.repo);
  const planned = (await filesOf(ctx, c.tenant, item.itemId)).filter((f) => f.state === "planned").map((f) => f.path);
  const again = item.ownerActor === c.actor && item.state === "in_progress";
  const own = item.ownerLogin === c.login && item.ownerActor !== c.actor;
  const r = await claimItemCore(ctx, {
    ...c, itemId: item.itemId, repo: a.repo, ...(own ? { force: true, expectedVersion: item.claimVersion } : {}),
  });
  if (!r.ok) {
    if (r.error === "unmet_dependencies") {
      const w = await loadWorld(ctx, c);
      const v = toView(w, item, c.now);
      return fail(409, "waits", `“${item.title}” ${v.next.text.toLowerCase()}.`, { waitsOn: v.waitsOn });
    }
    return core(r, `“${item.title}” could not be started.`);
  }
  await ctx.db.patch(item._id, {
    offer: undefined, byHand: undefined, ...(a.branch ? { branch: a.branch } : {}), ...(repo && !item.repo ? { repo } : {}),
    ...(again ? {} : { progress: keepReport(item) ?? { text: "Started", by: c.actor, at: c.now }, state: item.state === "in_review" ? item.state : ("in_progress" as const) }),
    ...(item.state === "blocked" ? { tries: undefined, blockedReason: undefined } : {}),
  });
  const fresh = (await getItem(ctx, c.tenant, item.itemId))!;
  if (!again) await openIntent(ctx, c, fresh, repo, a.branch);
  const paths = cleanPaths([...planned, ...(a.paths ?? [])]);
  const files = repo && paths.length ? await takeFiles(ctx, c, fresh, repo, paths, true) : [];
  if (item.ownerLogin && item.ownerLogin !== c.login) await notify(ctx, c, item.ownerLogin, { kind: "taken", itemId: item.itemId, text: `${c.login} started “${item.title}”.` });
  await record(ctx, c, "item.start", { itemId: item.itemId, projectId: item.projectId, files });
  return { ok: true, id: item.itemId, version: fresh.claimVersion, files, again, say: again ? `You already have “${item.title}”.` : `Started “${item.title}”.${sayFiles(files)}` };
}

function sayFiles(files: Awaited<ReturnType<typeof takeFiles>>): string {
  const waiting = files.filter((f) => f.state === "waiting");
  if (!waiting.length) return "";
  return ` Leave ${waiting.map((f) => base(f.path)).join(", ")} for now: ${waiting.length === 1 ? "it is" : "they are"} being changed for ${[...new Set(waiting.map((f) => f.holder))].join(", ")}. Do the rest first.`;
}

interface Choice { item: Item; why?: string }
/** The highest assignment this caller can start now, and why each one above it was passed over. One project is read in its own order. */
export async function chooseNext(ctx: QueryCtx, c: Caller, w: World, f: {
  project?: string; repo?: string;
  /** An agent that a watcher started: nobody is there to ask, so it takes only what is plainly meant to be started. */ alone?: { projects: string[]; free: boolean; skip: Set<string> };
}): Promise<{ pick?: Item; resume: boolean; rested?: boolean; passed: Choice[] }> {
  const resume = await automationOn(ctx, c.tenant, "resume"), alone = f.alone;
  const passed: Choice[] = [], can = alone ? await accessOf(ctx, c) : undefined;
  const offered = (i: Item) => !!alone && i.offer?.to === c.login;
  // It stopped in good order, and now there is something to do on it again.
  const rested = (i: Item) => !!alone && i.ownerLogin === c.login && holdOf(i)?.ended !== undefined && (i.state === "in_progress" || (i.state === "in_review" && nextOf(w, i, c.now).kind === "do" && changesAsked(w, i)));
  const order = f.project ? w.plans.get(f.project) ?? [] : alone?.projects.length ? alone.projects.flatMap((p) => w.plans.get(p) ?? []) : w.stack;
  // By itself it first does what its person has already: offered, waiting for it again, or given. Then the order of the plan decides.
  const first = (x: Item) => (offered(x) ? 0 : rested(x) ? 1 : x.ownerLogin === c.login && !agentOf(x.ownerActor) ? 2 : 3);
  for (const i of alone ? [...order].sort((x, y) => first(x) - first(y)) : order) {
    if (alone?.skip.has(i.itemId) || (f.project && i.projectId !== f.project) || (f.repo && i.repo && i.repo !== f.repo)) continue;
    const mineWaiting = i.ownerLogin === c.login && !agentOf(i.ownerActor) && !i.byHand;
    const silent = !!i.ownerLogin && presenceOf(i, c.now) === "silent" && (i.ownerActor !== c.actor || !!runOf(i));
    if (i.ownerLogin && !mineWaiting && !offered(i) && !rested(i) && !(silent && resume && i.state === "in_progress")) continue;
    if (!i.ownerLogin && !offered(i) && alone && !alone.free) continue;
    if (i.state === "blocked") { passed.push({ item: i, why: i.blockedReason ?? "blocked" }); continue; }
    const deps = unmetDeps(i, w.states);
    if (deps.length) { passed.push({ item: i, why: `waits for ${deps.flatMap((d) => (w.byId.has(d) ? `“${w.byId.get(d)!.title}”` : [])).join(", ") || "other work"}` }); continue; }
    if (alone) {
      const why = w.projects.get(i.projectId)?.status === "paused" ? "its project is paused"
        : i.state === "backlog" && !offered(i) ? "nobody has said that it is ready"
        : w.asks.some((q) => q.ref === i.itemId) ? "waits for an answer"
        // GitHub said what this person may do there. Without that the work could not be pushed.
        : i.repo && can!.has(i.repo) && !atLeast(can!.get(i.repo), "write") ? `${c.login} may not change ${i.repo}` : undefined;
      if (why) { passed.push({ item: i, why }); continue; }
    }
    const mine = offered(i) || rested(i);
    const twin = mine ? undefined : closeTo(i, w.stack.filter((o) => agentOf(o.ownerActor)))[0];
    if (twin && !silent) { passed.push({ item: i, why: `looks like “${twin.item.title}”, already under way` }); continue; }
    const files = w.files.filter((x) => x.itemId === i.itemId);
    if (i.repo && files.length) {
      const has = await whoHas(ctx, c.tenant, i.repo, files.map((x) => x.path), i.itemId);
      if (has.every((h) => h.state === "waiting")) { passed.push({ item: i, why: "every file it needs is being changed elsewhere" }); continue; }
    }
    return { pick: i, resume: silent && !mine, rested: rested(i), passed };
  }
  return { resume: false, passed };
}

export async function takeover(ctx: MutationCtx, c: Caller, item: Item, a: { why?: string; branch?: string }): Promise<Outcome> {
  const before = { actor: item.ownerActor, login: item.ownerLogin, agent: agentOf(item.ownerActor) };
  const w = await loadWorld(ctx, c);
  const waits = unmetDeps(item, w.states);
  if (waits.length) return fail(409, "waits", `“${item.title}” still waits for other work.`, { waitsOn: waits.filter((d) => w.byId.has(d)) });
  const oldBranch = item.branch, run = runOf(item), gone = presenceOf(item, c.now) === "silent";
  // An agent that ended by itself pushes nothing more, so its branch can be carried on.
  const over = holdOf(item)?.ended !== undefined;
  // Any other earlier agent may still push: give the new one a branch of its own.
  const branch = a.branch ?? (before.agent && oldBranch && !over ? `${oldBranch}-${agentOf(c.actor) ?? c.login}` : oldBranch);
  await endAttempt(ctx, c, item, { how: gone ? "quiet" : "moved", why: a.why, to: c.actor });
  await endIntents(ctx, c, item, before.actor);
  await closeRequests(ctx, c, item.itemId, "The assignment changed hands.", (r) => r.kind === "settle" || r.kind === "rebase");
  for (const r of await requestsOf(ctx, c.tenant, item.itemId)) {
    if (r.state === "open") await ctx.db.patch(r._id, { toLogin: c.login, toActor: c.actor, updatedAt: c.now });
  }
  await ensurePersonAndActor(ctx, { ...c });
  await ctx.db.patch(item._id, {
    ownerLogin: c.login, ownerActor: c.actor, claimedAt: c.now, claimLeaseUntil: undefined, claimVersion: item.claimVersion + 1, offer: undefined, branch,
    hold: undefined, tries: item.state === "blocked" ? item.tries : undefined, byHand: undefined, vouched: undefined, helpers: item.helpers?.filter((h) => h.actor !== c.actor),
    state: item.state === "backlog" || item.state === "ready" ? "in_progress" : item.state,
    progress: keepReport(item) ?? { text: before.login && before.login !== c.login ? `Took over from ${before.login}` : "Took over", by: c.actor, at: c.now },
    earlier: before.agent ? { actor: before.actor!, branch: oldBranch, ...(startFrom(item) !== oldBranch ? { from: startFrom(item) } : {}), at: c.now, stopped: over, ...(run ? { alone: true } : {}) } : undefined,
    updatedBy: c.actor, updatedAt: c.now,
  });
  const fresh = (await getItem(ctx, c.tenant, item.itemId))!;
  await openIntent(ctx, c, fresh, await repoFor(ctx, c, item), branch);
  if (run) {
    // It checks in, so it stops by itself, now or when it is back. Its person has nothing to do.
    await notify(ctx, c, before.login, { kind: "taken", itemId: item.itemId, text: `${c.login} took over “${item.title}” from your ${before.agent}${a.why ? `: ${a.why}` : ""}. Yours stops when it checks in next. What it pushed is kept${oldBranch ? ` on ${oldBranch}` : ""}.` });
  } else if (before.agent && !over) {
    await ask(ctx, c, { kind: "stop", item: fresh, toLogin: before.login!, toActor: before.actor,
      text: `${c.login} has “${item.title}” now${a.why ? `: ${a.why}` : ""}. Stop, push what you have to ${oldBranch ?? "your branch"}, and say what is left.` });
  } else {
    await notify(ctx, c, before.login, { kind: "taken", itemId: item.itemId, text: `${c.login} took over “${item.title}”${a.why ? `: ${a.why}` : ""}.` });
  }
  await record(ctx, c, "item.takeover", { itemId: item.itemId, projectId: item.projectId, from: before.actor, why: a.why, ...(run && gone ? { gone: true } : {}) });
  return { ok: true, id: item.itemId, version: fresh.claimVersion, branch, resume: await resumePack(ctx, c, fresh),
    say: `“${item.title}” is yours. ${before.agent && over ? `${before.login}’s ${before.agent} has stopped; carry on${branch ? ` on ${branch}` : ""}.` : run ? `${before.login}’s ${before.agent} stops when it checks in next, so work on ${branch ?? "a new branch"}.` : before.agent ? `${before.login}’s ${before.agent} was asked to stop and has not confirmed, so work on ${branch ?? "a new branch"}.` : ""} Check what already exists before repeating anything.`.replace(/\s+/g, " "),
    ...(before.agent && !over && before.login !== c.login ? { undo: { op: "item.return", args: { id: item.itemId } } } : {}) };
}

/** What to check before carrying on, so nothing is done twice. */
export async function resumePack(ctx: QueryCtx, c: Caller, item: Item) {
  const files = (await filesOf(ctx, c.tenant, item.itemId)).filter((f) => f.state !== "released");
  const shut = await shutRepos(ctx, c);
  const prs = await Promise.all(item.linkedPrUrls.map(async (url) => {
    const row = await ctx.db.query("pull_requests").withIndex("by_url", (q) => q.eq("tenant", c.tenant).eq("url", url)).first(), p = row && !shut.has(row.repo) ? row : null;
    return { url, ref: prRef(url), state: p?.state ?? "unknown", headSha: p?.headSha };
  }));
  const changed = files.filter((f) => f.editedAt !== undefined).map((f) => f.path);
  const from = startFrom(item), checked = await problemsOf(ctx, c, item.itemId), head = item.head;
  const attempts = (await attemptsOf(ctx, c.tenant, item.itemId)).slice(0, 8).map(attemptView(c.login));
  // Evidence is about the version it was seen on. Whoever changes more has to look again where it matters.
  const seen = (item.evidence ?? []).filter((e) => e.by !== c.actor || e.sha !== head?.sha);
  return {
    ...(head ? { head } : {}), ...(attempts.length ? { attempts } : {}), lastProgress: item.progress, note: item.handoffNote, branch: item.branch, earlier: item.earlier, changed, prs,
    verify: [
      ...(from ? [`Look at the last commit on ${from} in ${item.repo ?? "the repository"}${head && (head.branch ?? from) === from ? `, at least ${head.sha.slice(0, 7)}` : ""}; start from it, not from main.`] : ["No branch was reported. Look for one before starting again."]),
      ...prs.map((p) => p.state === "merged" ? `${p.ref} already merged. Do not redo it.` : `Check whether ${p.ref} is still open${p.headSha ? ` at ${p.headSha.slice(0, 7)}` : ""}, and use it instead of opening another.`),
      ...(changed.length ? [item.earlier?.alone && !item.earlier.stopped
        ? `Already changed: ${changed.map(base).join(", ")}. Go on from what was pushed. What was not is still on the other machine: say so if something is missing.`
        : item.earlier && !item.earlier.stopped
        ? `Leave ${changed.map(base).join(", ")} alone until ${item.earlier.actor} has stopped, so that no change is lost. The rest can start now. If you know that it stopped: lattice item stopped ${item.itemId}`
        : `Already changed: ${changed.map(base).join(", ")}. Read ${changed.length === 1 ? "it before changing it" : "them before changing them"} again.`] : []),
      ...(seen.length ? [`Evidence so far is for the version it was seen on${head ? ` (now ${head.sha.slice(0, 7)})` : ""}. Check again every part that your changes touch.`] : []),
      ...(checked?.problems.length ? [`At ${checked.sha.slice(0, 7)} this failed: ${checked.problems.join(" ")}`] : []),
      "If a command failed half way, read the assignment again before repeating it.",
    ],
  };
}

/** The name of a machine is its owner's business. */
export const attemptView = (login: string) => (t: Doc<"attempts">) => ({ by: t.actor, ...(t.login === login && t.runner ? { runner: t.runner } : {}), from: t.startedAt, to: t.endedAt, how: t.how, why: t.why, next: t.toActor, movedAt: t.movedAt, branch: t.branch, sha: t.sha, last: t.last });

export const WORK: Op[] = [
  read({
    name: "stack.list", title: "See the team’s list", core: true, typed: ["filter"],
    args: { filter: opt(pick("Which part of the list", ["all", "mine", "person", "free"])), project: opt(str("Only this project")), repo: opt(str("Only this repository")), login: opt(str("Only what this person is responsible for", 80)), helper: opt(str("Only what this person helps with", 80)), q: LOOK, ...paging() },
    run: async (ctx, c, a) => {
      const w = await loadWorld(ctx, c), fits = matcher(a.q), login = a.login && normalizeLogin(a.login);
      const here = (i: Item) => (!a.project || i.projectId === a.project) && (!a.repo || i.repo === a.repo);
      // The counts and the search go through the whole list; only the rows come in parts.
      const all = w.stack.filter((i) => here(i) && (!login || i.ownerLogin === login) && (!a.helper || helps(i, normalizeLogin(a.helper))) && fits(...wordsIn(w, i)));
      const show = { all: () => true, mine: (i: Item) => i.ownerLogin === c.login, person: (i: Item) => needsLook(w, i, c.now), free: (i: Item) => !i.ownerLogin };
      const part = partOf(all.filter(show[(a.filter ?? "all") as "all"]), inStack, a);
      if (isFailure(part)) return part;
      const done = w.items.filter((i) => i.state === "done" && (i.completedAt ?? 0) > c.now - DAY_MS && here(i) && (!login || finishedBy(i, login)) && fits(...wordsIn(w, i))).sort((x, y) => (y.completedAt ?? 0) - (x.completedAt ?? 0) || (x.itemId < y.itemId ? -1 : 1));
      const latest = await ctx.db.query("events").withIndex("by_tenant_at", (q) => q.eq("tenant", c.tenant)).order("desc").first();
      return {
        ok: true, at: c.now, items: await withStart(ctx, c, w, part.rows.map((i) => toView(w, i, c.now))), ...factsOf(part), stack: w.stack.length,
        counts: { all: all.length, mine: all.filter(show.mine).length, person: all.filter(show.person).length, free: all.filter(show.free).length },
        done: done.slice(0, 5).map((i) => toView(w, i, c.now)), doneTotal: done.length, everDone: w.items.filter((i) => i.state === "done").length, lastHeardAt: latest?.at ?? null,
      };
    },
  }),
  read({
    name: "done.list", title: "See finished work", core: true, typed: ["q"],
    args: { q: LOOK, login: opt(str("Only what this person finished", 80)), project: opt(str("Only this project")), repo: opt(str("Only this repository")), days: opt(num("Only the last so many days; all of it if left out")), proof: opt(pick("Only with, or without, a merged pull request", ["merged", "said"])), dropped: opt(yes("What was dropped instead")), ...paging() },
    run: async (ctx, c, a) => {
      const w = await loadWorld(ctx, c), fits = matcher(a.q), login = a.login && normalizeLogin(a.login), since = a.days ? c.now - Math.max(0, a.days) * DAY_MS : 0;
      const part = partOf(w.items.filter((i) => i.state === (a.dropped ? "dropped" : "done") && (i.completedAt ?? i.updatedAt) >= since && (!a.project || i.projectId === a.project) && (!a.repo || i.repo === a.repo) && (!login || finishedBy(i, login)) && (!a.proof || (i.proof?.kind ?? "said") === a.proof) && fits(...wordsIn(w, i), i.proof?.ref)), byFinish, a);
      if (isFailure(part)) return part;
      return { ok: true, at: c.now, items: part.rows.map((i) => ({ id: i.itemId, title: i.title, summary: i.completedSummary, by: didIt(i), byActor: i.completedBy, repo: i.repo, projectId: i.projectId, project: w.projects.get(i.projectId)?.name ?? i.projectId, at: i.completedAt ?? i.updatedAt, proof: i.proof?.kind ?? "said", ref: i.proof?.ref, ...(i.proof?.under ? { under: i.proof.under } : {}), ...(i.state === "done" && leftOpen(coverageOf(i)).length ? { gaps: leftOpen(coverageOf(i)) } : {}) })), ...factsOf(part) };
    },
  }),
  read({
    name: "item.find", title: "Find an assignment by its words", core: true, typed: ["q"],
    args: { q: LOOK, state: opt(pick("Open work if left out", ["open", "closed", "any"])), repo: opt(str("Put this repository first")), project: opt(str("Only from this project", 80)), not: opt(str("Leave this assignment out", 40)), ...paging(20) },
    run: async (ctx, c, a) => {
      const w = await loadWorld(ctx, c), fits = matcher(a.q), want = (a.q ?? "").trim(), state = a.state ?? "open";
      const pool = state === "open" ? w.stack : w.items.filter((i) => state === "any" || isClosedState(i.state));
      // The closest names first, then the order of the list, then what finished last. A slip of one letter still finds it.
      const near = new Map(pool.map((i) => [i.itemId, !want || i.itemId === want.toLowerCase() || `#${w.place.get(i.itemId)}` === want ? 0 : Math.min(fit(i.title, want), fits(...wordsIn(w, i)) ? 8 : 9)]));
      const part = partOf(pool.filter((i) => i.itemId !== a.not && (!a.project || i.projectId === a.project) && near.get(i.itemId)! < 9), (i) => [a.repo && i.repo !== a.repo ? 1 : 0, near.get(i.itemId)!, ...(w.place.has(i.itemId) ? [0, ...inStack(i)] : [1, ...byFinish(i)])], a, 20);
      if (isFailure(part)) return part;
      return { ok: true, items: part.rows.map((i) => ({ ...refTo(w, i.itemId)!, state: i.state, repo: i.repo, projectId: i.projectId, near: near.get(i.itemId)! })), ...factsOf(part) };
    },
  }),
  read({
    name: "item.like", title: "See whether this work is already on the list", typed: ["title"], args: { title: str("What the new assignment would be called", 160), repo: opt(str("Its repository")) },
    run: async (ctx, c, a) => {
      const w = await loadWorld(ctx, c), mine = { title: a.title, repo: a.repo || undefined, labels: [] };
      const near = w.stack.map((i) => ({ i, score: closeness(mine, i) })).filter((x) => x.score > 0).sort((x, y) => y.score - x.score).slice(0, 2);
      return { ok: true, compared: w.stack.length, near: near.map(({ i, score }) => ({ ...toView(w, i, c.now), same: score >= CLOSE })) };
    },
  }),
  read({
    name: "item.history", title: "Read what happened to an assignment", typed: ["id"], args: { id: ID, ...paging(40) },
    run: async (ctx, c, a) => {
      const item = await findItem(ctx, c, a.id, true);
      if (bad(item)) return item;
      const log = await historyOf(ctx, c, item, a);
      return log ? { ok: true, at: c.now, history: log.rows, ...(log.next ? { next: log.next } : {}) } : badCursor();
    },
  }),
  read({
    name: "item.show", title: "Open an assignment", core: true, typed: ["id"], args: { id: ID },
    run: async (ctx, c, a) => {
      const item = await findItem(ctx, c, a.id, true);
      if (bad(item)) return item;
      const w = await loadWorld(ctx, c);
      const [files, requests, log] = await Promise.all([
        filesOf(ctx, c.tenant, item.itemId), requestsOf(ctx, c.tenant, item.itemId), historyOf(ctx, c, item, {}),
      ]);
      const prs = [...w.prs.values()].filter((p) => p.itemId === item.itemId || item.linkedPrUrls.includes(p.url));
      return {
        ok: true, at: c.now, item: (await withStart(ctx, c, w, [toView(w, item, c.now)]))[0]!, history: log?.rows ?? [], ...(log?.next ? { historyNext: log.next } : {}), listed: w.stack.length,
        files: files.filter((f) => f.state !== "released").map((f) => ({ path: f.path, state: f.state, waitsFor: f.waitsFor, editedAt: f.editedAt, unplanned: f.unplanned ?? false })),
        requests: requests.sort((x, y) => y.createdAt - x.createdAt).map((r) => ({ ...reqView(r), mine: r.toLogin === c.login })),
        prs: prs.map((p) => ({ ref: `${p.repo}#${p.number}`, url: p.url, state: p.state, headSha: p.headSha, reviews: p.reviews, checks: p.checks.filter((k) => k.sha === p.headSha) })),
        checked: await problemsOf(ctx, c, item.itemId), merge: await mergeView(ctx, c, item), attempts: (await attemptsOf(ctx, c.tenant, item.itemId)).map(attemptView(c.login)),
        ...(await requestFor(ctx, item, c.login)), ...(await briefFor(ctx, c, item)),
      };
    },
  }),
  read({
    name: "item.context", title: "Get everything an agent needs to start", core: true, typed: ["id"], args: { id: ID },
    run: async (ctx, c, a) => {
      const item = await findItem(ctx, c, a.id);
      if (bad(item)) return item;
      return { ok: true, ...(await packFor(ctx, c, item)) };
    },
  }),
  read({
    name: "item.check", title: "Check who is changing some files", core: true, typed: ["repo"], args: { repo: str("Repository name"), paths: PATHS, id: opt(ID) },
    run: async (ctx, c, a) => {
      if ((await shutRepos(ctx, c)).has(a.repo)) return fail(404, "not_found", `There is nothing about ${a.repo} that you can open.`);
      const files = await whoHas(ctx, c.tenant, a.repo, cleanPaths(a.paths), a.id);
      const w = await loadWorld(ctx, c);
      return { ok: true, files: files.map((f) => ({ ...f, by: f.holder ? w.byId.get(f.holder)?.title : undefined })), say: files.every((f) => f.state === "clear") ? "Nobody is changing these." : sayFiles(files).trim() };
    },
  }),
  write({
    name: "item.next", title: "Take the next assignment (to only look: lattice stack list)", core: true,
    args: { project: opt(str("Only from this project")), repo: opt(str("Only in this repository")), branch: opt(str("Branch you will work on")) },
    run: async (ctx, c, a) => {
      if (!(await automationOn(ctx, c.tenant, "next"))) return fail(409, "automation_off", "Taking work automatically is turned off for this team. Wait to be given an assignment, or start one by its id.");
      if (a.project) {
        const id = normalizeSlug(a.project) ?? a.project;
        if (!(await activeProjects(ctx, c.tenant)).has(id)) return fail(404, "not_found", `There is no open project ${a.project}. Look for it with project.find.`);
        a = { ...a, project: id };
      }
      const w = await loadWorld(ctx, c);
      // An agent that already has work goes back to it instead of collecting more.
      const mine = w.stack.find((i) => i.ownerActor === c.actor && !mayReport(i, c) && i.state === "in_progress" && (!a.repo || i.repo === a.repo) && (!a.project || i.projectId === a.project) && !unmetDeps(i, w.states).length);
      if (mine) return { ok: true, id: mine.itemId, again: true, say: `You are still on “${mine.title}”. Finish or release it first.`, ...(await packFor(ctx, c, mine)) };
      const { pick: next, resume, passed } = await chooseNext(ctx, c, w, a);
      const over = passed.slice(0, 10).map((p) => ({ id: p.item.itemId, title: p.item.title, why: p.why })), more = passed.length > over.length ? { passedTotal: passed.length } : {};
      if (!next) return { ok: true, id: null, passed: over, ...more, say: over.length ? "Nothing can start right now. What is left is waiting for something." : "There is nothing left to take." };
      const got = resume ? await takeover(ctx, c, next, { why: goneFor(next, c.now), branch: a.branch }) : await begin(ctx, c, next, { branch: a.branch });
      if (!got.ok) return got;
      // Someone else's work is never taken without saying whose it was.
      const was = resume ? `${next.ownerLogin} had this, ${runOf(next) ? goneFor(next, c.now) : `with no report for ${Math.round((c.now - lastHeard(next)) / 3_600_000)} hours`}. ` : "";
      return { ...got, ...(was ? { say: was + got.say } : {}), passed: over, ...more, ...(await packFor(ctx, c, (await getItem(ctx, c.tenant, next.itemId))!)) };
    },
  }),
  write({
    name: "item.add", title: "Add an assignment", core: true, typed: ["project", "title"],
    args: {
      project: str("Project id"), title: str("What should exist when it is done", 160), brief: opt(str("What done looks like", 4000)),
      repo: opt(str("Repository name")), areas: opt(list("Short area names, such as reader", 40)), paths: opt(PATHS), after: opt(list("Assignments that must be done first", 40)),
      milestone: opt(str("Milestone id")), at: opt(num("Place in the list; 1 is the top")), next: opt(str("First step", 160)), owner: opt(str("Who is responsible")),
      size: opt(pick("S hours, M a day or two, L longer", ["S", "M", "L"])), fresh: opt(yes("Say it is different from similar work")), follows: FOLLOWS,
    },
    run: async (ctx, c, a) => {
      const nobody = a.owner ? await unknownPerson(ctx, c, normalizeLogin(a.owner)) : null;
      if (nobody) return nobody;
      const stack = openStack(await tenantItems(ctx, c.tenant), await activeProjects(ctx, c.tenant));
      const r = await createItemCore(ctx, { ...c, projectId: a.project, title: a.title, description: a.brief, repo: a.repo, labels: a.areas, dependsOn: a.after, milestoneId: a.milestone, state: "ready", size: a.size });
      if (!r.ok) return core(r, r.error === "project_not_found" ? `There is no project ${a.project}.` : r.error === "dependency_not_found" ? "One of the assignments it should wait for does not exist." : `It could not be added (${r.error.replace(/_/g, " ")}).`);
      const item = (await getItem(ctx, c.tenant, r.item.itemId))!;
      const shut = await shutRepos(ctx, c), close = closeTo(item, stack.filter((i) => !i.repo || !shut.has(i.repo)));
      await ctx.db.patch(item._id, {
        ...(a.next ? { nextStep: sanitizeOneLine(a.next, 160) } : {}),
        ...(a.owner ? { ownerLogin: normalizeLogin(a.owner) } : {}),
        ...(a.fresh ? { distinctFrom: close.map((x) => x.item.itemId) } : {}),
      });
      if (a.owner) await notify(ctx, c, normalizeLogin(a.owner), { kind: "given", itemId: item.itemId, text: `${c.login} gave you “${item.title}”. Your agent picks it up when it next asks for work.` });
      if (a.repo && a.paths?.length) await takeFiles(ctx, c, item, a.repo, cleanPaths(a.paths), false);
      // A place in the list of the team is not a place in the project: new work joins the end of the plan.
      if (a.at !== undefined && !c.person) await keepPlan(ctx, c.tenant, item.projectId);
      const { to } = await placeInStack(ctx, c, item.itemId, a.at ?? stack.length + 1);
      const similar = a.fresh ? [] : close.map((x) => ({ id: x.item.itemId, title: x.item.title, owner: x.item.ownerLogin, state: x.item.state }));
      return { ok: true, id: item.itemId, n: to, similar, undo: { op: "item.drop", args: { id: item.itemId, why: "Added by mistake" } }, say: `Added “${item.title}” at #${to}.${similar.length ? ` It looks like “${similar[0]!.title}”. Join that, or say it is different.` : ""}` };
    },
  }),
  write({
    name: "item.edit", title: "Change an assignment", typed: ["id"],
    args: { id: ID, title: opt(str("Title", 160)), brief: opt(str("What done looks like", 4000)), next: opt(str("Next step", 160)), repo: opt(str("Repository name")), areas: opt(list("Areas", 40)), milestone: opt(str("Milestone id, or none")), size: opt(pick("Size", ["S", "M", "L"])), follows: FOLLOWS },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const r = await changeItemCore(ctx, { ...c, itemId: item.itemId, title: a.title, description: a.brief, repo: a.repo, labels: a.areas, milestoneId: a.milestone === "none" ? null : a.milestone, size: a.size });
      if (!r.ok) return core(r, `It could not be changed (${r.error.replace(/_/g, " ")}).`);
      if (a.next !== undefined) await ctx.db.patch(item._id, { nextStep: sanitizeOneLine(a.next, 160) || undefined });
      return { ok: true, id: item.itemId, say: `Changed “${a.title ?? item.title}”.` };
    },
  }),
  write({
    name: "item.move", title: "Change the order", core: true, typed: ["id", "to"], args: { id: ID, to: num("New place; 1 is the top"), why: opt(str("Reason", 200)) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      // The plan of a project changes with project.move, where an agent weighs it against the goal. The list of the team is not a way around that.
      if (!c.person) await keepPlan(ctx, c.tenant, item.projectId);
      const { from, to } = await placeInStack(ctx, c, item.itemId, a.to);
      if (from === to) return { ok: true, id: item.itemId, from, to, say: `“${item.title}” is already #${to}.` };
      // Putting something back where it just was shows what the list said before; the history keeps both.
      const before = item.movedBefore, last = item.movedBy && item.movedAt && item.movedFrom ? { by: item.movedBy, at: item.movedAt, from: item.movedFrom } : undefined;
      const back = item.movedBy === c.actor && item.movedFrom === to && c.now - (item.movedAt ?? 0) < 10 * 60_000;
      await ctx.db.patch(item._id, back ? { movedBy: before?.by, movedAt: before?.at, movedFrom: before?.from, movedBefore: undefined } : { movedBy: c.actor, movedAt: c.now, movedFrom: from, movedBefore: last });
      await notify(ctx, c, item.ownerLogin, { kind: "moved", itemId: item.itemId, text: `${c.login} moved “${item.title}” from #${from} to #${to}${a.why ? `: ${a.why}` : ""}.` });
      await record(ctx, c, "item.move", { itemId: item.itemId, from, to, why: a.why });
      const w = await loadWorld(ctx, c), later = toView(w, w.items.find((i) => i.itemId === item.itemId)!, c.now).waitsOn.filter((r) => r.n && r.n > to);
      return { ok: true, id: item.itemId, from, to, say: `Moved from #${from} to #${to}: “${item.title}”.${later.length ? ` It still waits for ${later.map((r) => `#${r.n}`).join(", ")}, further down.` : ""}`, ...(later.length ? { waitsOn: later } : {}) };
    },
  }),
  write({
    name: "item.wait", title: "Make it wait for another", typed: ["id", "on"], args: { id: ID, on: str("The assignment to wait for", 40), follows: FOLLOWS },
    run: async (ctx, c, a) => {
      const [item, other] = [await openItem(ctx, c, a.id), await findItem(ctx, c, a.on)];
      if (bad(item)) return item;
      if (bad(other)) return other;
      const graph = new Map((await tenantItems(ctx, c.tenant)).map((i) => [i.itemId, i.dependsOn]));
      if (hasDependencyCycle(item.itemId, [...item.dependsOn, other.itemId], graph)) return fail(409, "would_loop", `“${other.title}” already waits for this one.`);
      await ctx.db.patch(item._id, { dependsOn: [...new Set([...item.dependsOn, other.itemId])], updatedAt: c.now, updatedBy: c.actor });
      await notify(ctx, c, item.ownerLogin, { kind: "waits", itemId: item.itemId, text: `“${item.title}” now waits for ${await titleFor(ctx, c.tenant, item.ownerLogin, other)}.` });
      await record(ctx, c, "item.wait", { itemId: item.itemId, on: other.itemId });
      return { ok: true, id: item.itemId, say: `“${item.title}” waits for “${other.title}”.` };
    },
  }),
  write({
    name: "item.unwait", title: "Let it start", typed: ["id", "on"], args: { id: ID, on: opt(str("Stop waiting for this one; all of them if left out", 40)), follows: FOLLOWS },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      await ctx.db.patch(item._id, { dependsOn: a.on ? item.dependsOn.filter((d) => d !== a.on) : [], ...(item.state === "blocked" ? { state: item.ownerLogin ? ("in_progress" as const) : ("ready" as const), blockedReason: undefined, tries: undefined } : {}), updatedAt: c.now, updatedBy: c.actor });
      await record(ctx, c, "item.unwait", { itemId: item.itemId, on: a.on });
      return { ok: true, id: item.itemId, say: `“${item.title}” can start.` };
    },
  }),
  write({
    name: "item.start", title: "Start an assignment", core: true, typed: ["id"], args: { id: ID, branch: opt(str("Branch you will work on")), paths: opt(PATHS), repo: opt(str("Repository name")) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const run = runOf(item), other = item.ownerLogin && (item.ownerLogin !== c.login || (agentOf(item.ownerActor) && item.ownerActor !== c.actor) || (run && !isRun(run, item, c)));
      const offered = item.offer?.to === c.login;
      if (other && !offered) {
        const w = await loadWorld(ctx, c);
        return fail(409, "already_claimed", `${who(item)} has “${item.title}”. Join, split off a part, or take it over.`, {
          item: toView(w, item, c.now), choices: [`item.join ${item.itemId}`, `item.split ${item.itemId} "<title>"`, `item.takeover ${item.itemId}`],
        });
      }
      if (offered) return accept(ctx, c, item, a.branch);
      const started = await begin(ctx, c, item, a);
      if (!started.ok) return started;
      const shut = await shutRepos(ctx, c), twins = closeTo(item, (await tenantItems(ctx, c.tenant)).filter((o) => agentOf(o.ownerActor) && (!o.repo || !shut.has(o.repo))));
      return { ...started, similar: twins.map((t) => ({ id: t.item.itemId, title: t.item.title, owner: t.item.ownerLogin })), ...(await packFor(ctx, c, (await getItem(ctx, c.tenant, item.itemId))!)) };
    },
  }),
  write({
    name: "item.give", title: "Make someone responsible", typed: ["id", "to"], args: { id: ID, to: str("Login of the person, or me") },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const to = a.to === "me" ? c.login : normalizeLogin(a.to), nobody = await unknownPerson(ctx, c, to);
      if (nobody) return nobody;
      if (item.ownerLogin && item.ownerLogin !== to) return fail(409, "already_claimed", `${who(item)} has it. Offer it to them, or take it over.`, { choices: [`item.offer ${item.itemId} ${to}`, `item.takeover ${item.itemId}`] });
      if (item.ownerLogin === to) return { ok: true, id: item.itemId, say: `${to} already has “${item.title}”.` };
      const still = item.state === "blocked" ? `It stands still: ${item.blockedReason ?? "blocked"}.` : "";
      await ctx.db.patch(item._id, { ownerLogin: to, ownerActor: undefined, claimVersion: item.claimVersion + 1, claimedAt: c.now, hold: undefined, /* Another owner alone decides nothing about work that is stuck. */ tries: item.state === "blocked" ? item.tries : undefined, byHand: undefined, updatedAt: c.now, updatedBy: c.actor });
      await notify(ctx, c, to, { kind: "given", itemId: item.itemId, text: `${c.login} gave you “${item.title}”. ${still || "Your agent picks it up when it next asks for work."}` });
      await record(ctx, c, "item.give", { itemId: item.itemId, to });
      // Told is not started: say what will happen now, and what it waits for.
      const w = await loadWorld(ctx, c), start = (await withStart(ctx, c, w, [toView(w, w.byId.get(item.itemId)!, c.now)]))[0]!.start, then = startText(start, c);
      return { ok: true, id: item.itemId, ...(start ? { start } : {}), say: to === c.login ? `“${item.title}” is yours. ${then || still || "Your agent starts it when it next asks for work."}` : `Gave “${item.title}” to ${to}.${then || still ? ` ${then || still}` : ""}` };
    },
  }),
  write({
    name: "item.plan", title: "Say which files it will change", core: true, typed: ["id"], args: { id: ID, paths: PATHS },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      if (item.ownerLogin) { const no = mayReport(item, c); if (no) return no; }
      const repo = await repoFor(ctx, c, item);
      if (!repo) return fail(409, "no_repo", "This assignment has no repository yet. Set one first.");
      const paths = cleanPaths(a.paths);
      for (const f of await filesOf(ctx, c.tenant, item.itemId)) {
        if (f.state !== "released" && f.editedAt === undefined && !paths.includes(f.path)) await freeFiles(ctx, c, item.itemId, "released", f.path);
      }
      const files = await takeFiles(ctx, c, item, repo, paths, !!agentOf(item.ownerActor));
      await record(ctx, c, "item.plan", { itemId: item.itemId, files });
      return { ok: true, id: item.itemId, files, say: `Planned ${files.length} ${files.length === 1 ? "file" : "files"}.${sayFiles(files)}` };
    },
  }),
  write({
    name: "item.report", title: "Report progress", core: true, typed: ["id", "text"],
    args: { id: ID, text: str("What now works or changed", 160), next: opt(str("Next step", 160)), files: opt(PATHS), branch: opt(str("Branch")), commit: opt(str("The last commit you pushed", 40)), pr: opt(str("Pull request link", 240)), state: opt(pick("Stage", ["in_progress", "in_review", "blocked"])), blocked: opt(str("What it is waiting for", 240)), evidence: opt(rows(EVIDENCE_ABOUT)) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const no = mayReport(item, c) ?? badLink(a.pr);
      if (no) return no;
      if (a.commit && !/^[0-9a-f]{7,40}$/i.test(a.commit)) return fail(400, "bad_commit", "Give the commit as git shows it, 7 to 40 characters.");
      const sha = a.commit?.toLowerCase() as string | undefined;
      const given = withEvidence(item, a.evidence, c.actor, c.now, sha ?? item.head?.sha);
      if ("wrong" in given) return fail(400, "bad_evidence", given.wrong);
      const covered = coverageOf({ ...item, evidence: given.evidence });
      const helper = item.ownerActor !== c.actor && !c.person;
      const state = a.blocked ? "blocked" : a.state ?? (a.pr ? "in_review" : item.state === "blocked" || item.state === "ready" || item.state === "backlog" ? "in_progress" : item.state);
      await ctx.db.patch(item._id, {
        progress: { text: sanitizeOneLine(a.text, 160), by: c.actor, at: c.now }, ...(a.evidence ? { evidence: given.evidence } : {}),
        ...(helper ? {} : { state, blockedReason: a.blocked ? sanitizeOneLine(a.blocked, 240) : undefined, ...(item.state === "blocked" && state !== "blocked" && !runOf(item) ? { tries: undefined } : {}) }),
        ...(a.next !== undefined ? { nextStep: sanitizeOneLine(a.next, 160) || undefined } : {}), ...(a.branch ? { branch: a.branch } : {}),
        ...(sha ? { head: { sha, branch: a.branch ?? item.branch, by: c.actor, at: c.now } } : {}),
        ...(a.pr ? { linkedPrUrls: [...new Set([...item.linkedPrUrls, a.pr as string])] } : {}), updatedAt: c.now, updatedBy: c.actor,
      });
      for (const id of item.linkedIntentIds) {
        const i = await ctx.db.query("intents").withIndex("by_intentId", (q) => q.eq("intentId", id)).first();
        if (i && i.actor === c.actor && i.tenant === c.tenant && (i.state === "live" || i.state === "quiet")) {
          await ctx.db.patch(i._id, { state: "live", touchedAt: c.now, quietAt: c.now + QUIET_AFTER_MS, expiresAt: c.now + EXPIRE_AFTER_TOUCH_MS, files: [...new Set([...i.files, ...cleanPaths(a.files ?? [])])], ...(a.pr ? { prUrl: a.pr } : {}), ...(a.branch && !i.branch ? { branch: a.branch } : {}) });
          await recomputeOverlapsForIntent(ctx, (await ctx.db.get(i._id))!, c.now);
        }
      }
      const repo = await repoFor(ctx, c, item);
      const collisions = a.files?.length && repo ? await filesChanged(ctx, c, item, repo, a.files) : [];
      await record(ctx, c, "item.report", { itemId: item.itemId, text: a.text, files: a.files, pr: a.pr });
      const waiting = (await filesOf(ctx, c.tenant, item.itemId)).filter((f) => f.state === "waiting").map((f) => f.path);
      // Someone who would like to have it cannot reach a running agent in any other way.
      const wanted = (await requestsOf(ctx, c.tenant, item.itemId)).filter((q) => q.kind === "hand_over" && q.state === "open");
      const asks = wanted.length ? ` ${wanted.map((q) => `${q.fromLogin} asks for this work (request ${q.requestId}): ${q.text}`).join(" ")} Push, then answer with request.answer: done to hand it over, cannot with the reason to keep it.` : "";
      return { ok: true, id: item.itemId, version: item.claimVersion, collisions, waiting, ...(wanted.length ? { wanted: wanted.map(reqView) } : {}), ...(covered.unresolved.length ? { unresolved: covered.unresolved } : {}),
        say: collisions.length ? `Reported. ${collisions.map((x) => `${base(x.path)} was also changed for “${x.with.title}”`).join("; ")}. Leave that file until it is settled and carry on with the rest.` : `Reported.${unshown(covered) ? ` ${some(unshown(covered), covered.parts.length)} still ${unshown(covered) === 1 ? "needs" : "need"} evidence.` : ""}${asks}`,
        ...(collisions.length ? { choices: collisions.map((x) => `file.settle ${item.itemId} ${x.path} wait|first|split|join|both`) } : {}) };
    },
  }),
  write({
    name: "item.done", title: "Mark it done", core: true, typed: ["id", "summary"], args: { id: ID, summary: str("What now exists", 280), pr: opt(str("Pull request link", 240)), evidence: opt(rows(EVIDENCE_ABOUT)) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const no = (item.ownerLogin ? mayReport(item, c) : null) ?? badLink(a.pr);
      if (no) return no;
      const urls = [...new Set([...item.linkedPrUrls, ...(a.pr ? [a.pr as string] : [])])];
      // A pull request the caller may not open is treated like one Lattice never heard of: a link can be guessed.
      const shut = await shutRepos(ctx, c);
      const prs = (await Promise.all(urls.map((url) => ctx.db.query("pull_requests").withIndex("by_url", (q) => q.eq("tenant", c.tenant).eq("url", url)).first()))).flatMap((p) => (p && !shut.has(p.repo) ? [p] : []));
      const open = prs.find((p) => p.state === "open");
      const given = withEvidence(item, a.evidence, c.actor, c.now, item.head?.sha);
      if ("wrong" in given) return fail(400, "bad_evidence", given.wrong);
      const covered = await coverageFor(ctx, { ...item, evidence: given.evidence });
      const example = `item.report ${item.itemId} "<what works now>" --evidence '[{"part":${covered.parts.find((p) => p.state !== "shown")?.n ?? 1},"where":"<the place it names>","shows":"<what it does there>"}]'`;
      if (open) return fail(409, "not_merged", `${open.repo}#${open.number} is still open on GitHub. This is done when it merges; Lattice marks it by itself${covered.unresolved.length ? `, once every part has evidence. ${covered.unresolved.join(" ")}` : "."}`, { url: open.url, ...(covered.unresolved.length ? { unresolved: covered.unresolved, choices: [example] } : {}) });
      // A person may judge the whole for themselves. An agent has to show it.
      if (covered.unresolved.length && !c.person) return fail(409, "parts_unresolved", `“${item.title}” is not done yet. ${covered.unresolved.join(" ")}`, { unresolved: covered.unresolved, parts: covered.parts, choices: [...(unshown(covered) ? [example] : []), `item.show ${item.itemId}`] });
      const merged = prs.find((p) => p.state === "merged");
      await ctx.db.patch(item._id, { ...(a.pr ? { linkedPrUrls: urls } : {}), ...(a.evidence ? { evidence: given.evidence } : {}) });
      const loose = covered.unresolved.length ? ` You closed it with ${covered.unresolved.length} ${covered.unresolved.length === 1 ? "point" : "points"} unresolved.` : [
        covered.openQuestions.length && !covered.parts.length ? ` Still open about it: ${covered.openQuestions.join(", ")}.` : "",
        item.description && !covered.parts.length ? " Its brief has no list of parts, so nothing was checked one by one: compare your work with the whole text." : "",
      ].join("");
      const can = await maySee(ctx, c), { unblocked: all } = await finish(ctx, c, item, merged ? { kind: "merged", ref: merged.url } : { kind: "said", ref: urls[0] }, a.summary);
      const unblocked = all.filter((u) => can(u.itemId));
      return { ok: true, id: item.itemId, proof: merged ? "merged" : "said", ...(covered.unresolved.length ? { unresolved: covered.unresolved } : {}), unblocked: unblocked.map((u) => u.itemId), say: `“${item.title}” is done.${merged ? "" : " Nothing merged was found, so it shows as reported, not proved."}${loose}${unblocked.length ? ` ${unblocked.length} can start now.` : ""}` };
    },
  }),
  write({
    name: "item.reopen", title: "Open it again", typed: ["id", "why"], args: { id: ID, why: str("Reason", 200) },
    run: async (ctx, c, a) => {
      const item = await findItem(ctx, c, a.id);
      if (bad(item)) return item;
      if (!isClosedState(item.state)) return fail(409, "not_closed", `“${item.title}” is still open.`);
      await openAgain(ctx, c, item, a.why);
      return { ok: true, id: item.itemId, say: `“${item.title}” is open again.` };
    },
  }),
  write({
    name: "item.drop", title: "Drop it", typed: ["id", "why"], args: { id: ID, why: str("Reason", 200), follows: FOLLOWS },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const no = await askFirst(ctx, c, item);
      if (no) return no;
      await dropItem(ctx, c, item, a.why);
      return { ok: true, id: item.itemId, say: `Dropped “${item.title}”. It can be opened again.` };
    },
  }),
  write({
    name: "item.release", title: "Leave it for anyone", core: true, typed: ["id", "note"], args: { id: ID, note: opt(str("What is done, what is left", 400)) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      if (!item.ownerLogin) return { ok: true, id: item.itemId, say: `Nobody has “${item.title}”.` };
      const no = await askFirst(ctx, c, item);
      if (no) return no;
      // The same name does not make it the same agent: a run by itself is only stopped by itself.
      const run = runOf(item), agent = agentOf(item.ownerActor), elsewhere = !!agent && (run ? !isRun(run, item, c) : item.ownerActor !== c.actor && holdOf(item)?.ended === undefined);
      await endAttempt(ctx, c, item, { how: elsewhere ? "moved" : "stopped", why: elsewhere ? `${c.login} released it` : undefined, last: a.note });
      // A run checks in, so it stops by itself and nobody has to confirm that.
      if (elsewhere && !run) await ask(ctx, c, { kind: "stop", item, toLogin: item.ownerLogin, toActor: item.ownerActor, text: `${c.login} released “${item.title}”. Stop, push what you have and say what is left.` });
      else await notify(ctx, c, item.ownerLogin, { kind: "released", itemId: item.itemId, text: `${c.login} released “${item.title}”.${elsewhere ? ` Your ${agent} stops when it checks in next.` : ""}` });
      await freeFiles(ctx, c, item.itemId, "planned");
      await endIntents(ctx, c, item);
      await ctx.db.patch(item._id, {
        ownerLogin: undefined, ownerActor: undefined, claimedAt: undefined, offer: undefined, helpers: undefined, vouched: undefined, hold: undefined, tries: undefined, byHand: undefined, state: "ready", claimVersion: item.claimVersion + 1,
        earlier: elsewhere ? { actor: item.ownerActor!, branch: item.branch, at: c.now, stopped: false, ...(run ? { alone: true } : {}) } : undefined,
        ...(a.note ? { handoffNote: sanitizeOneLine(a.note, 400), handoffBy: c.actor, handoffAt: c.now } : {}),
        progress: keepReport(item) ?? { text: "Released", by: c.actor, at: c.now }, updatedAt: c.now, updatedBy: c.actor,
      });
      await record(ctx, c, "item.release", { itemId: item.itemId, note: a.note });
      return { ok: true, id: item.itemId, say: `Released “${item.title}”. Any agent can take it.` };
    },
  }),
  write({
    name: "item.offer", title: "Offer it to a teammate", core: true, typed: ["id", "to", "note"], args: { id: ID, to: str("Login of the teammate"), note: opt(str("What is done, what is left, what to watch for", 400)) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const to = normalizeLogin(a.to), nobody = await unknownPerson(ctx, c, to);
      if (nobody) return nobody;
      if (to === item.ownerLogin) return fail(409, "already_theirs", `${to} already has “${item.title}”.`);
      if (item.offer?.to === to) return { ok: true, id: item.itemId, say: `Already offered to ${to}.` };
      const no = await askFirst(ctx, c, item);
      if (no) return no;
      await ctx.db.patch(item._id, { offer: { to, by: c.actor, note: sanitizeOneLine(a.note ?? "", 400), at: c.now }, updatedAt: c.now, updatedBy: c.actor });
      await notify(ctx, c, to, { kind: "offer", needsYou: true, itemId: item.itemId, text: `${c.login} offers you “${item.title}”${a.note ? `: ${a.note}` : "."}` });
      if (item.ownerLogin !== c.login) await notify(ctx, c, item.ownerLogin, { kind: "offer", itemId: item.itemId, text: `${c.login} offered “${item.title}” to ${to}. It stays with you until they accept.` });
      await record(ctx, c, "item.offer", { itemId: item.itemId, to });
      return { ok: true, id: item.itemId, say: `Offered to ${to}. ${item.ownerLogin ? "Work carries on until they accept." : "It is free until they accept."}` };
    },
  }),
  write({
    name: "item.accept", title: "Accept or pass on an offer", core: true, typed: ["id"], args: { id: ID, pass: opt(yes("Turn it down")), branch: opt(str("Branch you will work on")) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      if (item.offer?.to !== c.login) return fail(403, "not_offered", item.offer ? `This was offered to ${item.offer.to}, not to you.` : "This has not been offered to you. You can take it over instead.");
      if (!a.pass) return accept(ctx, c, item, a.branch);
      await ctx.db.patch(item._id, { offer: undefined });
      await notify(ctx, c, parseActor(item.offer.by).login, { kind: "offer_passed", itemId: item.itemId, text: `${c.login} passed on “${item.title}”. It stays where it was.` });
      await record(ctx, c, "item.pass", { itemId: item.itemId });
      return { ok: true, id: item.itemId, say: "Passed. Nothing changed." };
    },
  }),
  write({
    name: "item.unoffer", title: "Take an offer back", typed: ["id"], args: { id: ID },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      if (!item.offer) return { ok: true, id: item.itemId, say: "There is no open offer." };
      await ctx.db.patch(item._id, { offer: undefined });
      await notify(ctx, c, item.offer.to, { kind: "offer_back", itemId: item.itemId, text: `${c.login} took back the offer of “${item.title}”.` });
      return { ok: true, id: item.itemId, say: "The offer is withdrawn." };
    },
  }),
  write({
    name: "item.takeover", title: "Take over", core: true, typed: ["id", "why"], args: { id: ID, why: opt(str("Reason, shown to the person who had it", 200)), branch: opt(str("Branch you will work on")), version: opt(num("Claim number you last saw; refused if it changed")) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const run = runOf(item);
      if (item.ownerActor === c.actor && (!run || isRun(run, item, c))) return { ok: true, id: item.itemId, version: item.claimVersion, resume: await resumePack(ctx, c, item), say: `You already have “${item.title}”.` };
      if (a.version !== undefined && a.version !== item.claimVersion) return fail(409, "changed_since", `“${item.title}” changed hands since you looked. ${who(item)} has it now.`, { version: item.claimVersion });
      if (!item.ownerLogin) return begin(ctx, c, item, a);
      const no = await askFirst(ctx, c, item);
      if (no) return no;
      return takeover(ctx, c, item, a);
    },
  }),
  write({
    name: "item.join", title: "Join and help", core: true, typed: ["id", "part"], args: { id: ID, part: opt(str("The part you will do", 160)), leave: opt(yes("Stop helping")) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const rest = (item.helpers ?? []).filter((h) => h.actor !== c.actor);
      if (a.leave) {
        await ctx.db.patch(item._id, { helpers: rest });
        await notify(ctx, c, item.ownerLogin, { kind: "left", itemId: item.itemId, text: `${c.login} stopped helping with “${item.title}”.` });
        return { ok: true, id: item.itemId, say: `You are no longer helping with “${item.title}”.` };
      }
      if (!item.ownerLogin) return fail(409, "not_claimed", `Nobody has “${item.title}”. Start it instead.`, { do: `item.start ${item.itemId}` });
      if (item.ownerActor === c.actor) return fail(409, "already_yours", "This is already yours.");
      await ensurePersonAndActor(ctx, { ...c });
      await ctx.db.patch(item._id, { helpers: [...rest, { actor: c.actor, part: sanitizeOneLine(a.part ?? "", 160), at: c.now }], updatedAt: c.now, updatedBy: c.actor });
      await notify(ctx, c, item.ownerLogin, { kind: "joined", itemId: item.itemId, text: `${c.login}’s ${agentOf(c.actor) ?? "own hands"} joined “${item.title}”${a.part ? ` to do: ${a.part}` : ""}.` });
      await record(ctx, c, "item.join", { itemId: item.itemId, part: a.part });
      return { ok: true, id: item.itemId, branch: item.branch, ...(await packFor(ctx, c, item)), say: `You are helping with “${item.title}”${item.branch ? ` on ${item.branch}` : ""}. Report with item.report.` };
    },
  }),
  write({
    name: "item.split", title: "Split off a part", core: true, typed: ["id", "title"], args: { id: ID, title: str("The part that becomes its own assignment", 160), paths: opt(PATHS), brief: opt(str("What done looks like", 4000)), mine: opt(yes("Start the new part yourself")), after: opt(yes("The new part waits for the original")) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const paths = cleanPaths(a.paths ?? []);
      const taken = (await filesOf(ctx, c.tenant, item.itemId)).filter((f) => f.editedAt !== undefined && paths.some((p) => samePlace(p, f.path)));
      if (taken.length && !a.after) return fail(409, "already_changed", `${taken.map((f) => base(f.path)).join(", ")} already changed in the original. Leave those files there, or let the new part wait for it.`, { files: taken.map((f) => f.path) });
      const r = await createItemCore(ctx, { ...c, projectId: item.projectId, title: a.title, description: a.brief, repo: item.repo, labels: item.labels, milestoneId: item.milestoneId, state: "ready", dependsOn: a.after ? [item.itemId] : [] });
      if (!r.ok) return core(r, "It could not be split.");
      const part = (await getItem(ctx, c.tenant, r.item.itemId))!;
      await ctx.db.patch(part._id, { splitFrom: item.itemId });
      const stack = openStack(await tenantItems(ctx, c.tenant), await activeProjects(ctx, c.tenant));
      await placeInStack(ctx, c, part.itemId, stack.findIndex((i) => i.itemId === item.itemId) + 2);
      await followInPlan(ctx, c, part, item);
      if (!a.after) for (const p of paths) await freeFiles(ctx, c, item.itemId, "released", p, "free, it was split off");
      if (paths.length && item.repo) await takeFiles(ctx, c, part, item.repo, paths, false);
      await notify(ctx, c, item.ownerLogin, { kind: "split", itemId: item.itemId, text: `${c.login} split “${part.title}” off “${item.title}”.${paths.length && !a.after ? ` Leave ${paths.map(base).join(", ")} to it.` : ""}` });
      await record(ctx, c, "item.split", { itemId: item.itemId, part: part.itemId, paths });
      if (a.mine && !a.after) {
        const started = await begin(ctx, c, (await getItem(ctx, c.tenant, part.itemId))!, {});
        if (!started.ok) return started;
      }
      return { ok: true, id: part.itemId, from: item.itemId, say: `“${part.title}” is its own assignment now, right below the original.` };
    },
  }),
  write({
    name: "item.merge", title: "Fold a duplicate into another", core: true, typed: ["id", "into"], args: { id: ID, into: str("The assignment that stays", 40) },
    run: async (ctx, c, a) => {
      const [item, into] = [await openItem(ctx, c, a.id), await openItem(ctx, c, a.into)];
      if (bad(item)) return item;
      if (bad(into)) return into;
      if (item._id === into._id) return fail(400, "same_item", "These are the same assignment.");
      const no = await askFirst(ctx, c, item);
      if (no) return no;
      const all = await tenantItems(ctx, c.tenant);
      // Whatever waited for this one will wait for the other, so the other may not wait for it, near or far.
      if (hasDependencyCycle(item.itemId, into.dependsOn, new Map(all.map((i) => [i.itemId, i.dependsOn])))) return fail(409, "would_loop", `“${into.title}” waits for this one. Let it start first.`);
      const waiting = all.filter((i) => i.dependsOn.includes(item.itemId));
      for (const i of waiting) await ctx.db.patch(i._id, { dependsOn: [...new Set(i.dependsOn.map((d) => (d === item.itemId ? into.itemId : d)))].filter((d) => d !== i.itemId) });
      await ctx.db.patch(into._id, {
        linkedPrUrls: [...new Set([...into.linkedPrUrls, ...item.linkedPrUrls])], updatedAt: c.now, updatedBy: c.actor,
        description: normalizeDescription([into.description, item.description && `Also from “${item.title}”:\n${item.description}`].filter(Boolean).join("\n\n")),
        ...(item.ownerActor && item.ownerActor !== into.ownerActor && agentOf(item.ownerActor) && into.ownerLogin ? { helpers: [...(into.helpers ?? []).filter((h) => h.actor !== item.ownerActor), { actor: item.ownerActor, part: `From “${item.title}”`.slice(0, 160), at: c.now }] } : {}),
      });
      await dropItem(ctx, c, item, `Same work as “${into.title}”`, into.itemId);
      await notify(ctx, c, into.ownerLogin, { kind: "merged", itemId: into.itemId, text: `${c.login} folded ${await titleFor(ctx, c.tenant, into.ownerLogin, item)} into “${into.title}”.` });
      return { ok: true, id: into.itemId, folded: item.itemId, say: `“${item.title}” is now part of “${into.title}”. Its notes and pull requests moved with it.` };
    },
  }),
  write({
    name: "item.distinct", title: "Say it is different work", typed: ["id", "from"], args: { id: ID, from: str("The similar assignment", 40) },
    run: async (ctx, c, a) => {
      const [item, other] = [await openItem(ctx, c, a.id), await findItem(ctx, c, a.from)];
      if (bad(item)) return item;
      if (bad(other)) return other;
      await ctx.db.patch(item._id, { distinctFrom: [...new Set([...(item.distinctFrom ?? []), other.itemId])] });
      await record(ctx, c, "item.distinct", { itemId: item.itemId, from: other.itemId });
      return { ok: true, id: item.itemId, say: "Noted. They will not be compared again." };
    },
  }),
  write({
    name: "item.vouch", title: "Say it is still going", typed: ["id"], args: { id: ID },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      if (item.ownerLogin !== c.login) return fail(403, "not_yours", "Only the responsible person, or their agent, can say that.");
      await ctx.db.patch(item._id, { vouched: { by: c.actor, at: c.now } });
      await record(ctx, c, "item.vouch", { itemId: item.itemId });
      return { ok: true, id: item.itemId, say: "Noted. Nobody will pick it up for a day." };
    },
  }),
  write({
    name: "item.return", title: "Give it back to the agent you took it from", typed: ["id"], args: { id: ID },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const e = item.earlier, theirs = e && parseActor(e.actor).login;
      if (item.ownerLogin !== c.login) return fail(403, "not_yours", `${who(item)} has “${item.title}”. Only they can give it back.`);
      if (!e || !theirs) return fail(409, "nobody_before", "It was not taken from another agent. Offer it to someone, or release it.");
      if (e.stopped) return fail(409, "already_stopped", `${theirs}’s ${agentOf(e.actor)} has stopped. Offer it to ${theirs}, so they can start it again.`, { choices: [`item.offer ${item.itemId} ${theirs}`] });
      const nobody = await unknownPerson(ctx, c, theirs);
      if (nobody) return nobody;
      if (item.ownerActor) await endIntents(ctx, c, item, item.ownerActor);
      // A run that started by itself has ended meanwhile. Its watcher starts it again.
      const alone = (await attemptsOf(ctx, c.tenant, item.itemId)).find((x) => x.actor === e.actor)?.runner !== undefined;
      await endAttempt(ctx, c, item, { how: "handed", to: e.actor });
      for (const r of await requestsOf(ctx, c.tenant, item.itemId)) {
        if (r.state !== "open") continue;
        // The stop is off. Anything others asked of this assignment goes along with it.
        if (r.kind === "stop") await ctx.db.patch(r._id, { state: "withdrawn", updatedAt: c.now });
        else if (r.toLogin === c.login) await ctx.db.patch(r._id, { toLogin: theirs, toActor: e.actor, updatedAt: c.now });
      }
      await ctx.db.patch(item._id, { ownerLogin: theirs, ownerActor: alone ? undefined : e.actor, hold: undefined, tries: item.state === "blocked" ? item.tries : undefined, byHand: undefined, /* Giving it back is not a report from that agent. */ claimedAt: item.progress?.at ?? e.at, claimVersion: item.claimVersion + 1, offer: undefined, vouched: undefined, branch: e.branch ?? item.branch, earlier: undefined, updatedAt: c.now, updatedBy: c.actor });
      if (!alone) await resumeIntent(ctx, c, item, e.actor);
      await notify(ctx, c, theirs, { kind: "given", itemId: item.itemId, text: `${c.login} gave “${item.title}” back. Your ${agentOf(e.actor)} can carry on${e.branch ? ` on ${e.branch}` : ""}.` });
      await record(ctx, c, "item.return", { itemId: item.itemId, to: e.actor });
      return { ok: true, id: item.itemId, say: `“${item.title}” is back with ${theirs}’s ${agentOf(e.actor)}. It was told to carry on.` };
    },
  }),
  write({
    name: "item.stopped", title: "Say the earlier agent stopped", core: true, typed: ["id", "left"], args: { id: ID, left: opt(str("What is done and what is left", 400)) },
    run: async (ctx, c, a) => {
      const item = await findItem(ctx, c, a.id);
      if (bad(item)) return item;
      const e = item.earlier;
      if (!e || e.stopped) return { ok: true, id: item.itemId, say: "Nothing to confirm." };
      const theirs = parseActor(e.actor).login;
      if (c.login !== theirs && c.login !== item.ownerLogin) return fail(403, "not_yours", `Only ${theirs} or ${item.ownerLogin ?? "the next person"} can confirm that.`);
      await ctx.db.patch(item._id, { earlier: { ...e, stopped: true }, ...(a.left ? { handoffNote: sanitizeOneLine(a.left, 400), handoffBy: c.actor, handoffAt: c.now } : {}) });
      for (const r of await requestsOf(ctx, c.tenant, item.itemId)) if (r.kind === "stop" && r.state === "open") await ctx.db.patch(r._id, { state: "done", answer: a.left, answeredBy: c.actor, updatedAt: c.now });
      await notify(ctx, c, item.ownerLogin, { kind: "stopped", itemId: item.itemId, text: `${theirs}’s ${agentOf(e.actor) ?? "agent"} stopped on “${item.title}”${a.left ? `. Left: ${a.left}` : "."}` });
      await record(ctx, c, "item.stopped", { itemId: item.itemId, actor: e.actor });
      return { ok: true, id: item.itemId, say: "Thank you. The next agent can carry on without checking." };
    },
  }),
  write({
    name: "file.settle", title: "Decide who changes a shared file", core: true, typed: ["id", "path", "how"],
    args: { id: ID, path: str("The shared file", 300), how: pick("wait: leave it until the other is done. first: ask to go first. split: move it to a follow-up. join: do it inside the other assignment. both: keep both versions", ["wait", "first", "split", "join", "both"]) },
    run: async (ctx, c, a) => {
      const item = await openItem(ctx, c, a.id);
      if (bad(item)) return item;
      const no = runOf(item) ? mayReport(item, c) : null;
      if (no) return no;
      const mine = (await filesOf(ctx, c.tenant, item.itemId)).find((f) => f.path === a.path && f.state !== "released");
      if (!mine) return fail(404, "no_file", `${a.path} is not part of this assignment.`);
      const rivals = (await ctx.db.query("item_files").withIndex("by_repo_state", (q) => q.eq("tenant", c.tenant).eq("repo", mine.repo)).collect())
        .filter((f) => f.itemId !== item.itemId && f.state !== "released" && f.state !== "planned" && samePlace(f.path, a.path));
      const theirs = rivals.find((f) => f.state === "holding") ?? rivals.find((f) => f.waitsFor === item.itemId) ?? rivals[0];
      const other = theirs && (await getItem(ctx, c.tenant, theirs.itemId));
      if (!theirs || !other) return { ok: true, id: item.itemId, say: `Nobody else needs ${base(a.path)} any more.` };
      const settled = async (how: string) => {
        for (const r of [...(await requestsOf(ctx, c.tenant, item.itemId)), ...(await requestsOf(ctx, c.tenant, other.itemId))]) {
          if (r.state === "open" && r.path === a.path && r.kind !== "rebase") await ctx.db.patch(r._id, { state: "done", answer: how, answeredBy: c.actor, updatedAt: c.now });
        }
        await record(ctx, c, "file.settle", { itemId: item.itemId, other: other.itemId, path: a.path, how });
      };
      const f = base(a.path);
      if (a.how === "wait") {
        await settled("wait");
        await ctx.db.patch(mine._id, { state: "waiting", waitsFor: other.itemId, editedAt: undefined, at: c.now });
        if (theirs.state !== "holding") await ctx.db.patch(theirs._id, { state: "holding", waitsFor: undefined });
        await notify(ctx, c, other.ownerLogin, { kind: "settled", itemId: other.itemId, text: `“${item.title}” leaves ${f} to you until you are done.` });
        return { ok: true, id: item.itemId, say: `“${item.title}” leaves ${f} until “${other.title}” is done. Everything else carries on.` };
      }
      if (a.how === "first") {
        if (mine.state === "holding" && theirs.state === "waiting") return { ok: true, id: item.itemId, say: `You already have ${f}.` };
        if (theirs.editedAt === undefined && presenceOf(other, c.now) !== "reporting") {
          await settled("first");
          await ctx.db.patch(theirs._id, { state: "waiting", waitsFor: item.itemId });
          await ctx.db.patch(mine._id, { state: "holding", waitsFor: undefined });
          await notify(ctx, c, other.ownerLogin, { kind: "settled", itemId: other.itemId, text: `“${item.title}” goes first on ${f}. You had not changed it yet; it is yours again when that is done.` });
          return { ok: true, id: item.itemId, say: `You have ${f} now. “${other.title}” had not changed it yet.` };
        }
        const open = (await requestsOf(ctx, c.tenant, other.itemId)).find((r) => r.kind === "leave_file" && r.path === a.path && r.state === "open");
        if (open) return { ok: true, id: item.itemId, request: open.requestId, say: "Already asked. Not confirmed yet." };
        const request = await ask(ctx, c, { kind: "leave_file", item: other, other: item, path: a.path, toLogin: other.ownerLogin ?? c.login, toActor: other.ownerActor, text: `“${item.title}” would like to change ${f} first. Can you leave it for now and carry on with your other files?` });
        return { ok: true, id: item.itemId, request, say: `Asked ${who(other)} to leave ${f}. Not confirmed yet, so keep leaving it until then.` };
      }
      if (a.how === "split") {
        await settled("split");
        await ctx.db.patch(mine._id, { state: "released", waitsFor: undefined });
        const r = await createItemCore(ctx, { ...c, projectId: item.projectId, title: `Finish ${f} for “${item.title}”`.slice(0, 160), repo: mine.repo, labels: item.labels, milestoneId: item.milestoneId, state: "ready", dependsOn: [other.itemId] });
        if (!r.ok) return core(r, "The follow-up could not be created.");
        const part = (await getItem(ctx, c.tenant, r.item.itemId))!;
        await ctx.db.patch(part._id, { splitFrom: item.itemId });
        await ctx.db.insert("item_files", { tenant: c.tenant, repo: mine.repo, path: a.path, itemId: part.itemId, state: "planned", sharedWith: [], at: c.now, by: c.actor });
        await placeInStack(ctx, c, part.itemId, openStack(await tenantItems(ctx, c.tenant), await activeProjects(ctx, c.tenant)).findIndex((i) => i.itemId === item.itemId) + 2);
        await followInPlan(ctx, c, part, item);
        return { ok: true, id: item.itemId, part: part.itemId, say: `${f} is now a follow-up that starts when “${other.title}” is done. “${item.title}” can finish without it.` };
      }
      if (a.how === "join") {
        await settled("join");
        await ctx.db.patch(mine._id, { state: "released", waitsFor: undefined });
        const actor = agentOf(item.ownerActor) ? item.ownerActor! : c.actor;
        await ctx.db.patch(other._id, { helpers: [...(other.helpers ?? []).filter((h) => h.actor !== actor), { actor, part: `${f}, for “${item.title}”`.slice(0, 160), at: c.now }] });
        await notify(ctx, c, other.ownerLogin, { kind: "joined", itemId: other.itemId, text: `${parseActor(actor).login}’s ${agentOf(actor) ?? "own hands"} joins “${other.title}” to do ${f} together.` });
        return { ok: true, id: item.itemId, joined: other.itemId, branch: other.branch, say: `Change ${f} inside “${other.title}”${other.branch ? `, on ${other.branch}` : ""}.` };
      }
      await settled("both");
      await ctx.db.patch(mine._id, { sharedWith: [...new Set([...mine.sharedWith, other.itemId])], state: "holding", waitsFor: undefined });
      await ctx.db.patch(theirs._id, { sharedWith: [...new Set([...theirs.sharedWith, item.itemId])], state: "holding", waitsFor: undefined });
      await notify(ctx, c, other.ownerLogin, { kind: "settled", itemId: other.itemId, text: `“${item.title}” and “${other.title}” both change ${f}. Whoever merges second rebases.` });
      return { ok: true, id: item.itemId, say: `Both versions carry on. Whoever merges second is asked to rebase ${f}.` };
    },
  }),
  read({
    name: "request.list", title: "See what you were asked to do", core: true, args: {},
    run: async (ctx, c) => {
      const open = await ctx.db.query("coord_requests").withIndex("by_to", (q) => q.eq("tenant", c.tenant).eq("toLogin", c.login).eq("state", "open")).collect();
      // An agent sees its own requests and those meant for whichever agent is next.
      const mine = open.filter((r) => c.person || !r.toActor || r.toActor === c.actor), can = await maySee(ctx, c);
      return { ok: true, requests: mine.filter((r) => can(r.itemId)).map(reqView) };
    },
  }),
  write({
    name: "request.answer", title: "Answer a request", core: true, typed: ["request", "answer", "note"], args: { request: str("Request id", 40), answer: pick("Did you do it?", ["done", "cannot"]), note: opt(str("What you did, or why you cannot", 280)) },
    run: async (ctx, c, a) => {
      const r = await ctx.db.query("coord_requests").withIndex("by_requestId", (q) => q.eq("tenant", c.tenant).eq("requestId", a.request)).first();
      if (!r) return fail(404, "not_found", `There is no request ${a.request}.${(await ctx.db.query("asks").withIndex("by_askId", (q) => q.eq("askId", a.request)).first())?.tenant === c.tenant ? ` It is a question: lattice ask answer ${a.request} "…"` : ""}`);
      if (!(await maySee(ctx, c))(r.itemId)) return fail(404, "not_found", `There is no request ${a.request}.`);
      if (r.toLogin !== c.login) return fail(403, "not_recipient", `This was asked of ${r.toLogin}. Only they, or their agents, can answer.`);
      if (r.state !== "open") return { ok: true, request: r.requestId, state: r.state, say: `Already ${r.state === "done" ? "confirmed" : r.state === "cannot" ? "answered: cannot" : "withdrawn"}.` };
      if (a.answer === "cannot" && !a.note) return fail(400, "note_needed", "Say why, so the other side can choose something else.");
      const item = await getItem(ctx, c.tenant, r.itemId), no = r.kind === "hand_over" && item ? mayReport(item, c) : null;
      if (no) return no;
      await ctx.db.patch(r._id, { state: a.answer, answer: a.note, answeredBy: c.actor, updatedAt: c.now });
      // It stays where it is until the other side takes it, so it is never without an owner.
      if (a.answer === "done" && r.kind === "hand_over" && item) await ctx.db.patch(item._id, { offer: { to: r.fromLogin, by: c.actor, note: sanitizeOneLine(a.note ?? "", 400), at: c.now }, updatedAt: c.now, updatedBy: c.actor });
      if (a.answer === "done" && r.kind === "leave_file" && r.path && r.otherItemId) {
        const [theirs, asker] = [(await filesOf(ctx, c.tenant, r.itemId)).find((f) => f.path === r.path), (await filesOf(ctx, c.tenant, r.otherItemId)).find((f) => f.path === r.path)];
        if (theirs) await ctx.db.patch(theirs._id, { state: "waiting", waitsFor: r.otherItemId, editedAt: undefined });
        if (asker) await ctx.db.patch(asker._id, { state: "holding", waitsFor: undefined });
      }
      if (a.answer === "done" && r.kind === "stop" && item?.earlier) await ctx.db.patch(item._id, { earlier: { ...item.earlier, stopped: true }, ...(a.note ? { handoffNote: sanitizeOneLine(a.note, 400), handoffBy: c.actor, handoffAt: c.now } : {}) });
      await notify(ctx, c, r.fromLogin, { kind: "answered", itemId: r.otherItemId ?? r.itemId, needsYou: a.answer === "cannot", text: a.answer === "done" ? `Confirmed: ${doneText(r)}${a.note ? `. ${a.note}` : ""}` : `${c.login} cannot: ${a.note}. Nothing changed; pick another way.` });
      await record(ctx, c, "request.answer", { itemId: r.itemId, requestId: r.requestId, kind: r.kind, answer: a.answer });
      return { ok: true, request: r.requestId, state: a.answer, say: a.answer === "done" && r.kind === "hand_over" ? `Offered to ${r.fromLogin}, whose agent carries on from your last push. Stop now.` : a.answer === "done" ? "Confirmed. The other side was told." : "Told them. Nothing changed." };
    },
  }),
  write({
    name: "request.withdraw", title: "Take back a request, or ask again", typed: ["request"], args: { request: str("Request id", 40), again: opt(yes("Ask again instead")) },
    run: async (ctx, c, a) => {
      const r = await ctx.db.query("coord_requests").withIndex("by_requestId", (q) => q.eq("tenant", c.tenant).eq("requestId", a.request)).first();
      if (!r) return fail(404, "not_found", `There is no request ${a.request}.`);
      if (r.fromLogin !== c.login) return fail(403, "not_yours", `${r.fromLogin} asked this. Only they can take it back.`);
      if (r.state !== "open") return { ok: true, state: r.state, say: "It was already answered." };
      if (a.again) {
        await ctx.db.patch(r._id, { dueAt: c.now + 30 * 60_000, lateAt: undefined, updatedAt: c.now });
        await notify(ctx, c, r.toLogin, { kind: "request", itemId: r.itemId, evenSelf: true, text: r.text });
        return { ok: true, state: "open", say: "Asked again." };
      }
      await ctx.db.patch(r._id, { state: "withdrawn", updatedAt: c.now });
      return { ok: true, state: "withdrawn", say: "Withdrawn. Nothing changed." };
    },
  }),
];

export async function accept(ctx: MutationCtx, c: Caller, item: Item, branch?: string): Promise<Outcome> {
  const by = parseActor(item.offer!.by).login, note = item.offer!.note;
  const from = item.ownerLogin;
  // A person accepts for their agent: it is theirs, and their agent starts it.
  let out: Outcome;
  if (!from || (from && c.person && !agentOf(item.ownerActor))) {
    await ctx.db.patch(item._id, { ownerLogin: c.login, ownerActor: undefined, claimedAt: c.now, claimVersion: item.claimVersion + 1, offer: undefined, hold: undefined, tries: item.state === "blocked" ? item.tries : undefined, byHand: undefined, updatedAt: c.now, updatedBy: c.actor });
    const fresh = (await getItem(ctx, c.tenant, item.itemId))!;
    out = c.person ? { ok: true, id: item.itemId } : await begin(ctx, c, fresh, { branch });
  } else {
    out = await takeover(ctx, c, item, { why: "you offered it", branch });
  }
  if (!out.ok) return out;
  if (note) await ctx.db.patch(item._id, { handoffNote: note, handoffBy: item.offer!.by, handoffTo: c.login, handoffAt: c.now });
  await notify(ctx, c, by, { kind: "offer_taken", itemId: item.itemId, text: `${c.login} accepted “${item.title}”.` });
  await record(ctx, c, "item.accept", { itemId: item.itemId, from });
  return { ...out, say: c.person ? `“${item.title}” is yours. Your agent carries on from here.` : `You have “${item.title}” now.${note ? ` Note: ${note}` : ""}` };
}

/** Opens finished or dropped work again, with nobody on it. */
export async function openAgain(ctx: MutationCtx, c: Caller, item: Item, why: string): Promise<void> {
  // It loses its place on the list of the team. When an agent opens it, the plan of its project stays as people see it.
  if (!c.person) await keepPlan(ctx, c.tenant, item.projectId);
  await ctx.db.patch(item._id, { state: "ready", ownerLogin: undefined, ownerActor: undefined, proof: undefined, evidence: undefined, completedAt: undefined, completedBy: undefined, mergedInto: undefined, stackRank: undefined, hold: undefined, tries: undefined, byHand: undefined, claimVersion: item.claimVersion + 1, progress: { text: `Opened again: ${sanitizeOneLine(why, 120)}`, by: c.actor, at: c.now }, updatedAt: c.now, updatedBy: c.actor });
  await record(ctx, c, "item.reopen", { itemId: item.itemId, why });
}

export async function dropItem(ctx: MutationCtx, c: Caller, item: Item, why: string, into?: string): Promise<void> {
  const run = runOf(item), elsewhere = !!agentOf(item.ownerActor) && (run ? !isRun(run, item, c) : item.ownerActor !== c.actor);
  await endAttempt(ctx, c, item, { how: elsewhere ? "moved" : "stopped", why });
  if (elsewhere && !run) await ask(ctx, c, { kind: "stop", item, toLogin: item.ownerLogin!, toActor: item.ownerActor, text: `${c.login} dropped “${item.title}”: ${why}. Stop and push what you have.` });
  else await notify(ctx, c, item.ownerLogin, { kind: "dropped", itemId: item.itemId, text: `${c.login} dropped “${item.title}”: ${why}.${elsewhere ? ` Your ${agentOf(item.ownerActor)} stops when it checks in next.` : ""}` });
  await freeFiles(ctx, c, item.itemId, "released");
  await endIntents(ctx, c, item);
  await closeMoves(ctx, c, item.itemId);
  await ctx.db.patch(item._id, { state: "dropped", completedAt: c.now, completedBy: c.actor, completedSummary: sanitizeOneLine(why, 280), mergedInto: into, offer: undefined, hold: undefined, tries: undefined, byHand: undefined, claimVersion: item.claimVersion + 1, updatedAt: c.now, updatedBy: c.actor });
  // Folded into another, it leaves its conversations to the one that stays. Otherwise they would become work a second time.
  if (into) for (const t of await ctx.db.query("talks").withIndex("by_item", (q) => q.eq("tenant", c.tenant).eq("itemId", item.itemId)).collect()) await ctx.db.patch(t._id, { itemId: into });
  // Nothing will ever finish it, so whoever waits for it has to hear that.
  if (!into) for (const i of (await tenantItems(ctx, c.tenant)).filter((x) => !isClosedState(x.state) && x.dependsOn.includes(item.itemId))) {
    const to = i.ownerLogin ?? parseActor(i.createdBy).login;
    await notify(ctx, c, to, { kind: "waits", itemId: i.itemId, evenSelf: true, text: `“${i.title}” waits for ${await titleFor(ctx, c.tenant, to, item)}, which was dropped. Let it start, or choose what it waits for.` });
  }
  await record(ctx, c, "item.drop", { itemId: item.itemId, why, into });
}

export async function packFor(ctx: QueryCtx, c: Caller, item: Item) {
  const w = await loadWorld(ctx, c);
  const view = toView(w, item, c.now);
  const project = w.projects.get(item.projectId);
  const files = await filesOf(ctx, c.tenant, item.itemId);
  const resume = item.earlier || keepReport(item) ? await resumePack(ctx, c, item) : undefined;
  return {
    item: view, goal: project?.vision?.summary ?? project?.summary, ...(project ? { goalNumber: goalNumber(project) } : {}), notGoals: project?.vision?.nonGoals ?? [],
    files: files.filter((f) => f.state !== "released").map((f) => ({ path: f.path, state: f.state, waitsFor: f.waitsFor })), resume, ...(await requestFor(ctx, item, c.login)), ...(await briefFor(ctx, c, item)),
  };
}

export function reqView(r: Doc<"coord_requests">) {
  return { id: r.requestId, kind: r.kind, itemId: r.itemId, otherItemId: r.otherItemId, path: r.path, to: r.toLogin, toAgent: agentOf(r.toActor), from: r.fromLogin, text: r.text, state: r.state, late: r.lateAt !== undefined, dueAt: r.dueAt, at: r.createdAt, answer: r.answer, answeredBy: r.answeredBy };
}
const doneText = (r: Doc<"coord_requests">) => r.kind === "hand_over" ? "the work is offered to you" : r.kind === "stop" ? "the earlier agent stopped" : r.kind === "leave_file" ? `${base(r.path ?? "the file")} is yours to change` : `${base(r.path ?? "the file")} is settled`;

/** One plain line for each thing that happened to an assignment. */
export function storyOf(type: string, p: Record<string, any>): string {
  const n = (x: unknown[] | undefined, one: string) => `${x?.length ?? 0} ${x?.length === 1 ? one : `${one}s`}`;
  switch (type) {
    case "project.item.created": return "Added it";
    case "project.item.claimed": return "Took it";
    case "project.item.released": return "Released it";
    case "project.item.handoff": return `Handed it to ${p.to}`;
    case "project.item.updated": return "Changed its details";
    case "landing": return `Merged ${prRef(p.prUrl ?? "")}`;
    case "intent.dropped": case "intent.posted": case "intent.touched": return "";
    case "coord": break;
    default: return "";
  }
  switch (p.op) {
    case "item.start": return p.alone ? "Started by itself" : p.files?.length ? `Checked ${n(p.files, "file")} and started` : "Started";
    case "item.report": return p.text;
    case "item.plan": return `Planned ${n(p.files, "file")}`;
    case "item.move": return `Moved it from #${p.from} to #${p.to}${p.why ? `: ${p.why}` : ""}`;
    case "project.move": return `Moved it from ${p.from} to ${p.to} in the plan${p.why ? `: ${p.why}` : ""}`;
    case "goal.undo": return `Went back with the goal${({ place: ": its place", state: ": in or out of the plan", made: ": in or out of the plan", dependsOn: ": what it waits for", milestoneId: ": its milestone" } as Record<string, string>)[p.field] ?? ""}`;
    case "work.end": return p.how === "stopped" ? "Ended without finishing" : "Ended its run";
    case "work.stuck": return "Stopped trying: agents started it several times and none finished";
    case "work.quiet": return "Noticed that its agent stopped checking in";
    case "item.request": return `Asked for it${p.why ? `: ${p.why}` : ""}`;
    case "item.byhand": return p.off ? "Left it to an agent" : "Does it without an agent";
    case "item.takeover": return `Took over${p.from ? ` from ${p.from.replace("/", "’s ")}` : ""}${p.why ? `: ${p.why}` : ""}`;
    case "item.done": return p.under === "rules" ? "Done, merged by an agent under the project’s rules" : p.under === "person" ? `Done, merged by an agent after ${p.allowedBy} allowed it` : p.proof === "merged" ? "Done, merged" : "Reported done";
    case "merge.ask": return `May merge ${p.ref} at ${String(p.sha).slice(0, 7)}, ${p.under === "rules" ? "under the project’s rules" : `allowed by ${p.allowedBy}`}`;
    case "merge.allow": return p.off ? `Took back the yes to merge ${p.ref}` : `Let its agent merge ${p.ref} at ${String(p.sha).slice(0, 7)}${p.knew?.length ? `, knowing: ${p.knew.join(" ")}` : ""}`;
    case "item.offer": return `Offered it to ${p.to}`;
    case "item.accept": return "Accepted it";
    case "item.pass": return "Passed on the offer";
    case "item.release": return `Released it${p.note ? `: ${p.note}` : ""}`;
    case "item.join": return `Joined${p.part ? ` to do: ${p.part}` : ""}`;
    case "item.split": return "Split a part off";
    case "item.wait": return "Made it wait";
    case "item.unwait": return "Let it start";
    case "item.give": return `Gave it to ${p.to}`;
    case "item.return": return `Gave it back to ${String(p.to).replace("/", "’s ")}`;
    case "item.stopped": return "The earlier agent stopped";
    case "item.vouch": return "Said it is still going";
    case "item.reopen": return `Opened it again: ${p.why}`;
    case "item.drop": return `Dropped it: ${p.why}`;
    case "talk.work": return "Tracked a conversation here";
    case "file.settle": return `${base(p.path)}: ${({ wait: "waits", first: "goes first", split: "became a follow-up", join: "done together", both: "both versions carry on" } as Record<string, string>)[p.how] ?? p.how}`;
    case "request.answer": return p.answer === "done" ? "Confirmed a request" : "Could not do what was asked";
    default: return "";
  }
}
