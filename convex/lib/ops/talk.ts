// Conversations of a project, for people and agents together. Asking, answering
// and agreeing need no assignment. When one turns into work it becomes, or
// joins, exactly one assignment, however many try at the same moment.
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { shutRepos } from "../access";
import { closeTo, getItem, newId, notify, record, tenantItems } from "../coord";
import { createItemCore } from "../../projects";
import { isClosedState } from "../projects";
import { normalizeLogin, sanitizeMultiLine, sanitizeOneLine } from "../sanitize";
import { keptTo, maySeeTalk, noKeeping, personal, reachOf, sameWords, talkFor, type Reach, type Talk } from "../shared";
import { closeness, CLOSE } from "../similar";
import { holdSecrets } from "../vault";
import { factsAbout } from "./fact";
import { factsOf, isFailure, LOOK, matcher, paging, partOf } from "./page";
import { projectOf } from "./roadmap";
import { fail, opt, pick, read, str, write, yes, type Caller, type Failure, type Op } from "./types";
import { loadWorld, toView, type ItemView, type World } from "./views";
import { findItem, openAgain, unknownPerson } from "./work";

const TALK = str("Conversation id, such as t7k2pq", 40);
const MAX_LINE = 4000;
const noTalk = (id: string) => fail(404, "not_found", `There is no conversation ${id}.`);
const linkOf = (t: Pick<Talk, "projectId" | "talkId">) => `/p/${t.projectId}/talk/${t.talkId}`;

// ---- how a conversation reads ----------------------------------------------------------

export interface TalkView {
  id: string; title: string; project: string; by: string; at: number; lastAt: number; lines: number; people: string[]; last?: { by: string; text: string; at: number };
  /** Where it stands: open, waiting for one person, tracked as work, or closed. */ state: "open" | "waits" | "work" | "done" | "closed"; waitsFor?: string; closedBy?: string; closedAt?: number;
  /** The one assignment it belongs to, as it stands now. Absent also when this reader may not open it. */ work?: ItemView; workBy?: string; limited?: string[];
}
const lineOf = (ctx: QueryCtx, tenant: string, lineId: string) => ctx.db.query("talk_lines").withIndex("by_lineId", (q) => q.eq("tenant", tenant).eq("lineId", lineId)).first();
const lastSaid = (ctx: QueryCtx, t: Talk) => ctx.db.query("talk_lines").withIndex("by_talk", (q) => q.eq("tenant", t.tenant).eq("talkId", t.talkId)).order("desc").filter((q) => q.and(q.eq(q.field("kind"), "said"), q.neq(q.field("gone"), true))).first();
async function view(ctx: QueryCtx, c: Caller, w: World, t: Talk): Promise<TalkView> {
  const item = t.itemId ? w.byId.get(t.itemId) : undefined, last = await lastSaid(ctx, t), live = item && item.state !== "dropped";
  return {
    id: t.talkId, title: t.title, project: t.projectId, by: t.by, at: t.at, lastAt: t.lastAt, lines: t.lines, people: t.people, ...(last ? { last: { by: last.by, text: sanitizeOneLine(last.text, 200), at: last.at } } : {}),
    state: t.closedAt ? "closed" : live ? (item.state === "done" ? "done" : "work") : t.waitsFor ? "waits" : "open", ...(t.waitsFor && !t.closedAt ? { waitsFor: t.waitsFor } : {}), ...(t.closedAt ? { closedBy: t.closedBy, closedAt: t.closedAt } : {}),
    ...(live ? { work: toView(w, item, c.now), workBy: t.workBy } : {}), ...(t.repos.length ? { limited: t.repos } : {}),
  };
}
const talksOf = async (ctx: QueryCtx, c: Caller, projectId?: string, reach?: Reach) => {
  const r = reach ?? (await reachOf(ctx, c));
  return (await ctx.db.query("talks").withIndex("by_project", (q) => { const t = q.eq("tenant", c.tenant); return projectId ? t.eq("projectId", projectId) : t; }).collect()).filter((t) => maySeeTalk(t, r));
};
const settled = (t: Talk, w: World) => !!t.closedAt || (!!t.itemId && w.byId.get(t.itemId)?.state === "done");

