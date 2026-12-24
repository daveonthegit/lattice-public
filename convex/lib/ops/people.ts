// Questions, what needs you, automations, approvals and GitHub activity that
// nobody announced.
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { begin, bodyOf, handlingOf, isTheirs, refuseAnswer, settled } from "../asks";
import { factFor, talkFor } from "../shared";
import { goalOfLink } from "../goals";
import { heldFor } from "./fact";
import { lastChange } from "./goal";
import { exceptionsFor, sightOf, type Sight } from "./guards";
import { waitingTalks } from "./talk";
import { MAX_TRIES } from "../claims";
import { AUTOMATIONS, automationOn, getItem, newId, notify, record, tenantItems, type AutomationKey } from "../coord";
import { DAY_MS, MAX_ASK_LENGTH } from "../constants";
import { allocateAskId, appendEvent, ensurePersonAndActor } from "../dbHelpers";
import { judgeMerge, mergeFacts, sameShown } from "../merging";
import { rulesText } from "./merge";
import { isClosedState } from "../projects";
import { normalizeLogin, sanitizeOneLine } from "../sanitize";
import { loadTenantMembership } from "../tenantScope";
import { openPage, shutRepos } from "../access";
import { fail, list, num, opt, pick, read, str, write, yes, type Caller, type Op } from "./types";
import { findItem, logRow, maySee, readLog } from "./work";
import { looseBranches } from "./team";
import { badCursor, cursorOf, factsOf, isFailure, LOOK, matcher, paging, partOf, readCursor, sizeOf } from "./page";
import { projectOf } from "./roadmap";
import { withStart } from "./run";
import { loadWorld, nextOf, toView, type World } from "./views";

type Ask = Doc<"asks">;
type Can = "answer" | "settle" | "withdraw" | "none";

/** Only the person asked may answer; only the person who asked may settle or withdraw. */
export function askCan(a: Pick<Ask, "state" | "fromLogin" | "to">, login: string): Can {
  if (a.state === "open") return a.fromLogin === login ? "withdraw" : a.to === login || a.to === "@all" ? "answer" : "none";
  return a.state === "counter" && a.fromLogin === login ? "settle" : "none";
}
/** Older questions were cut at 280 characters when they were stored. The end is gone; saying so is all that is left. */
export const wasCut = (text: string | undefined) => !!text && text.endsWith("…") && text.length >= 279 && text.length <= 280;
const askView = (a: Ask, login: string) => ({ ...(wasCut(a.text) ? { cut: true } : {}), ...(wasCut(a.replyText ?? a.counterText) ? { replyCut: true } : {}), id: a.askId, from: a.fromLogin, to: a.to, text: a.body ?? a.text, itemId: a.ref, state: a.state, reply: a.replyText ?? a.counterText, by: a.repliedBy, at: a.createdAt, can: askCan(a, login) });

const isSettled = (a: Ask) => a.state !== "open" && a.state !== "counter";
const isParty = (a: Ask, c: Caller) => a.to === c.login || a.to === "@all" || a.fromLogin === c.login;
/** Enough of the question to know which one it was; the answer beside it is never shortened. */
const quoted = (a: Ask) => `“${sanitizeOneLine(a.text, 160)}”`;

export async function findAsk(ctx: { db: QueryCtx["db"] }, c: Caller, id: string) {
  const a = await ctx.db.query("asks").withIndex("by_askId", (q) => q.eq("askId", id)).first();
  return a && a.tenant === c.tenant ? a : null;
}

/** Agreeing says what it does, in the same words as the safeguard's own page. */
const LEVEL_WORD: Record<string, string> = { observe: "Start counting", advise: "Let it advise", fix: "Let it fix", block: "Let it block", retired: "Switch it off" };

/** What a request says, and whether this person may even know about it. */
export async function approvalView(ctx: QueryCtx, c: Caller, a: Doc<"approvals">, sight: Sight) {
  const args = JSON.parse(a.argsJson) as Record<string, any>;
  // Whether an agent may carry out a question is decided by the person it was sent to, while it is open and nobody else has it.
  let ask: Ask | null = null;
  if (a.op === "ask.clear") {
    if (a.byLogin !== c.login) return null;
    ask = a.state === "open" ? await findAsk(ctx, c, args.ask) : null;
    if (a.state === "open" && (ask?.state !== "open" || !isTheirs(handlingOf(ask), c.login))) return null;
  }
  // Which work a suggestion is about is work itself. Without all of it in view, nothing is said, not even that there is one.
  let project: string | undefined;
  if (a.op === "project.move") for (const id of [args.id, args.above, args.below]) {
    if (!id) continue;
    const item = await getItem(ctx, c.tenant, id);
    if (!item || (item.repo && !sight.repo(item.repo))) return null;
    if ( a.state === "open" && id === args.id && isClosedState(item.state)) return null;
    project = item.projectId;
  }
  // A yes is for one exact version of work that is still open. After that there is nothing left to decide.
  if (a.op === "merge.allow") {
    const item = await getItem(ctx, c.tenant, args.item), f = item && (await mergeFacts(ctx, c, item, args.sha)), pr = f?.pr;
    if (!item || !f || !pr || pr.headSha !== args.sha || (item.repo && !sight.repo(item.repo)) || (a.state === "open" && (pr.state !== "open" || isClosedState(item.state)))) return null;
    // Nor is it about a gap, a risk or an agent that came after the question.
    if (a.state === "open" && !args.off) { const { verdict, lines } = judgeMerge(f); if (verdict !== "person" || !sameShown(f, lines, args)) return null; }
    project = item.projectId;
  }
  if (a.op === "merge.rules") {
    const p = await projectOf(ctx, c, args.project);
    if (!p || (a.state === "open" && rulesText(p, args as { agents: boolean; visible: boolean; review: boolean }) !== a.text)) return null;
    project = p.projectId;
  }
  if (args.page && !(await openPage(ctx, c, args.page))) return null;
  if ((args.guard && !sight.guard(args.guard)) || (args.exception && !sight.exception(args.exception)) || (args.repo && !sight.repo(args.repo))) return null;
  // The stored text quotes the beginning. Nobody should agree to something they have not read whole.
  return { ...(ask ? { question: { id: ask.askId, from: ask.fromLogin, text: ask.body ?? ask.text, cut: wasCut(ask.text) } } : {}), ...(project ? { project, itemId: (args.id ?? args.item) as string | undefined } : {}), id: a.approvalId, op: a.op, text: a.text, /* Whole: the stored reason is cut. */ why: a.op === "merge.allow" && args.knew ? args.knew.join(" ") : a.why, link: a.link, by: a.byLogin, byActor: a.byActor, state: a.state, at: a.at, mine: a.byLogin === c.login, note: a.note, yes: (a.op === "guard.level" && LEVEL_WORD[args.level]) || (a.op === "ask.clear" ? "Let an agent do it" : a.op === "project.move" ? "Move it" : a.op === "merge.allow" ? "Let it merge" : a.op === "merge.rules" ? "Change the rules" : "Agree") };
}

