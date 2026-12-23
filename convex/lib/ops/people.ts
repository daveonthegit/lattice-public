// Questions, what needs you, automations, approvals and GitHub activity that
// nobody announced.
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { begin, bodyOf, handlingOf, isTheirs, refuseAnswer, settled } from "../asks";
import { exceptionsFor, sightOf, type Sight } from "./guards";
import { AUTOMATIONS, automationOn, getItem, newId, notify, record, tenantItems, type AutomationKey } from "../coord";
import { DAY_MS, MAX_ASK_LENGTH } from "../constants";
import { allocateAskId, appendEvent, ensurePersonAndActor } from "../dbHelpers";
import { isClosedState } from "../projects";
import { normalizeLogin, sanitizeOneLine } from "../sanitize";
import { loadTenantMembership } from "../tenantScope";
import { openPage, shutRepos } from "../access";
import { fail, list, num, opt, pick, read, str, write, yes, type Caller, type Op } from "./types";
import { findItem, maySee, storyOf } from "./work";
import { looseBranches } from "./team";
import { loadWorld, toView } from "./views";

type Ask = Doc<"asks">;
type Can = "answer" | "settle" | "withdraw" | "none";

/** Only the person asked may answer; only the person who asked may settle or withdraw. */
export function askCan(a: Pick<Ask, "state" | "fromLogin" | "to">, login: string): Can {
  if (a.state === "open") return a.fromLogin === login ? "withdraw" : a.to === login || a.to === "@all" ? "answer" : "none";
  return a.state === "counter" && a.fromLogin === login ? "settle" : "none";
}
const askView = (a: Ask, login: string) => ({ id: a.askId, from: a.fromLogin, to: a.to, text: a.text, itemId: a.ref, state: a.state, reply: a.replyText ?? a.counterText, by: a.repliedBy, at: a.createdAt, can: askCan(a, login) });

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
  if (a.op === "ask.clear") {
    if (a.byLogin !== c.login) return null;
    const ask = a.state === "open" ? await findAsk(ctx, c, args.ask) : null;
    if (a.state === "open" && (ask?.state !== "open" || !isTheirs(handlingOf(ask), c.login))) return null;
  }
  if (args.page && !(await openPage(ctx, c, args.page))) return null;
  if ((args.guard && !sight.guard(args.guard)) || (args.exception && !sight.exception(args.exception)) || (args.repo && !sight.repo(args.repo))) return null;
  return { id: a.approvalId, op: a.op, text: a.text, why: a.why, link: a.link, by: a.byLogin, byActor: a.byActor, state: a.state, at: a.at, mine: a.byLogin === c.login, note: a.note, yes: (a.op === "guard.level" && LEVEL_WORD[args.level]) || (a.op === "ask.clear" ? "Let an agent do it" : "Agree") };
}