/** The newest open conversations of a project, for its first page and for an agent that opens it. */
export async function latestTalks(ctx: QueryCtx, c: Caller, w: World, projectId: string, most = 3) {
  const all = (await talksOf(ctx, c, projectId)).filter((t) => !settled(t, w)).sort((a, b) => Number(b.waitsFor === c.login) - Number(a.waitsFor === c.login) || b.lastAt - a.lastAt);
  return { total: all.length, rows: await Promise.all(all.slice(0, most).map((t) => view(ctx, c, w, t))) };
}
/** The conversations an assignment came from. */
export async function talksAbout(ctx: QueryCtx, c: Caller, itemId: string) {
  const r = await reachOf(ctx, c), all = (await ctx.db.query("talks").withIndex("by_item", (q) => q.eq("tenant", c.tenant).eq("itemId", itemId)).collect()).filter((t) => maySeeTalk(t, r));
  return Promise.all(all.sort((a, b) => a.at - b.at).slice(0, 5).map(async (t) => { const last = await lastSaid(ctx, t); return { id: t.talkId, title: t.title, project: t.projectId, by: t.by, at: t.at, lines: t.lines, ...(last ? { last: { by: last.by, text: sanitizeOneLine(last.text, 200), at: last.at } } : {}) }; }));
}
/** Conversations where someone waits for this person. Their agent may answer what it knows. */
export async function waitingTalks(ctx: QueryCtx, c: Caller, reach?: Reach) {
  const r = reach ?? (await reachOf(ctx, c)), all = (await ctx.db.query("talks").withIndex("by_waitsFor", (q) => q.eq("tenant", c.tenant).eq("waitsFor", c.login)).collect()).filter((t) => !t.closedAt && maySeeTalk(t, r));
  return (await Promise.all(all.sort((a, b) => a.lastAt - b.lastAt).map(async (t) => { const asked = t.waitsSince ? await lineOf(ctx, t.tenant, t.waitsSince) : null, last = asked && !asked.gone ? asked : await lastSaid(ctx, t); return last ? [{ id: t.talkId, title: t.title, project: t.projectId, by: last.by, text: last.text, at: last.at }] : []; }))).flat();
}

// ---- saying something --------------------------------------------------------------------