/** News about a safeguard, a page or a request is closed with the thing it is about. */
async function newsOpen(ctx: QueryCtx, c: Caller, sight: Sight, link?: string): Promise<boolean | { talk: string }> {
  const repo = link?.match(/^\/safeguards\/repos\/(.+)/)?.[1];
  if (repo) return sight.repo(repo);
  const fact = link?.match(/\/knowledge(?:\/facts)?\?fact=(\w+)$/)?.[1], talk = link?.match(/^\/p\/[^/]+\/talk\/(\w+)$/)?.[1];
  if (fact) return !!(await factFor(ctx, c, fact, sight.reach));
  if (talk) { const t = await talkFor(ctx, c, talk, sight.reach); return !!t && { talk: t.title }; }
  const [, kind, id] = link?.match(/^\/(safeguards|knowledge\/page|approvals)\/([^/?#]+)/) ?? [];
  if (!kind) return true;
  if (kind === "safeguards") return sight.guard(id);
  if (kind !== "approvals") return !!(await openPage(ctx, c, decodeURIComponent(id)));
  const row = await ctx.db.query("approvals").withIndex("by_approvalId", (q) => q.eq("tenant", c.tenant).eq("approvalId", id)).first();
  return !!row && !!(await approvalView(ctx, c, row, sight));
}

/** News of a conversation is stored without its name: that is often somebody’s first sentence, and they can take it back. */
const newsText = (n: Doc<"notices">, open: Awaited<ReturnType<typeof newsOpen>>) => (typeof open === "object" ? n.text.replace("a conversation", () => `“${open.talk}”`) : n.text);
const noticeView = (n: Doc<"notices">, c: Caller, open: Awaited<ReturnType<typeof newsOpen>> = true) => ({ id: n._id as string, kind: n.kind, text: newsText(n, open), itemId: n.itemId, link: n.link, at: n.at, read: n.readAt !== undefined || (c.person && n.actor === c.actor), by: n.actor, ...(n.needsYou ? { needsYou: true } : {}) });

/**
 * The one thing people are told of at once: a goal that is another one now. The
 * newest of each project, with its reason and what followed, until it was read.
 */
async function newGoals(ctx: QueryCtx, c: Caller, unread: Doc<"notices">[]) {
  const by = new Map<string, string[]>();
  for (const n of unread) { const g = n.kind === "goal" && n.actor !== c.actor ? goalOfLink(n.link) : undefined; if (g) by.set(g.project, [...(by.get(g.project) ?? []), n._id]); }
  const all = await Promise.all([...by].map(async ([id, ids]) => {
    const p = await projectOf(ctx, c, id), g = p && (await lastChange(ctx, c, p));
    // What this person did last is no news to them, whatever came before it.
    return p && g && g.by !== c.actor ? [{ project: p.projectId, name: p.name, ids, change: g }] : [];
  }));
  return all.flat().sort((a, b) => b.change.at - a.change.at);
}

/** `seen` is the work as this caller sees it, where that was loaded already. */
export async function needsYou(ctx: QueryCtx, c: Caller, seen?: World) {
  const [items, asks, mineAsks, requests, open, latest, shut, sight] = await Promise.all([
    seen?.items ?? tenantItems(ctx, c.tenant),
    ctx.db.query("asks").withIndex("by_tenant_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect(),
    ctx.db.query("asks").withIndex("by_tenant_fromLogin_state", (q) => q.eq("tenant", c.tenant).eq("fromLogin", c.login).eq("state", "counter")).collect(),
    ctx.db.query("coord_requests").withIndex("by_to", (q) => q.eq("tenant", c.tenant).eq("toLogin", c.login).eq("state", "open")).collect(),
    ctx.db.query("approvals").withIndex("by_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect(),
    ctx.db.query("notices").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).order("desc").take(61),
    shutRepos(ctx, c),
    sightOf(ctx, c),
  ]);
  const see = new Map(items.filter((i) => !i.repo || !shut.has(i.repo)).map((i) => [i.itemId, i]));
  const about = (id?: string) => { const i = id ? see.get(id) : undefined; return i && { id: i.itemId, title: i.title }; };
  // News that asked for a decision is over once that decision was made.
  const begun = new Set((await ctx.db.query("guards").withIndex("by_guardId", (q) => q.eq("tenant", c.tenant)).collect()).filter((g) => g.level !== "proposed").map((g) => `/safeguards/${g.guardId}`));
  const over = (n: Doc<"notices">) => n.kind === "guard" && n.needsYou && !!n.link && begun.has(n.link);
  const news = async (rows: Doc<"notices">[]) => {
    const told = await Promise.all(rows.map((n) => newsOpen(ctx, c, sight, n.link)));
    return rows.flatMap((n, k) => (told[k] && (!n.itemId || see.has(n.itemId)) && !over(n) ? [noticeView(n, c, told[k])] : []));
  };
  // What is not read yet is counted in full, however far back it is.
  const unreadRows = await ctx.db.query("notices").withIndex("by_unread", (q) => q.eq("tenant", c.tenant).eq("login", c.login).eq("readAt", undefined)).order("desc").take(500);
  const approvals = (await Promise.all(open.map((a) => approvalView(ctx, c, a, sight)))).filter((a) => a !== null);
  const recent = latest.slice(0, 60), notices = await news(recent);
  // A person's own work that stands still until they do something. An agent hears of it when it asks for work.
  const w = c.person ? seen ?? await loadWorld(ctx, c) : null;
  const still = w ? await withStart(ctx, c, w, w.stack.filter((i) => stuckFor(i, c.login) || (i.ownerLogin === c.login && ["connect", "silent"].includes(nextOf(w, i, c.now).kind))).map((i) => toView(w, i, c.now))) : undefined;
  // One that starts by itself in a moment needs nobody.
  const yours = still?.filter((v) => v.start?.how !== "soon").map((v) => ({ id: v.id, n: v.n, title: v.title, kind: v.state === "blocked" ? "stuck" as const : v.next.kind as "connect" | "silent", ...(v.start ? { start: v.start } : {}) }));
  const [talks, held] = await Promise.all([waitingTalks(ctx, c, sight.reach), heldFor(ctx, c, sight.reach)]);
  return {
    ...(yours?.length ? { yours } : {}), talks, held,
    exceptions: await exceptionsFor(ctx, c),
    asks: [...mineAsks, ...asks].map((a) => ({ ...askView(a, c.login), about: about(a.ref) })).filter((a) => a.can === "answer" || a.can === "settle"),
    requests: requests.filter((r) => see.has(r.itemId) && (c.person || !r.toActor || r.toActor === c.actor))
      .map((r) => ({ id: r.requestId, kind: r.kind, text: r.text, path: r.path, about: about(r.itemId), from: r.fromLogin, late: r.lateAt !== undefined, at: r.createdAt })),
    offers: [...see.values()].filter((i) => i.offer?.to === c.login && !isClosedState(i.state)).map((i) => ({ id: i.itemId, title: i.title, note: i.offer!.note, from: i.offer!.by, at: i.offer!.at })),
    approvals,
    ...(c.person ? { goals: await newGoals(ctx, c, unreadRows) } : {}), notices, ...(latest.length > 60 ? { newsNext: cursorOf([recent.at(-1)!.at, recent.at(-1)!._creationTime]) } : {}), unread: (await news(unreadRows)).filter((n) => !n.read).length,
  };
}

/** Agents tried several times, so it stands still until its owner decides, or whoever asked for it. */
const stuckFor = (i: Doc<"work_items">, login: string) => i.state === "blocked" && (i.tries ?? 0) >= MAX_TRIES && (i.ownerLogin ?? i.createdBy.split("/")[0]) === login;

/** A branch that only carries pictures for a pull request. */
const isShots = (branch?: string) => !!branch?.startsWith("pr-screenshots-");

export const PEOPLE: Op[] = [
  read({
    name: "inbox.list", title: "See what needs you", core: true, args: {},
    run: async (ctx, c) => {
      const n = await needsYou(ctx, c);
      const here = n.asks.length + n.requests.length + n.offers.length + n.talks.length + (n.yours?.length ?? 0), decide = n.approvals.filter((a) => a.mine).length + n.exceptions.length + n.held.length;
      return { ok: true, at: c.now, ...n, ...(c.person ? {} : { forPerson: decide, say: `${here ? `${here} ${here === 1 ? "thing waits" : "things wait"} for your answer.` : "Nothing waits for your answer."}${decide ? ` ${decide} more ${decide === 1 ? "is" : "are"} for ${c.login} to decide, on the web page.` : ""}` }), count: here + (c.person ? decide : 0), unread: n.unread };
    },
  }),
  read({
    name: "inbox.news", title: "Read older news", typed: ["q"], args: { q: LOOK, ...paging() },
    run: async (ctx, c, a) => {
      const from = a.after ? readCursor(a.after) : undefined, limit = sizeOf(a.limit), fits = matcher(a.q);
      if (from === null || (from && (typeof from[0] !== "number" || typeof from[1] !== "number"))) return badCursor();
      const [sight, can] = await Promise.all([sightOf(ctx, c), maySee(ctx, c)]), out: ReturnType<typeof noticeView>[] = [], opens = new Map<string, Awaited<ReturnType<typeof newsOpen>>>();
      let last: Doc<"notices"> | undefined, looked = 0;
      const rows = ctx.db.query("notices").withIndex("by_login", (q) => { const mine = q.eq("tenant", c.tenant).eq("login", c.login); return from ? mine.lte("at", from[0] as number) : mine; }).order("desc");
      for await (const n of rows) {
        if (from && n.at === from[0] && n._creationTime >= (from[1] as number)) continue;
        if (out.length >= limit || looked >= 1000) return { ok: true, at: c.now, notices: out, next: cursorOf([last!.at, last!._creationTime]), readTo: last!.at };
        looked++; last = n;
        if (!fits(n.text, n.actor) || (n.itemId && !can(n.itemId))) continue;
        const key = n.link ?? "", open = opens.get(key) ?? (await newsOpen(ctx, c, sight, n.link));
        opens.set(key, open);
        if (open) out.push(noticeView(n, c, open));
      }
      return { ok: true, at: c.now, notices: out };
    },
  }),
  write({
    name: "inbox.seen", title: "Mark news as read", args: { ids: opt(list("Notice ids; all of them if left out", 80)) },
    run: async (ctx, c, a) => {
      const unread = await ctx.db.query("notices").withIndex("by_unread", (q) => q.eq("tenant", c.tenant).eq("login", c.login).eq("readAt", undefined)).take(501);
      const hit = unread.slice(0, 500).filter((n) => !a.ids || a.ids.includes(n._id));
      for (const n of hit) await ctx.db.patch(n._id, { readAt: c.now });
      // News about something closed is not counted: a number would already tell of it.
      const can = await maySee(ctx, c), sight = await sightOf(ctx, c), seen = (await Promise.all(hit.map(async (n) => (!n.itemId || can(n.itemId)) && !!(await newsOpen(ctx, c, sight, n.link))))).filter(Boolean).length;
      return { ok: true, seen, say: seen ? `Marked ${seen} as read.${!a.ids && unread.length > 500 ? " There are more; do it again." : ""}` : "Nothing new." };
    },
  }),
  write({
    // What an agent hears at the start of a turn: each thing once, never twice.
    name: "inbox.hear", title: "Hear what changed since last time", args: {},
    run: async (ctx, c) => {
      const can = await maySee(ctx, c), sight = await sightOf(ctx, c);
      const waiting = await ctx.db.query("notices").withIndex("by_unread", (q) => q.eq("tenant", c.tenant).eq("login", c.login).eq("readAt", undefined)).order("desc").take(200);
      // That the person has read it says nothing about their agent, and an agent has to know the goal.
      const goals = (await ctx.db.query("notices").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login).gt("at", c.now - 14 * DAY_MS)).order("desc").take(500)).filter((n) => n.kind === "goal" && n.readAt !== undefined);
      const fresh = [...waiting, ...goals].filter((n) => n.toldAgentAt === undefined && n.actor !== c.actor && (!n.itemId || can(n.itemId)));
      const told = await Promise.all(fresh.map((n) => newsOpen(ctx, c, sight, n.link))), unread = fresh.flatMap((n, i) => (told[i] ? [{ ...n, text: newsText(n, told[i]!) }] : [])).reverse().sort((x, y) => Number(y.kind === "goal") - Number(x.kind === "goal")).slice(0, 12);
      for (const n of unread) await ctx.db.patch(n._id, { toldAgentAt: c.now });
      const open = (await ctx.db.query("coord_requests").withIndex("by_to", (q) => q.eq("tenant", c.tenant).eq("toLogin", c.login).eq("state", "open")).collect()).filter((r) => (!r.toActor || r.toActor === c.actor) && can(r.itemId));
      return { ok: true, news: unread.map((n) => { const g = goalOfLink(n.link); return { id: n._id as string, kind: n.kind, text: n.text, itemId: n.itemId, ...(g ? { project: g.project, goal: g.goal, do: `lattice project open ${g.project}` } : {}) }; }), requests: open.map((r) => ({ id: r.requestId, text: r.text, itemId: r.itemId })) };
    },
  }),
  write({
    // For a program that shows messages to the person. Only a change of a goal comes at once; the rest waits until they look or talk to their agent.
    name: "inbox.tell", title: "Get the changed goals to show to the person now", args: { runner: str("One fixed name for this machine", 80), shown: opt(list("Notice ids that were shown", 80)) },
    run: async (ctx, c, a) => {
      const unread = await ctx.db.query("notices").withIndex("by_unread", (q) => q.eq("tenant", c.tenant).eq("login", c.login).eq("readAt", undefined)).order("desc").take(200), goals = unread.filter((n) => n.kind === "goal" && n.shownAt === undefined);
      if (a.shown) {
        const hit = goals.filter((n) => a.shown.includes(n._id));
        for (const n of hit) await ctx.db.patch(n._id, { shownAt: c.now, showing: undefined });
        return { ok: true, seen: hit.length };
      }
      // One machine shows it. If that fails, another one, or the same one later, tries again.
      const now = goals.filter((n) => n.at > c.now - DAY_MS && !(n.showing && n.showing.by !== a.runner && n.showing.until > c.now)).reverse();
      for (const n of now) await ctx.db.patch(n._id, { showing: { by: a.runner, until: c.now + 2 * 60_000 } });
      return { ok: true, goals: now.map((n) => ({ event: "goal", id: n._id as string, ...goalOfLink(n.link), text: n.text, from: n.actor, at: n.at, undo: `lattice goal undo ${goalOfLink(n.link)?.project} ${goalOfLink(n.link)?.goal}` })) };
    },
  }),
  read({
    name: "ask.list", title: "See questions", core: true,
    args: {
      closed: opt(yes("Answered in the last 14 days instead of open")), days: opt(num("With closed: how far back; 0 for everything")), q: LOOK,
      side: opt(pick("Only those that wait for you, or only those that wait for someone else", ["for_you", "waiting"])), item: opt(str("Only about this assignment", 40)), ...paging(100),
    },
    run: async (ctx, c, a) => {
      const states = await Promise.all((a.closed ? ["yes", "no", "done", "withdrawn"] as const : ["open", "counter"] as const).map((s) => ctx.db.query("asks").withIndex("by_tenant_state", (q) => q.eq("tenant", c.tenant).eq("state", s)).collect()));
      const shut = await shutRepos(ctx, c), items = new Map((await tenantItems(ctx, c.tenant)).filter((i) => !i.repo || !shut.has(i.repo)).map((i) => [i.itemId, i.title]));
      const since = !a.closed || a.days === 0 ? -1 : c.now - Math.max(1, a.days ?? 14) * DAY_MS, fits = matcher(a.q);
      const mine = states.flat().filter((q) => isParty(q, c) && q.updatedAt > since && (!a.side || (a.side === "for_you") === ["answer", "settle"].includes(askCan(q, c.login))) && (!a.item || q.ref === a.item) && fits(q.askId, q.text, q.replyText, q.counterText, q.fromLogin, q.to, q.ref && items.get(q.ref)));
      const part = partOf(mine, (q) => [-q.updatedAt, q.askId], a, 100);
      if (isFailure(part)) return part;
      const view = (q: Ask) => ({ ...askView(q, c.login), answeredAt: isSettled(q) ? q.updatedAt : undefined, about: q.ref && items.has(q.ref) ? { id: q.ref, title: items.get(q.ref)! } : undefined });
      // One question sent to several people at once: whoever still waits for one answer sees the others’ as well.
      const sent = a.closed ? [] : part.rows.filter((q) => q.fromLogin === c.login), told = sent.length ? (await Promise.all((["yes", "no", "done", "withdrawn"] as const).map((s) => ctx.db.query("asks").withIndex("by_tenant_fromLogin_state", (q) => q.eq("tenant", c.tenant).eq("fromLogin", c.login).eq("state", s)).collect()))).flat() : [];
      const besides = told.filter((x) => sent.some((q) => q.text === x.text && q.ref === x.ref && q.to !== x.to && Math.abs(q.createdAt - x.createdAt) <= 60_000));
      return { ok: true, at: c.now, asks: part.rows.map(view), ...factsOf(part), ...(besides.length ? { besides: besides.map(view) } : {}) };
    },
  }),
  read({
    name: "ask.show", title: "Read one question in full", core: true, typed: ["ask"], args: { ask: str("Question id", 40) },
    run: async (ctx, c, a) => {
      const q = await findAsk(ctx, c, a.ask);
      if (!q || !isParty(q, c)) return fail(404, "not_found", `There is no question ${a.ask}.`);
      const item = q.ref ? await getItem(ctx, c.tenant, q.ref) : null, seen = item && (!item.repo || !(await shutRepos(ctx, c)).has(item.repo));
      return { ok: true, at: c.now, ask: { ...askView(q, c.login), answeredAt: isSettled(q) ? q.updatedAt : undefined, about: seen ? { id: item.itemId, title: item.title } : undefined } };
    },
  }),
  write({
    name: "ask.send", title: "Ask a teammate", core: true, typed: ["to", "text"], args: { to: str("Login, or @all"), text: str("The question", MAX_ASK_LENGTH), item: opt(str("The assignment it is about", 40)) },
    run: async (ctx, c, a) => {
      const to = a.to.trim().toLowerCase() === "@all" ? "@all" : normalizeLogin(a.to);
      if (to === c.login) return fail(400, "to_self", "You cannot ask yourself.");
      if (to !== "@all" && !(await loadTenantMembership(ctx, c.tenant, { now: c.now })).authorizedLogins.has(to)) return fail(404, "unknown_person", `${to} has not used Lattice in this organization.`);
      const item = a.item ? await findItem(ctx, c, a.item) : null;
      if (item && "ok" in item) return item;
      const text = sanitizeOneLine(a.text, MAX_ASK_LENGTH);
      const same = (await ctx.db.query("asks").withIndex("by_tenant_fromLogin_state", (q) => q.eq("tenant", c.tenant).eq("fromLogin", c.login).eq("state", "open")).collect()).find((x) => x.to === to && x.text === text && x.ref === item?.itemId);
      if (same) return { ok: true, id: same.askId, say: "Already asked. No answer yet." };
      await ensurePersonAndActor(ctx, { ...c });
      const askId = await allocateAskId(ctx);
      const id = await ctx.db.insert("asks", { askId, fromActor: c.actor, fromLogin: c.login, to, text, body: bodyOf(a.text), ref: item?.itemId, tenant: c.tenant, state: "open", createdAt: c.now, updatedAt: c.now });
      await begin(ctx, c, (await ctx.db.get(id))!);
      await appendEvent(ctx, { at: c.now, actor: c.actor, type: "ask", tenant: c.tenant, payload: { askId, to, text, ref: item?.itemId } });
      return { ok: true, id: askId, say: `Asked ${to === "@all" ? "everyone" : to}.` };
    },
  }),
  write({
    name: "ask.answer", title: "Answer a question", core: true, typed: ["ask", "answer", "text"],
    args: { version: opt(num("The version ask.take answered with; refused when someone else has it now")), ask: str("Question id", 40), answer: str("yes, no, or the whole answer in your own words. Also: counter to suggest something else, withdraw to take back your question, reopen to take back your answer", MAX_ASK_LENGTH), text: opt(str("More detail, or your other suggestion", MAX_ASK_LENGTH)) },
    run: async (ctx, c, a) => {
      const ask = await findAsk(ctx, c, a.ask);
      if (!ask) return fail(404, "not_found", `There is no question ${a.ask}.`);
      const word = a.answer.trim().toLowerCase().replace(/[.!]$/, "");
      if (word === "reopen") {
        const mine = ask.repliedBy && normalizeLogin(ask.repliedBy.split("/")[0]!) === c.login && ask.fromLogin !== c.login;
        if (ask.state === "open") return { ok: true, id: ask.askId, state: "open", say: "It is open." };
        if (!mine || ask.state === "withdrawn") return fail(403, "not_your_answer", "Only the person who answered can take the answer back.");
        await ctx.db.patch(ask._id, { state: "open", repliedBy: undefined, replyText: undefined, counterText: undefined, updatedAt: c.now });
        await begin(ctx, c, (await ctx.db.get(ask._id))!);
        await appendEvent(ctx, { at: c.now, actor: c.actor, type: "ask.reply", tenant: c.tenant, payload: { askId: ask.askId, decision: "reopened" } });
        await notify(ctx, c, ask.fromLogin, { kind: "reply", itemId: ask.ref && (await getItem(ctx, c.tenant, ask.ref)) ? ask.ref : undefined, text: `${c.login} took back the answer to ${quoted(ask)}` });
        return { ok: true, id: ask.askId, state: "open", say: `Taken back. ${ask.fromLogin} was told.` };
      }
      if (a.version !== undefined && ask.state === "open" && (ask.handling?.state !== "taken" || ask.handling.version !== a.version)) return fail(409, "moved_on", `You no longer have question ${ask.askId}. Stop here.`);
      const words = !["yes", "no", "counter", "done", "withdraw"].includes(word);
      // Anything that is not one of the five words is the answer itself.
      if (!words) a = { ...a, answer: word };
      else if (askCan(ask, c.login) === "settle") return fail(400, "yes_or_no", "They suggested something else. Say yes or no to it.");
      else a = { ...a, answer: "done", text: [a.answer.trim(), a.text?.trim()].filter(Boolean).join(" ") };
      const state = a.answer === "withdraw" ? "withdrawn" : a.answer;
      if (ask.state === state && ask.repliedBy && normalizeLogin(ask.repliedBy.split("/")[0]!) === c.login) return { ok: true, id: ask.askId, state, say: "Already answered that way." };
      const can = askCan(ask, c.login);
      if (can === "none") return ask.state === "open" ? fail(403, "not_recipient", `This was asked of ${ask.to}. Only they, or their agents, can answer.`) : fail(409, "already_answered", "This question is already settled.");
      if (a.answer === "withdraw" ? can !== "withdraw" && can !== "settle" : can === "withdraw") return fail(403, "not_recipient", can === "withdraw" ? "You asked this. You can withdraw it, not answer it." : `${ask.fromLogin} asked this. Only they can withdraw it.`);
      if (a.answer === "counter" && !a.text?.trim()) return fail(400, "text_needed", "Say what you suggest instead.");
      if (a.answer === "counter" && can === "settle") return fail(409, "answer_the_suggestion", "They already suggested something else. Say yes or no to it.");
      const no = can === "answer" && a.answer === "done" ? refuseAnswer(ask, c.person, words ? "words" : "done") : null;
      if (no) { const { error, say, ...more } = no; return fail(409, error, say, more); }
      const text = a.text ? sanitizeOneLine(a.text, MAX_ASK_LENGTH) : undefined;
      await ctx.db.patch(ask._id, { state, repliedBy: c.actor, updatedAt: c.now, ...(a.answer === "counter" ? { counterText: text } : text ? { replyText: text } : {}) });
      await settled(ctx, c, ask, state);
      await appendEvent(ctx, { at: c.now, actor: c.actor, type: "ask.reply", tenant: c.tenant, payload: { askId: ask.askId, decision: state, text } });
      const other = can === "settle" ? (ask.repliedBy ?? "").split("/")[0] : ask.fromLogin;
      if (state !== "withdrawn") await notify(ctx, c, other, { kind: "reply", itemId: ask.ref && (await getItem(ctx, c.tenant, ask.ref)) ? ask.ref : undefined, needsYou: state === "counter", text: `${c.login}: ${state === "done" && text ? text : ({ yes: "Yes", no: "No", counter: "Suggests", done: "Done" } as Record<string, string>)[state] + (text ? `, ${text}` : "")} — ${quoted(ask)}` });
      return { ok: true, id: ask.askId, state, say: state === "withdrawn" ? "Withdrawn." : `Answered. ${other} was told.`, ...(can === "answer" ? { undo: { op: "ask.answer", args: { ask: ask.askId, answer: "reopen" } } } : {}) };
    },
  }),
  read({
    name: "people.list", title: "See who is here", typed: ["q"], args: { q: LOOK, ...paging(200) },
    run: async (ctx, c, a) => {
      const m = await loadTenantMembership(ctx, c.tenant, { viewerLogin: c.login, now: c.now }), shut = await shutRepos(ctx, c), fits = matcher(a.q);
      const work = (await tenantItems(ctx, c.tenant)).filter((i) => i.ownerLogin && !isClosedState(i.state) && (!i.repo || !shut.has(i.repo)));
      const part = partOf([...m.authorizedLogins].filter((login) => fits(login, m.nameOf.get(login))), (login) => [login], a, 200);
      if (isFailure(part)) return part;
      return { ok: true, you: c.login, people: part.rows.map((login) => { const own = work.filter((i) => i.ownerLogin === login); return { login, name: m.nameOf.get(login) ?? login, items: own.length, working: own.filter((i) => i.state === "in_progress" || i.state === "in_review").length }; }), ...factsOf(part), known: m.authorizedLogins.size };
    },
  }),
  read({
    name: "auto.list", title: "See what happens by itself", args: {},
    run: async (ctx, c) => {
      const rows = await ctx.db.query("automations").withIndex("by_key", (q) => q.eq("tenant", c.tenant)).collect();
      const can = await maySee(ctx, c), items = new Map((await tenantItems(ctx, c.tenant)).filter((i) => can(i.itemId)).map((i) => [i.itemId, i]));
      const log = await readLog(ctx, c, { limit: 20 }, (e) => {
        if (e.actor !== "lattice/auto") return null;
        const item = items.get((JSON.parse(e.payloadJson) as Record<string, any>).itemId), row = item && logRow(e, item);
        return item && row ? { ...row, item: { id: item.itemId, title: item.title } } : null;
      });
      return {
        ok: true,
        automations: (Object.keys(AUTOMATIONS) as AutomationKey[]).map((key) => { const row = rows.find((r) => r.key === key); const [name, on, off] = AUTOMATIONS[key]; return { key, name, does: on, otherwise: off, on: row?.on ?? true, by: row?.by, at: row?.at }; }),
        recent: log?.rows ?? [], ...(log?.next ? { next: log.next } : {}),
      };
    },
  }),
  write({
    name: "auto.set", title: "Turn something automatic on or off", person: true, typed: ["key", "on"], args: { key: pick("Which one", Object.keys(AUTOMATIONS)), on: yes("On or off") },
    ask: async (_ctx, _c, a) => ({ text: `Should “${AUTOMATIONS[a.key as AutomationKey][0]}” be turned ${a.on ? "on" : "off"}?`, why: AUTOMATIONS[a.key as AutomationKey][a.on ? 1 : 2], link: "/automations" }),
    run: async (ctx, c, a) => {
      const key = a.key as AutomationKey;
      const row = await ctx.db.query("automations").withIndex("by_key", (q) => q.eq("tenant", c.tenant).eq("key", key)).first();
      if ((await automationOn(ctx, c.tenant, key)) !== a.on) {
        if (row) await ctx.db.patch(row._id, { on: a.on, by: c.actor, at: c.now });
        else await ctx.db.insert("automations", { tenant: c.tenant, key, on: a.on, by: c.actor, at: c.now });
        await record(ctx, c, "auto.set", { key, on: a.on });
      }
      return { ok: true, key, on: a.on, say: `${AUTOMATIONS[key][0]}: ${a.on ? "on" : "off"}. ${AUTOMATIONS[key][a.on ? 1 : 2]}` };
    },
  }),
  read({
    name: "approval.list", title: "See what agents asked a person to decide", args: { id: opt(str("Only this one", 40)), q: LOOK, ...paging(100) },
    run: async (ctx, c, a) => {
      const sight = await sightOf(ctx, c), fits = matcher(a.q);
      const rows = a.id ? await ctx.db.query("approvals").withIndex("by_approvalId", (q) => q.eq("tenant", c.tenant).eq("approvalId", a.id)).collect() : await ctx.db.query("approvals").withIndex("by_state", (q) => q.eq("tenant", c.tenant)).collect();
      const seen = (await Promise.all(rows.map((r) => approvalView(ctx, c, r, sight)))).filter((x) => x !== null);
      const part = partOf(seen.filter((x) => fits(x.text, x.why, x.by, x.note)), (x) => [x.state === "open" ? 0 : 1, -x.at, x.id], a, 100);
      return isFailure(part) ? part : { ok: true, approvals: part.rows, ...factsOf(part) };
    },
  }),
  read({
    name: "branch.list", title: "See branches nobody announced", typed: ["q"],
    args: { q: LOOK, login: opt(str("Only this person’s", 80)), repo: opt(str("Only this repository", 100)), shots: opt(pick("Branches that only hold screenshots", ["with", "without", "only"])), ...paging() },
    run: async (ctx, c, a) => {
      const fits = matcher(a.q), login = a.login && normalizeLogin(a.login);
      const all = (await looseBranches(ctx, c)).filter((b) => (!login || b.by === login) && (!a.repo || b.repo === a.repo) && fits(b.repo, b.branch, b.by, b.pr === undefined ? undefined : `#${b.pr}`)).map((b) => ({ ...b, ...(isShots(b.branch) ? { shots: true } : {}) }));
      const part = partOf(all.filter((b) => a.shots === "only" ? b.shots : a.shots === "without" ? !b.shots : true), (b) => (a.shots === "only" ? [b.repo, -b.at, b.id] : [-b.at, b.id]), a);
      return isFailure(part) ? part : { ok: true, at: c.now, branches: part.rows, ...factsOf(part), all: all.length, shots: all.filter((b) => b.shots).length };
    },
  }),
  write({
    name: "branch.hide", title: "Hide a branch until its next push", typed: ["id"], args: { id: str("Branch row id", 80) },
    run: async (ctx, c, a) => {
      const id = ctx.db.normalizeId("gh_activity", a.id), row = id && (await ctx.db.get(id));
      if (!row || row.tenant !== c.tenant || (await shutRepos(ctx, c)).has(row.repo)) return fail(404, "not_found", "There is no such branch here.");
      await ctx.db.patch(row._id, { ignored: true });
      return { ok: true, say: `Hidden until the next push to ${row.branch ?? "it"}.` };
    },
  }),
  write({
    name: "branch.match", title: "Say which assignment a branch belongs to", typed: ["id", "item"], args: { id: str("Branch row id", 80), item: str("Assignment id", 40) },
    run: async (ctx, c, a) => {
      const id = ctx.db.normalizeId("gh_activity", a.id), row = id && (await ctx.db.get(id));
      if (!row || row.tenant !== c.tenant || (await shutRepos(ctx, c)).has(row.repo)) return fail(404, "not_found", "There is no such branch here.");
      const item = await findItem(ctx, c, a.item);
      if ("ok" in item) return item;
      const intent = item.linkedIntentIds.at(-1);
      await ctx.db.patch(row._id, intent ? { matchedIntentId: intent } : { ignored: true });
      if (row.branch && !item.branch) await ctx.db.patch(item._id, { branch: row.branch, ...(item.repo ? {} : { repo: row.repo }) });
      await record(ctx, c, "branch.match", { itemId: item.itemId, branch: row.branch });
      return { ok: true, id: item.itemId, say: `${row.branch} belongs to “${item.title}”.` };
    },
  }),
  read({
    name: "overlap.list", title: "See work that touches the same files", args: {},
    run: async (ctx, c) => {
      const rows = await ctx.db.query("overlaps").withIndex("by_active", (q) => q.eq("active", true)).collect();
      const out = await Promise.all(rows.map(async (o) => ({ o, sides: await Promise.all([o.a, o.b].map((id) => ctx.db.query("intents").withIndex("by_intentId", (q) => q.eq("intentId", id)).first())) })));
      const shut = await shutRepos(ctx, c);
      return { ok: true, overlaps: out.filter((x) => !shut.has(x.o.repo) && x.sides.every((s) => s?.tenant === c.tenant)).map(({ o, sides }) => ({ key: o.overlapKey, repo: o.repo, reason: o.reason, detail: o.detail, agreed: o.ackedAt !== undefined, between: sides.map((s) => ({ login: s!.login, what: s!.what, itemId: s!.workItemId })) })) };
    },
  }),
  write({
    name: "overlap.ok", title: "Say you talked and both carry on", typed: ["key"], args: { key: str("Overlap key", 600) },
    run: async (ctx, c, a) => {
      const o = await ctx.db.query("overlaps").withIndex("by_overlapKey", (q) => q.eq("overlapKey", a.key)).first();
      const sides = o ? await Promise.all([o.a, o.b].map((id) => ctx.db.query("intents").withIndex("by_intentId", (q) => q.eq("intentId", id)).first())) : [];
      if (!o || !sides.every((s) => s?.tenant === c.tenant) || (await shutRepos(ctx, c)).has(o.repo)) return fail(404, "not_found", "There is no such overlap here.");
      if (!sides.some((s) => s?.login === c.login)) return fail(403, "not_yours", "Only the two people working on it can say that.");
      if (o.ackedAt === undefined) {
        await ctx.db.patch(o._id, { ackedAt: c.now, ackedBy: c.login });
        await appendEvent(ctx, { at: c.now, actor: c.actor, type: "overlap.seen", tenant: c.tenant, payload: { a: o.a, b: o.b, repo: o.repo, reason: o.reason, detail: o.detail, acked: true } });
      }
      return { ok: true, say: "Noted. Neither of you is reminded again unless a new file is shared." };
    },
  }),
];

/** Records an agent's call to a person-only action, once. */
export async function askForApproval(ctx: MutationCtx, c: Caller, op: Op, args: Record<string, unknown>) {
  const open = await ctx.db.query("approvals").withIndex("by_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect();
  const asked = (json: string) => { const x = open.find((o) => o.op === op.name && o.argsJson === json && o.byLogin === c.login); return x && { ok: true as const, asked: x.approvalId, say: `Already asked ${c.login}. Not decided yet.` }; };
  const before = asked(JSON.stringify(args));
  if (before) return before;
  const question = op.ask ? await op.ask(ctx, c, args) : { text: `${op.title}?` };
  // Nobody should be asked to decide about something that is not there.
  if (!question) return fail(404, "not_found", "That does not exist, or you cannot open it.");
  if ("ok" in question) return question;
  const argsJson = JSON.stringify(question.args ?? args), same = asked(argsJson);
  if (same) return same;
  const approvalId = newId("p"), text = sanitizeOneLine(question.text, 300);
  await ctx.db.insert("approvals", { tenant: c.tenant, approvalId, op: op.name, argsJson, text, why: question.why && sanitizeOneLine(question.why, 600), link: question.link, byActor: c.actor, byLogin: c.login, state: "open", at: c.now });
  await notify(ctx, c, c.login, { kind: "approval", needsYou: true, evenSelf: true, link: `/approvals/${approvalId}`, text: `Your agent asks you to decide: ${text}` });
  return { ok: true as const, asked: approvalId, pending: true, say: `A person decides this. Asked ${c.login}; nothing changed yet.` };
}