/** News about a safeguard, a page or a request is closed with the thing it is about. */
async function newsOpen(ctx: QueryCtx, c: Caller, sight: Sight, link?: string): Promise<boolean> {
  const repo = link?.match(/^\/safeguards\/repos\/(.+)/)?.[1];
  if (repo) return sight.repo(repo);
  const [, kind, id] = link?.match(/^\/(safeguards|knowledge\/page|approvals)\/([^/?#]+)/) ?? [];
  if (!kind) return true;
  if (kind === "safeguards") return sight.guard(id);
  if (kind !== "approvals") return !!(await openPage(ctx, c, decodeURIComponent(id)));
  const row = await ctx.db.query("approvals").withIndex("by_approvalId", (q) => q.eq("tenant", c.tenant).eq("approvalId", id)).first();
  return !!row && !!(await approvalView(ctx, c, row, sight));
}

export async function needsYou(ctx: QueryCtx, c: Caller) {
  const [items, asks, mineAsks, requests, open, recent, shut, sight] = await Promise.all([
    tenantItems(ctx, c.tenant),
    ctx.db.query("asks").withIndex("by_tenant_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect(),
    ctx.db.query("asks").withIndex("by_tenant_fromLogin_state", (q) => q.eq("tenant", c.tenant).eq("fromLogin", c.login).eq("state", "counter")).collect(),
    ctx.db.query("coord_requests").withIndex("by_to", (q) => q.eq("tenant", c.tenant).eq("toLogin", c.login).eq("state", "open")).collect(),
    ctx.db.query("approvals").withIndex("by_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect(),
    ctx.db.query("notices").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).order("desc").take(60),
    shutRepos(ctx, c),
    sightOf(ctx, c),
  ]);
  const see = new Map(items.filter((i) => !i.repo || !shut.has(i.repo)).map((i) => [i.itemId, i]));
  const about = (id?: string) => { const i = id ? see.get(id) : undefined; return i && { id: i.itemId, title: i.title }; };
  // News that asked for a decision is over once that decision was made.
  const begun = new Set((await ctx.db.query("guards").withIndex("by_guardId", (q) => q.eq("tenant", c.tenant)).collect()).filter((g) => g.level !== "proposed").map((g) => `/safeguards/${g.guardId}`));
  const over = (n: Doc<"notices">) => n.kind === "guard" && n.needsYou && !!n.link && begun.has(n.link);
  const approvals = (await Promise.all(open.map((a) => approvalView(ctx, c, a, sight)))).filter((a) => a !== null);
  const told = await Promise.all(recent.map((n) => newsOpen(ctx, c, sight, n.link))), notices = recent.filter((_, i) => told[i]);
  // A person's own work that stands still until they do something. An agent hears of it when it asks for work.
  const w = c.person ? await loadWorld(ctx, c) : null;
  const yours = w?.stack.filter((i) => i.ownerLogin === c.login).map((i) => toView(w, i, c.now)).filter((v) => v.next.kind === "connect" || v.next.kind === "silent").map((v) => ({ id: v.id, n: v.n, title: v.title, kind: v.next.kind }));
  return {
    ...(yours?.length ? { yours } : {}),
    exceptions: await exceptionsFor(ctx, c),
    asks: [...mineAsks, ...asks].map((a) => ({ ...askView(a, c.login), about: about(a.ref) })).filter((a) => a.can === "answer" || a.can === "settle"),
    requests: requests.filter((r) => see.has(r.itemId) && (c.person || !r.toActor || r.toActor === c.actor))
      .map((r) => ({ id: r.requestId, kind: r.kind, text: r.text, path: r.path, about: about(r.itemId), from: r.fromLogin, late: r.lateAt !== undefined, at: r.createdAt })),
    offers: [...see.values()].filter((i) => i.offer?.to === c.login && !isClosedState(i.state)).map((i) => ({ id: i.itemId, title: i.title, note: i.offer!.note, from: i.offer!.by, at: i.offer!.at })),
    approvals,
    notices: notices.filter((n) => (!n.itemId || see.has(n.itemId)) && !over(n)).map((n) => ({ id: n._id as string, kind: n.kind, text: n.text, itemId: n.itemId, link: n.link, at: n.at, read: n.readAt !== undefined || (c.person && n.actor === c.actor), by: n.actor })),
  };
}

export const PEOPLE: Op[] = [
  read({
    name: "inbox.list", title: "See what needs you", core: true, args: {},
    run: async (ctx, c) => {
      const n = await needsYou(ctx, c);
      const here = n.asks.length + n.requests.length + n.offers.length + (n.yours?.length ?? 0), decide = n.approvals.filter((a) => a.mine).length + n.exceptions.length;
      return { ok: true, at: c.now, ...n, ...(c.person ? {} : { forPerson: decide, say: `${here ? `${here} ${here === 1 ? "thing waits" : "things wait"} for your answer.` : "Nothing waits for your answer."}${decide ? ` ${decide} more ${decide === 1 ? "is" : "are"} for ${c.login} to decide, on the web page.` : ""}` }), count: here + (c.person ? decide : 0), unread: n.notices.filter((x) => !x.read).length };
    },
  }),
  write({
    name: "inbox.seen", title: "Mark news as read", args: { ids: opt(list("Notice ids; all of them if left out", 80)) },
    run: async (ctx, c, a) => {
      const unread = await ctx.db.query("notices").withIndex("by_unread", (q) => q.eq("tenant", c.tenant).eq("login", c.login).eq("readAt", undefined)).take(500);
      const hit = unread.filter((n) => !a.ids || a.ids.includes(n._id));
      for (const n of hit) await ctx.db.patch(n._id, { readAt: c.now });
      return { ok: true, seen: hit.length, say: hit.length ? `Marked ${hit.length} as read.` : "Nothing new." };
    },
  }),
  write({
    // What an agent hears at the start of a turn: each thing once, never twice.
    name: "inbox.hear", title: "Hear what changed since last time", args: {},
    run: async (ctx, c) => {
      const can = await maySee(ctx, c), sight = await sightOf(ctx, c);
      const fresh = (await ctx.db.query("notices").withIndex("by_unread", (q) => q.eq("tenant", c.tenant).eq("login", c.login).eq("readAt", undefined)).order("desc").take(200)).filter((n) => n.toldAgentAt === undefined && n.actor !== c.actor && (!n.itemId || can(n.itemId)));
      const told = await Promise.all(fresh.map((n) => newsOpen(ctx, c, sight, n.link))), unread = fresh.filter((_, i) => told[i]).reverse().slice(0, 12);
      for (const n of unread) await ctx.db.patch(n._id, { toldAgentAt: c.now });
      const open = (await ctx.db.query("coord_requests").withIndex("by_to", (q) => q.eq("tenant", c.tenant).eq("toLogin", c.login).eq("state", "open")).collect()).filter((r) => (!r.toActor || r.toActor === c.actor) && can(r.itemId));
      return { ok: true, news: unread.map((n) => ({ text: n.text, itemId: n.itemId })), requests: open.map((r) => ({ id: r.requestId, text: r.text, itemId: r.itemId })) };
    },
  }),
  read({
    name: "ask.list", title: "See questions", core: true, args: { closed: opt(yes("Answered in the last 14 days instead of open")) },
    run: async (ctx, c, a) => {
      const states = await Promise.all((a.closed ? ["yes", "no", "done", "withdrawn"] as const : ["open", "counter"] as const).map((s) => ctx.db.query("asks").withIndex("by_tenant_state", (q) => q.eq("tenant", c.tenant).eq("state", s)).collect()));
      const shut = await shutRepos(ctx, c), items = new Map((await tenantItems(ctx, c.tenant)).filter((i) => !i.repo || !shut.has(i.repo)).map((i) => [i.itemId, i.title]));
      const mine = states.flat().filter((q) => (q.to === c.login || q.to === "@all" || q.fromLogin === c.login) && (!a.closed || q.updatedAt > c.now - 14 * DAY_MS)).sort((x, y) => y.updatedAt - x.updatedAt).slice(0, 100);
      return { ok: true, at: c.now, asks: mine.map((q) => ({ ...askView(q, c.login), answeredAt: a.closed ? q.updatedAt : undefined, about: q.ref && items.has(q.ref) ? { id: q.ref, title: items.get(q.ref)! } : undefined })) };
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
        await notify(ctx, c, ask.fromLogin, { kind: "reply", itemId: ask.ref && (await getItem(ctx, c.tenant, ask.ref)) ? ask.ref : undefined, text: `${c.login} took back the answer to “${ask.text}”` });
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
      if (state !== "withdrawn") await notify(ctx, c, other, { kind: "reply", itemId: ask.ref && (await getItem(ctx, c.tenant, ask.ref)) ? ask.ref : undefined, needsYou: state === "counter", text: `${c.login}: ${state === "done" && text ? text : ({ yes: "Yes", no: "No", counter: "Suggests", done: "Done" } as Record<string, string>)[state] + (text ? `, ${text}` : "")} — “${ask.text}”` });
      return { ok: true, id: ask.askId, state, say: state === "withdrawn" ? "Withdrawn." : `Answered. ${other} was told.`, ...(can === "answer" ? { undo: { op: "ask.answer", args: { ask: ask.askId, answer: "reopen" } } } : {}) };
    },
  }),
  read({
    name: "people.list", title: "See who is here", args: {},
    run: async (ctx, c) => {
      const m = await loadTenantMembership(ctx, c.tenant, { viewerLogin: c.login, now: c.now });
      return { ok: true, you: c.login, people: [...m.authorizedLogins].sort().map((login) => ({ login, name: m.nameOf.get(login) ?? login })) };
    },
  }),
  read({
    name: "auto.list", title: "See what happens by itself", args: {},
    run: async (ctx, c) => {
      const rows = await ctx.db.query("automations").withIndex("by_key", (q) => q.eq("tenant", c.tenant)).collect();
      const recent = (await ctx.db.query("events").withIndex("by_tenant_at", (q) => q.eq("tenant", c.tenant)).order("desc").take(400)).filter((e) => e.actor === "lattice/auto");
      const can = await maySee(ctx, c), title = new Map((await tenantItems(ctx, c.tenant)).map((i) => [i.itemId, i.title]));
      return {
        ok: true,
        automations: (Object.keys(AUTOMATIONS) as AutomationKey[]).map((key) => { const row = rows.find((r) => r.key === key); const [name, on, off] = AUTOMATIONS[key]; return { key, name, does: on, otherwise: off, on: row?.on ?? true, by: row?.by, at: row?.at }; }),
        recent: recent.flatMap((e) => {
          const p = JSON.parse(e.payloadJson) as Record<string, any>, text = storyOf(e.type, p);
          return text && p.itemId && can(p.itemId) && title.has(p.itemId) ? [{ at: e.at, text, item: { id: p.itemId as string, title: title.get(p.itemId)! } }] : [];
        }).slice(0, 20),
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
    name: "approval.list", title: "See what agents asked a person to decide", args: { id: opt(str("Only this one", 40)) },
    run: async (ctx, c, a) => {
      const rows = await ctx.db.query("approvals").withIndex("by_state", (q) => q.eq("tenant", c.tenant)).order("desc").take(100), sight = await sightOf(ctx, c);
      return { ok: true, approvals: (await Promise.all(rows.filter((r) => !a.id || r.approvalId === a.id).map((r) => approvalView(ctx, c, r, sight)))).filter((x) => x !== null) };
    },
  }),
  read({
    name: "branch.list", title: "See branches nobody announced", args: {},
    run: async (ctx, c) => {
      return { ok: true, branches: await looseBranches(ctx, c) };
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
  const argsJson = JSON.stringify(args);
  const open = await ctx.db.query("approvals").withIndex("by_state", (q) => q.eq("tenant", c.tenant).eq("state", "open")).collect();
  const same = open.find((x) => x.op === op.name && x.argsJson === argsJson && x.byLogin === c.login);
  if (same) return { ok: true as const, asked: same.approvalId, say: `Already asked ${c.login}. Not decided yet.` };
  const question = op.ask ? await op.ask(ctx, c, args) : { text: `${op.title}?` };
  // Nobody should be asked to decide about something that is not there.
  if (!question) return fail(404, "not_found", "That does not exist, or you cannot open it.");
  const approvalId = newId("p"), text = sanitizeOneLine(question.text, 300);
  await ctx.db.insert("approvals", { tenant: c.tenant, approvalId, op: op.name, argsJson, text, why: question.why && sanitizeOneLine(question.why, 600), link: question.link, byActor: c.actor, byLogin: c.login, state: "open", at: c.now });
  await notify(ctx, c, c.login, { kind: "approval", needsYou: true, evenSelf: true, link: `/approvals/${approvalId}`, text: `Your agent asks you to decide: ${text}` });
  return { ok: true as const, asked: approvalId, pending: true, say: `A person decides this. Asked ${c.login}; nothing changed yet.` };
}