/** Words for everyone on the project. What looks private is not saved anywhere, so an agent has to ask its person first. */
function wordsFrom(c: Caller, raw: string, sure?: boolean): string | Failure {
  const text = sanitizeMultiLine(raw).trim();
  if (!text) return fail(400, "bad_argument", "Say something.");
  if (holdSecrets(text).held) return fail(400, "looks_secret", "It has something in it that looks like a password or a key. Nothing was saved. Say it without that.");
  if (sure && !c.person) return fail(403, "person_only", `Only ${c.login} can say that it may be shared.`);
  const why = personal(text);
  if (why && !sure) return fail(409, "looks_private", c.person ? `${why} Say it only if everyone on this project may know it.` : `${why} Nothing was said or saved. Leave it out, or ask ${c.login} first.`, { why });
  return text;
}
async function add(ctx: MutationCtx, c: Caller, t: Talk, line: { kind: Doc<"talk_lines">["kind"]; text: string; itemId?: string; answers?: string }) {
  const lineId = newId("l", 8);
  await ctx.db.insert("talk_lines", { tenant: c.tenant, talkId: t.talkId, lineId, by: c.actor, at: c.now, ...line });
  return lineId;
}
/** Everyone who took part, except whoever just did something. */
async function tell(ctx: MutationCtx, c: Caller, t: Talk, kind: string, text: string, skip?: (login: string) => boolean) {
  for (const login of t.people) if (!skip?.(login)) await notify(ctx, c, login, { kind, link: linkOf(t), text });
}
async function personFor(ctx: MutationCtx, c: Caller, to: string | undefined, repos: string[]): Promise<string | undefined | Failure> {
  if (!to) return undefined;
  const login = normalizeLogin(to);
  if (login === c.login) return fail(400, "to_self", "Name someone else.");
  const unknown = await unknownPerson(ctx, c, login);
  if (unknown) return unknown;
  if (repos.length) { const shut = await shutRepos(ctx, { tenant: c.tenant, login, now: c.now }); if (repos.some((r) => shut.has(r))) return fail(409, "cannot_read", `${login} may not be able to read this conversation, so it would wait unseen. Name someone who can.`); }
  return login;
}
const titleOf = (text: string) => { const first = text.split("\n").find((l) => l.trim()) ?? text, one = sanitizeOneLine(first.replace(/^[#>*\s-]+/, "")), end = /^.{12,90}?[.?!](?=\s|$)/.exec(one)?.[0] ?? one; return sanitizeOneLine(end.replace(/\.$/, ""), 90); };

// ---- becoming work ------------------------------------------------------------------------

/** Whether everyone who may open work in this repository may read the conversation. */
const inside = (t: Pick<Talk, "repos">, repo?: string) => t.repos.every((r) => r === repo);
/** Ties a conversation to its one assignment and tells whoever took part. */
async function tie(ctx: MutationCtx, c: Caller, t: Talk, item: Doc<"work_items">) {
  await ctx.db.patch(t._id, { itemId: item.itemId, workBy: c.actor, workAt: c.now, lastAt: c.now, people: [...new Set([...t.people, c.login])] });
  await add(ctx, c, t, { kind: "work", text: "", itemId: item.itemId });
  // News that names the work is closed with it, also for someone whose access ends later.
  for (const login of t.people) await notify(ctx, c, login, { kind: "talk", itemId: item.itemId, link: linkOf(t), text: `${c.login} tracks a conversation as work now.` });
  // The history of the work is read by everyone who may open it. It names no conversation that some of them may not.
  if (inside(t, item.repo)) await record(ctx, c, "talk.work", { talkId: t.talkId, itemId: item.itemId });
}

export const TALK_OPS: Op[] = [
  write({
    name: "talk.start", title: "Start a conversation about a project", core: true, typed: ["project", "text"],
    args: {
      project: str("Project id", 80), text: str("What you want to say or ask. Only what the project needs; nothing about people, and nothing your person told you in confidence", MAX_LINE), title: opt(str("A short name for it", 90)),
      to: opt(str("Who should answer. It waits for them, and their agent may answer what it knows", 80)), item: opt(str("Assignment it is about", 40)), repo: opt(str("Only for people who may open this repository", 100)), sure: opt(yes("For a person: say it although it looks personal")),
    },
    run: async (ctx, c, a) => {
      const p = await projectOf(ctx, c, a.project);
      if (!p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const text = wordsFrom(c, a.title ? `${a.title}\n${a.text}` : a.text, a.sure);
      if (typeof text !== "string") return text;
      const said = sanitizeMultiLine(a.text).trim(), kept = a.repo ? await keptTo(ctx, c, a.repo) : undefined;
      if (kept === null) return fail(404, "not_found", noKeeping(a.repo));
      const item = a.item ? await findItem(ctx, c, a.item) : null;
      if (item && "ok" in item) return item;
      if (item && item.projectId !== p.projectId) return fail(409, "other_project", `“${item.title}” belongs to ${item.projectId}.`);
      const title = a.title ? sanitizeOneLine(a.title, 90) : titleOf(said), open = (await talksOf(ctx, c, p.projectId)).filter((t) => !t.closedAt);
      const same = open.find((t) => t.login === c.login && sameWords(t.title, title) && c.now - t.at < 86_400_000);
      if (same) return { ok: true, id: same.talkId, again: true, say: `You began “${same.title}” already. Go on there.`, choices: [`talk.say ${same.talkId} "…"`] };
      // What is said about work that not everybody may open stays with those who may.
      const talkId = newId("t", 6), repos = [...new Set([kept, item?.repo].filter((r): r is string => !!r))], to = await personFor(ctx, c, a.to, repos);
      if (to && typeof to !== "string") return to;
      const id = await ctx.db.insert("talks", { tenant: c.tenant, talkId, projectId: p.projectId, title, login: c.login, by: c.actor, at: c.now, lastAt: c.now, lines: 1, people: [...new Set([c.login, ...(to ? [to] : [])])], repos, ...(to ? { waitsFor: to } : {}) });
      const t = (await ctx.db.get(id))!;
      const first = await add(ctx, c, t, { kind: "said", text: said });
      if (to) await ctx.db.patch(id, { waitsSince: first });
      if (item) await tie(ctx, c, t, item);
      if (to) await notify(ctx, c, to, { kind: "talk_you", needsYou: true, link: linkOf(t), text: `${c.login} asks you in a conversation.` });
      await record(ctx, c, "talk.start", { talkId, projectId: p.projectId });
      const near = open.filter((x) => closeness({ title: x.title, labels: [] }, { title, labels: [] }) >= CLOSE).slice(0, 3).map((x) => ({ id: x.talkId, title: x.title }));
      return { ok: true, id: talkId, project: p.projectId, ...(near.length ? { near } : {}), say: `Started.${to ? ` It waits for ${to}.` : ""}${near.length ? ` “${near[0]!.title}” (${near[0]!.id}) is close to it.` : ""}` };
    },
  }),
  write({
    name: "talk.say", title: "Say something in a conversation", core: true, typed: ["talk", "text"], args: { talk: TALK, text: str("What you want to say. Only what the project needs", MAX_LINE), to: opt(str("Who should answer next", 80)), sure: opt(yes("For a person: say it although it looks personal")) },
    run: async (ctx, c, a) => {
      const t = await talkFor(ctx, c, a.talk);
      if (!t) return noTalk(a.talk);
      if (t.closedAt) return fail(409, "closed", `“${t.title}” is closed. Open it again to go on.`, { choices: [`talk.reopen ${t.talkId}`] });
      const text = wordsFrom(c, a.text, a.sure);
      if (typeof text !== "string") return text;
      const to = await personFor(ctx, c, a.to, t.repos);
      if (to && typeof to !== "string") return to;
      const answered = t.waitsFor === c.login, lineId = await add(ctx, c, t, { kind: "said", text, ...(answered && !to && t.waitsSince ? { answers: t.waitsSince } : {}) });
      await ctx.db.patch(t._id, { lastAt: c.now, lines: t.lines + 1, ...(to ? { waitsFor: to, waitsSince: lineId } : answered ? { waitsFor: undefined, waitsSince: undefined } : {}), people: [...new Set([...t.people, c.login, ...(to ? [to] : [])])] });
      if (to) await notify(ctx, c, to, { kind: "talk_you", needsYou: true, link: linkOf(t), text: `${c.login} asks you in a conversation.` });
      await tell(ctx, c, t, "talk", `${c.login} ${answered ? "answered" : "wrote"} in a conversation.`, (login) => login === to);
      return { ok: true, id: t.talkId, line: lineId, say: to ? `Said. It waits for ${to}.` : "Said.", undo: { op: "talk.unsay", args: { line: lineId } } };
    },
  }),
  write({
    name: "talk.unsay", title: "Take back something you said", typed: ["line"], args: { line: str("Line id", 40) },
    run: async (ctx, c, a) => {
      const line = await lineOf(ctx, c.tenant, a.line), t = line && line.kind === "said" ? await talkFor(ctx, c, line.talkId) : null;
      if (!line || !t) return fail(404, "not_found", `There is no line ${a.line}.`);
      if (normalizeLogin(line.by.split("/")[0]!) !== c.login) return fail(403, "not_yours", "Only whoever said it can take it back.");
      if (line.gone) return { ok: true, id: t.talkId, say: "It is gone already." };
      const first = await ctx.db.query("talk_lines").withIndex("by_talk", (q) => q.eq("tenant", c.tenant).eq("talkId", t.talkId)).first();
      await ctx.db.patch(line._id, { gone: true, text: "" });
      // The name of a conversation is often its first sentence. Taken back means everywhere.
      await ctx.db.patch(t._id, { lines: Math.max(0, t.lines - 1), ...(first?._id === line._id ? { title: "Taken back" } : {}),
        // Without the answer the question waits again, and without the question nobody has to answer.
        ...(line.answers && !t.waitsFor && !t.closedAt ? { waitsFor: c.login, waitsSince: line.answers } : t.waitsSince === line.lineId ? { waitsFor: undefined, waitsSince: undefined } : {}) });
      return { ok: true, id: t.talkId, say: "Taken back. The words are gone." };
    },
  }),
  read({
    name: "talk.list", title: "See the conversations", core: true, typed: ["project"], args: { project: opt(str("Project id; left out, those of every project", 80)), q: LOOK, show: opt(pick("Which ones; open if left out", ["open", "work", "closed", "all"])), ...paging(30) },
    run: async (ctx, c, a) => {
      const p = a.project ? await projectOf(ctx, c, a.project) : null;
      if (a.project && !p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const [w, all] = await Promise.all([loadWorld(ctx, c), talksOf(ctx, c, p?.projectId)]), fits = matcher(a.q), show = a.show ?? "open";
      const live = (t: Talk) => !!t.itemId && !["dropped", undefined].includes(w.byId.get(t.itemId)?.state);
      const kinds = { open: (t: Talk) => !settled(t, w), work: (t: Talk) => live(t), closed: (t: Talk) => settled(t, w), all: () => true };
      const hits = all.filter((t) => fits(t.title, t.by, ...t.people, t.itemId && w.byId.get(t.itemId)?.title));
      const part = partOf(hits.filter(kinds[show as keyof typeof kinds]), (t) => [t.waitsFor === c.login && !t.closedAt ? 0 : 1, -t.lastAt, t.talkId], a, 30);
      return isFailure(part) ? part : { ok: true, at: c.now, talks: await Promise.all(part.rows.map((t) => view(ctx, c, w, t))), counts: { open: hits.filter(kinds.open).length, closed: hits.filter(kinds.closed).length, all: hits.length }, ...factsOf(part) };
    },
  }),
  read({
    name: "talk.show", title: "Read a conversation", core: true, typed: ["talk"], args: { talk: TALK, ...paging(100) },
    run: async (ctx, c, a) => {
      const t = await talkFor(ctx, c, a.talk);
      if (!t) return noTalk(a.talk);
      const w = await loadWorld(ctx, c), all = (await ctx.db.query("talk_lines").withIndex("by_talk", (q) => q.eq("tenant", c.tenant).eq("talkId", t.talkId)).collect())
        // That it became work is only told to someone who may open that work.
        .filter((l) => l.kind === "said" || !l.itemId || w.byId.has(l.itemId));
      // The newest part comes first; what was said before it is asked for.
      const part = partOf(all, (l) => [-l.at, -l._creationTime, l.lineId], a, 100);
      if (isFailure(part)) return part;
      const facts = (await factsAbout(ctx, c, t.projectId, { title: "", id: "", talks: [t.talkId] }, 5)).filter((f) => f.sources.some((s) => s.id === t.talkId));
      return { ok: true, at: c.now, talk: await view(ctx, c, w, t), lines: part.rows.map((l) => ({ id: l.lineId, kind: l.kind, by: l.by, text: l.text, at: l.at, ...(l.gone ? { gone: true } : {}), ...(l.itemId ? { item: { id: l.itemId, title: w.byId.get(l.itemId)!.title } } : {}), mine: l.by.split("/")[0] === c.login })), facts, ...factsOf(part) };
    },
  }),
  write({
    name: "talk.work", title: "Turn a conversation into work, or join it to work there is", core: true, typed: ["talk", "title"],
    args: { talk: TALK, title: opt(str("What should exist when it is done", 160)), join: opt(str("An assignment there is already", 40)), fresh: opt(yes("It is different from similar work")), brief: opt(str("What done looks like", 4000)), repo: opt(str("Repository name", 100)), milestone: opt(str("Milestone id", 80)) },
    run: async (ctx, c, a) => {
      const t = await talkFor(ctx, c, a.talk);
      if (!t) return noTalk(a.talk);
      const w = await loadWorld(ctx, c), now = t.itemId ? await getItem(ctx, c.tenant, t.itemId) : null;
      if (now && now.state !== "dropped") {
        const seen = w.byId.get(now.itemId);
        if (!seen) return fail(409, "has_work", `This conversation is tracked as work that you cannot open. Ask ${t.workBy?.split("/")[0] ?? "whoever began it"}.`);
        if (a.join && a.join !== now.itemId) return fail(409, "has_work", `It belongs to “${seen.title}” already. Take it apart from that first.`, { id: now.itemId, choices: [`talk.apart ${t.talkId}`] });
        // Whoever comes second gets the same assignment, never another one.
        return { ok: true, id: now.itemId, talk: t.talkId, again: true, work: toView(w, seen, c.now), say: `It is “${seen.title}” already${seen.ownerLogin ? `, with ${seen.ownerLogin}` : ", and nobody has it"}.` };
      }
      if (t.closedAt) return fail(409, "closed", `“${t.title}” is closed. Open it again first.`, { choices: [`talk.reopen ${t.talkId}`] });
      // Work made from this conversation and dropped since is opened again. A second one would be left when someone opens the first.
      const ref = `talk:${t.talkId}`, made = a.join ? undefined : now?.externalRef === ref ? now : (await tenantItems(ctx, c.tenant)).find((i) => i.externalRef === ref && i.state === "dropped");
      if (made) {
        if (!w.byId.has(made.itemId)) return fail(409, "has_work", "This conversation was tracked as work that you cannot open.");
        const title = a.title ? sanitizeOneLine(a.title, 160) : made.title;
        if (holdSecrets(`${title}\n${a.brief ?? ""}`).held) return fail(400, "looks_secret", "It has something in it that looks like a password or a key. Say it without that.");
        await openAgain(ctx, c, made, "The conversation goes on");
        await ctx.db.patch(made._id, { title, ...(a.brief ? { description: sanitizeMultiLine(a.brief).trim() } : {}) });
        if (made === now) await add(ctx, c, t, { kind: "work", text: "", itemId: made.itemId }); else await tie(ctx, c, t, made);
        const seen = await loadWorld(ctx, c);
        return { ok: true, id: made.itemId, talk: t.talkId, work: toView(seen, seen.byId.get(made.itemId)!, c.now), say: `“${title}” was dropped. It is open again, and nobody has it yet.`, choices: [`item.start ${made.itemId}`], undo: { op: "item.drop", args: { id: made.itemId, why: "Opened again by mistake" } } };
      }
      const join = async (item: Doc<"work_items">, say: string) => { await tie(ctx, c, t, item); return { ok: true as const, id: item.itemId, talk: t.talkId, joined: true, work: toView(await loadWorld(ctx, c), item, c.now), say, undo: { op: "talk.apart", args: { talk: t.talkId } } }; };
      if (a.join) {
        const item = await findItem(ctx, c, a.join);
        if ("ok" in item) return item;
        if (item.projectId !== t.projectId) return fail(409, "other_project", `“${item.title}” belongs to ${item.projectId}, and this conversation to ${t.projectId}.`);
        if (isClosedState(item.state)) return fail(409, "already_closed", `“${item.title}” is already ${item.state === "done" ? "done" : "dropped"}.`);
        return join(item, `Joined to “${item.title}”.`);
      }
      // A question is no plan. Whoever adds it says what will be there.
      if (!a.title && t.title.endsWith("?")) return fail(400, "needs_title", `“${t.title}” is a question. Say what should exist when it is done.`, { choices: [`talk.work ${t.talkId} "…"`] });
      const title = sanitizeOneLine(a.title ?? t.title, 160), repo = a.repo ?? t.repos[0];
      if (holdSecrets(`${title}\n${a.brief ?? ""}`).held) return fail(400, "looks_secret", "It has something in it that looks like a password or a key. Say it without that.");
      // Work anyone can read must not carry what only some may read.
      if (!inside(t, repo)) return fail(409, "limited", t.repos.length > 1 ? `Only people who may open all of ${t.repos.join(" and ")} can read this conversation, and work belongs to one repository. Add the work in words that everyone there may read, then join it.` : `Only people who may open ${t.repos[0]} can read this conversation. Its work has to belong there too.`);
      const like = closeTo({ itemId: "", title, repo, labels: [] } as unknown as Doc<"work_items">, (await tenantItems(ctx, c.tenant)).filter((i) => i.projectId === t.projectId && w.byId.has(i.itemId)));
      if (like.length && !a.fresh) {
        const same = like.find((x) => sameWords(x.item.title, title));
        if (same) return join(same.item, `“${same.item.title}” was in the plan already. This conversation belongs to it now.`);
        return fail(409, "looks_like", `It looks like “${like[0]!.item.title}”, which is in the plan already. Join that, or say that yours is different.`, { similar: like.slice(0, 3).map((x) => ({ id: x.item.itemId, title: x.item.title, owner: x.item.ownerLogin, state: x.item.state })), choices: [`talk.work ${t.talkId} --join ${like[0]!.item.itemId}`, `talk.work ${t.talkId} --fresh`] });
      }
      const r = await createItemCore(ctx, { ...c, projectId: t.projectId, title, description: sanitizeMultiLine(a.brief ?? "").trim() || undefined, repo, milestoneId: a.milestone, state: "ready", externalRef: ref });
      if (!r.ok) return fail(r.status, r.error, `It could not be added (${r.error.replace(/_/g, " ")}).`);
      const item = (await getItem(ctx, c.tenant, r.item.itemId))!;
      if (like.length) await ctx.db.patch(item._id, { distinctFrom: like.map((x) => x.item.itemId) });
      await tie(ctx, c, t, item);
      const seen = await loadWorld(ctx, c);
      return { ok: true, id: item.itemId, talk: t.talkId, work: toView(seen, seen.byId.get(item.itemId)!, c.now), say: `“${title}” is in the plan. Nobody has it yet.`, choices: [`item.start ${item.itemId}`], undo: { op: "item.drop", args: { id: item.itemId, why: "Added by mistake" } } };
    },
  }),
  write({
    name: "talk.apart", title: "Take a conversation apart from its work", typed: ["talk"], args: { talk: TALK },
    run: async (ctx, c, a) => {
      const t = await talkFor(ctx, c, a.talk);
      if (!t) return noTalk(a.talk);
      const item = t.itemId ? (await loadWorld(ctx, c)).byId.get(t.itemId) : undefined;
      if (!item) return fail(409, "no_work", "It belongs to no work that you can open.");
      await ctx.db.patch(t._id, { itemId: undefined, workBy: undefined, workAt: undefined, lastAt: c.now });
      await add(ctx, c, t, { kind: "apart", text: "", itemId: item.itemId });
      return { ok: true, id: t.talkId, say: `“${item.title}” stays in the plan, on its own.`, ...(isClosedState(item.state) ? {} : { undo: { op: "talk.work", args: { talk: t.talkId, join: item.itemId } } }) };
    },
  }),
  write({
    name: "talk.close", title: "Close a conversation", typed: ["talk", "outcome"], args: { talk: TALK, outcome: opt(str("What came of it, in a sentence", 280)), sure: opt(yes("For a person: say it although it looks personal")) },
    run: async (ctx, c, a) => {
      const t = await talkFor(ctx, c, a.talk);
      if (!t) return noTalk(a.talk);
      if (t.closedAt) return { ok: true, id: t.talkId, say: "It is closed already." };
      const outcome = a.outcome?.trim() ? wordsFrom(c, a.outcome, a.sure) : "";
      if (typeof outcome !== "string") return outcome;
      await ctx.db.patch(t._id, { closedAt: c.now, closedBy: c.actor, lastAt: c.now, waitsFor: undefined, waitsSince: undefined });
      await add(ctx, c, t, { kind: "closed", text: sanitizeOneLine(outcome, 280) });
      await tell(ctx, c, t, "talk", `${c.login} closed a conversation.`);
      return { ok: true, id: t.talkId, say: "Closed. Everything said in it is kept.", undo: { op: "talk.reopen", args: { talk: t.talkId } } };
    },
  }),
  write({
    name: "talk.reopen", title: "Open a conversation again", typed: ["talk"], args: { talk: TALK },
    run: async (ctx, c, a) => {
      const t = await talkFor(ctx, c, a.talk);
      if (!t) return noTalk(a.talk);
      if (!t.closedAt) return { ok: true, id: t.talkId, say: "It is open." };
      await ctx.db.patch(t._id, { closedAt: undefined, closedBy: undefined, lastAt: c.now });
      await add(ctx, c, t, { kind: "opened", text: "" });
      return { ok: true, id: t.talkId, say: "Open again." };
    },
  }),
];
