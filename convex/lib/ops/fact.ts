// What the team knows, one sentence at a time, each with where it comes from.
// Agents share only what the work needs. What they are unsure about, or what
// looks personal, waits for their person and is seen by nobody else. Two answers
// about one thing are both kept until someone says which one holds. An agent may
// say it too, with its reason; the people concerned hear of it and can open it again.
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { agentOf, getItem, newId, notify, record } from "../coord";
import { pagesFor } from "../access";
import { DAY_MS } from "../constants";
import { sanitizeOneLine } from "../sanitize";
import { covers, disputesIn, factFor, factsFor, keptTo, maySeeFact, maySeeTalk, noKeeping, pagesUnder, personal, plainlyDiffers, rank, reachOf, sameWords, sharedFor, STANDS, standingOf, talkFor, type Fact, type Reach } from "../shared";
import { coverage, words } from "../similar";
import { holdSecrets } from "../vault";
import { factsOf, inOrder, isFailure, LOOK, matcher, paging, partOf } from "./page";
import { projectOf } from "./roadmap";
import { fail, list, opt, pick, read, str, write, yes, type Caller, type Failure, type Op } from "./types";
import { findItem } from "./work";

const FACT = str("Fact id, such as f7k2pq", 40);
const noFact = (id: string) => fail(404, "not_found", `There is no fact ${id}.`);
const linkOf = (f: Pick<Fact, "projectId" | "factId">) => `${f.projectId ? `/p/${f.projectId}/knowledge` : "/knowledge/facts"}?fact=${f.factId}`;

// ---- how a fact reads --------------------------------------------------------------

export interface FactView {
  id: string; text: string; about: string; scope: "project" | "org"; project?: string; standing: string; says: string; why?: string;
  by: string; at: number; also: string[]; mine: boolean; checkedBy?: string; checkedAt?: number; /** Why it was chosen or confirmed. */ checkedWhy?: string; until?: number;
  sources: Array<{ kind: "page" | "link" | "item" | "talk"; id: string; title: string; repo?: string; url?: string; project?: string }>;
  /** Other answers this reader may see. */ rivals?: string[]; replacedBy?: string;
}
/** Everything needed to say how facts stand, read once for all of them. */
export async function viewer(ctx: QueryCtx, c: Caller) {
  const reach = await reachOf(ctx, c), all = await factsFor(ctx, c, reach), pages = await pagesUnder(ctx, c, all, reach), known = new Set(all.map((f) => f.factId));
  const groups = disputesIn(all), disputed = new Set(groups.flat().map((f) => f.factId));
  const view = async (f: Fact): Promise<FactView> => {
    const { standing, why } = standingOf(f, pages, c.now, disputed.has(f.factId)), rivals = f.state === "shared" ? f.rivals.filter((id) => known.has(id)) : [];
    const sources = (await Promise.all(f.sources.map(async (s): Promise<FactView["sources"]> => {
      if (s.kind === "page") return [{ kind: s.kind, id: s.ref, title: pages.get(s.ref)?.title ?? s.title, ...(pages.get(s.ref)?.repo ? { repo: pages.get(s.ref)!.repo } : {}) }];
      if (s.kind === "link") return [{ kind: s.kind, id: s.ref, title: s.title, url: s.ref }];
      // Work and conversations keep their own rules: what this reader may no longer open is not named here either.
      if (s.kind === "item") { const i = await getItem(ctx, c.tenant, s.ref); return i && !(i.repo && reach.shut.has(i.repo)) ? [{ kind: s.kind, id: s.ref, title: i.title, project: i.projectId }] : []; }
      const t = await ctx.db.query("talks").withIndex("by_talkId", (q) => q.eq("tenant", c.tenant).eq("talkId", s.ref)).first();
      return t && maySeeTalk(t, reach) ? [{ kind: s.kind, id: s.ref, title: t.title, project: t.projectId }] : [];
    }))).flat();
    return {
      id: f.factId, text: f.text, about: f.about, scope: f.projectId ? "project" : "org", ...(f.projectId ? { project: f.projectId } : {}), standing, says: STANDS[standing], ...(why ? { why } : {}),
      by: f.by, at: f.at, also: f.also.map((x) => x.by), mine: f.login === c.login, ...(f.checkedBy ? { checkedBy: f.checkedBy, checkedAt: f.checkedAt, ...(f.checkedWhy ? { checkedWhy: f.checkedWhy } : {}) } : {}), ...(f.until ? { until: f.until } : {}),
      sources, ...(rivals.length ? { rivals } : {}), ...(f.replacedBy && (await factFor(ctx, c, f.replacedBy, reach)) ? { replacedBy: f.replacedBy } : {}),
    };
  };
  return { all, groups, pages, reach, view, best: (g: Fact[]) => rank(g, pages, c.now) };
}
const inScope = (f: Fact, projectId?: string) => !f.projectId || f.projectId === projectId;
const wordsOf = (f: Fact) => [f.text, f.about, f.projectId, f.by, ...f.sources.map((s) => s.title)];

/** Two or more answers, the one to act on first. */
async function disputeViews(v: Awaited<ReturnType<typeof viewer>>, keep: (g: Fact[]) => boolean) {
  return Promise.all(v.groups.filter(keep).map((g) => ({ g, ...v.best(g) })).sort((a, b) => Math.max(...b.g.map((f) => f.at)) - Math.max(...a.g.map((f) => f.at)))
    .map(async ({ order, because }) => ({ id: order[0]!.factId, about: order[0]!.about, because, facts: await Promise.all(order.map(v.view)) })));
}

/** The few facts that matter to one project or one assignment, and which of two answers to act on. */
export async function factsAbout(ctx: QueryCtx, c: Caller, projectId: string, about?: { title: string; id: string; talks: string[] }, most = 6, seen?: Awaited<ReturnType<typeof viewer>>): Promise<Array<FactView & { use?: false; because?: string }>> {
  const v = seen ?? (await viewer(ctx, c)), want = words(about?.title ?? "");
  const fits = (f: Fact) => (!about ? 1 : f.sources.some((s) => (s.kind === "item" && s.ref === about.id) || (s.kind === "talk" && about.talks.includes(s.ref))) ? 2 : coverage(want, words(`${f.about} ${f.text}`)));
  const hits = v.all.filter((f) => inScope(f, projectId)).map((f) => ({ f, s: fits(f) + (f.projectId ? 0.1 : 0) })).filter((x) => x.s >= 0.34).sort((a, b) => b.s - a.s || b.f.at - a.f.at).slice(0, most).map((x) => x.f);
  const out: Array<FactView & { use?: false; because?: string }> = [], done = new Set<string>();
  for (const f of hits) {
    if (done.has(f.factId)) continue;
    const g = v.groups.find((x) => x.includes(f)), { order, because } = g ? v.best(g) : { order: [f], because: "" };
    for (const [n, x] of order.entries()) { done.add(x.factId); out.push({ ...(await v.view(x)), ...(g ? (n ? { use: false as const } : { because }) : {}) }); }
  }
  return out;
}

/** Facts that answer a question, best first. */
export async function factsAnswering(ctx: QueryCtx, c: Caller, q: string, projectId?: string, most = 4): Promise<FactView[]> {
  const v = await viewer(ctx, c), want = words(q);
  const hits = v.all.filter((f) => !projectId || inScope(f, projectId)).map((f) => ({ f, s: coverage(want, words(`${f.about} ${f.text}`)) })).filter((x) => x.s >= 0.5).sort((a, b) => b.s - a.s || b.f.at - a.f.at).slice(0, most).map((x) => x.f);
  // One of two answers is never given without the other.
  return Promise.all([...new Set(hits.flatMap((f) => { const g = v.groups.find((x) => x.includes(f)); return g ? v.best(g).order : [f]; }))].map(v.view));
}

/** What an agent was unsure about, for the one person who decides. */
export async function heldFor(ctx: QueryCtx, c: Caller, reach?: Reach) {
  const r = reach ?? (await reachOf(ctx, c));
  return (await ctx.db.query("facts").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).collect()).filter((f) => f.state === "held" && maySeeFact(f, r))
    .sort((a, b) => b.at - a.at).map((f) => ({ id: f.factId, text: f.text, about: f.about, project: f.projectId, why: f.heldWhy, by: f.by, at: f.at }));
}

// ---- sharing ------------------------------------------------------------------------

/** Makes it known to the team, beside whatever says something else about the same thing. `kept` are disagreements it takes over: they end when someone settles them. */
async function publish(ctx: MutationCtx, c: Caller, f: Fact, against: string[], adds: boolean, kept: string[] = []): Promise<Fact[]> {
  await ctx.db.patch(f._id, { state: "shared", heldWhy: undefined, at: c.now });
  // Only what the writer may see is compared. Telling them that something closed disagrees would already be telling.
  const others = (await factsFor(ctx, c)).filter((x) => x.factId !== f.factId && (!x.projectId || !f.projectId || x.projectId === f.projectId));
  const rivals = others.filter((x) => against.includes(x.factId) || kept.includes(x.factId) || (!adds && plainlyDiffers(x, f)));
  // One that this writer may not see goes on standing against it. They are not told, and the other side still sees both.
  const unseen = (await Promise.all(kept.filter((id) => id !== f.factId && !rivals.some((x) => x.factId === id)).map((id) => ctx.db.query("facts").withIndex("by_factId", (q) => q.eq("tenant", c.tenant).eq("factId", id)).first()))).filter((x): x is Fact => !!x && (x.state === "shared" || x.state === "replaced"));
  for (const x of unseen) if (!x.rivals.includes(f.factId)) await ctx.db.patch(x._id, { rivals: [...x.rivals, f.factId] });
  await ctx.db.patch(f._id, { rivals: [...rivals, ...unseen].map((x) => x.factId) });
  for (const x of rivals) {
    await ctx.db.patch(x._id, { rivals: [...new Set([...x.rivals, f.factId])], beside: x.beside.filter((id) => id !== f.factId) });
    await notify(ctx, c, x.login, { kind: "dispute", link: linkOf(f), text: `${c.login} shared another answer about “${x.about}”. Both are kept until someone decides.` });
  }
  await record(ctx, c, "fact.share", { factId: f.factId, projectId: f.projectId });
  return rivals;
}
/** What an agent decided is told to its person too, and to everyone whose words or decision it changed: they can reverse it. */
async function tellDecided(ctx: MutationCtx, c: Caller, f: Fact, kind: string, text: string, logins: Array<string | undefined>) {
  for (const login of new Set([...logins.map((x) => x?.split("/")[0]), ...(c.person ? [] : [c.login])])) await notify(ctx, c, login, { kind, link: linkOf(f), text, evenSelf: !c.person });
}
/** A reason that everyone who may read the fact can read. */
function reason(c: Caller, raw: string | undefined, needed: boolean): string | undefined | Failure {
  const why = raw ? sanitizeOneLine(raw, 200) : "";
  if (!why) return needed && !c.person ? fail(400, "needs_why", "Say why with --why. The people concerned read it, and can reverse this.") : undefined;
  if (holdSecrets(why).held) return fail(400, "looks_secret", "The reason has something in it that looks like a password or a key.");
  const hint = personal(why);
  return hint ? fail(409, "looks_private", `${hint} Give a reason everyone here may read.`) : why;
}
const nameOf = (c: Caller) => (c.person ? c.login : `${c.login}’s ${agentOf(c.actor) ?? "agent"}`);
const hand = (c: Caller) => (c.person ? c.login : c.actor);
/** Takes a fact out of every disagreement. What it had replaced holds again, with the disagreements it had, or belongs to what replaced this one. */
async function withdraw(ctx: MutationCtx, c: Caller, f: Fact) {
  const after = (await ctx.db.get(f._id))?.replacedBy;
  for (const x of await ctx.db.query("facts").withIndex("by_state", (q) => q.eq("tenant", c.tenant)).collect()) {
    const back = x.state === "replaced" && x.replacedBy === f.factId;
    if (back || x.rivals.includes(f.factId) || x.beside.includes(f.factId)) await ctx.db.patch(x._id, { rivals: x.rivals.filter((id) => id !== f.factId), beside: x.beside.filter((id) => id !== f.factId), ...(back ? { state: after ? ("replaced" as const) : ("shared" as const), replacedBy: after } : {}) });
  }
}

/** Where it comes from, and with that who may read it: nobody who may not open every source. */
async function sourcesFrom(ctx: MutationCtx, c: Caller, a: Record<string, any>): Promise<Failure | { sources: Fact["sources"]; citeRepos: string[]; repos: string[] }> {
  const sources: Fact["sources"] = [], cite = new Set<string>(), repos = new Set<string>();
  const { pages } = a.pages?.length ? await pagesFor(ctx, c) : { pages: [] };
  for (const id of new Set((a.pages ?? []) as string[])) {
    const p = pages.find((x) => x.pageId === id);
    if (!p) return fail(404, "not_found", `There is no page ${id} that you can open.`);
    sources.push({ kind: "page", ref: id, title: p.title, sha: p.sha });
    for (const r of [p.repo, ...p.citeRepos]) if (r) cite.add(r);
  }
  for (const raw of new Set((a.links ?? []) as string[])) {
    let url: URL; try { url = new URL(raw); } catch { return fail(400, "bad_link", `“${sanitizeOneLine(raw, 80)}” is not a link.`); }
    if (url.protocol !== "https:" || url.username || url.password) return fail(400, "bad_link", "A link has to begin with https:// and carry no password.");
    if (holdSecrets(raw).held) return fail(400, "looks_secret", "The link has something in it that looks like a password or a key. Nothing was saved.");
    // What follows a question mark is often a key. Where it leads is enough.
    url.search = ""; sources.push({ kind: "link", ref: url.href.slice(0, 500), title: `${url.host}${url.pathname === "/" ? "" : url.pathname}`.slice(0, 120) });
  }
  if (a.item) {
    const item = await findItem(ctx, c, a.item);
    if ("ok" in item) return item;
    sources.push({ kind: "item", ref: item.itemId, title: "" });
    if (item.repo) repos.add(item.repo);
  }
  if (a.talk) {
    const t = await talkFor(ctx, c, a.talk);
    if (!t) return fail(404, "not_found", `There is no conversation ${a.talk}.`);
    sources.push({ kind: "talk", ref: t.talkId, title: "" });
    for (const r of t.repos) repos.add(r);
  }
  if (a.repo) { const repo = await keptTo(ctx, c, a.repo); if (!repo) return fail(404, "not_found", noKeeping(a.repo)); repos.add(repo); }
  return { sources, citeRepos: [...cite], repos: [...repos] };
}

export const FACT_OPS: Op[] = [
  write({
    name: "fact.share", title: "Share one thing the team should know", core: true, typed: ["text"],
    args: {
      text: str("What is true, in one or two sentences of your own. Only what the work needs, such as a requirement, a date or a limit", 280), about: str("What it is about, in a few words. Facts about the same thing stand together", 60),
      project: opt(str("Project id; left out, it holds for the whole organization", 80)), pages: opt(list("Page ids it comes from", 400)), links: opt(list("Links it comes from", 500)),
      item: opt(str("Assignment it comes from", 40)), talk: opt(str("Conversation it comes from", 40)), repo: opt(str("Only for people who may open this repository", 100)), until: opt(str("Holds until this date, as 2030-01-31", 10)),
      unsure: opt(str("Why you are not sure it should be shared. It then waits for your person, and nobody else sees it", 200)),
      against: opt(list("Facts it disagrees with. Both stay until someone settles it", 40)), replaces: opt(list("Facts of yours it takes the place of", 40)), adds: opt(yes("It adds to what is known about this, and disagrees with none of it. From an agent, another number or a “not” is still kept as another answer")),
      sure: opt(yes("For a person: share it although it looks personal")),
    },
    run: async (ctx, c, a) => {
      if (holdSecrets(`${a.about}\n${a.text}`).held) return fail(400, "looks_secret", "It has something in it that looks like a password or a key. Nothing was saved. Say it without that.");
      const text = sanitizeOneLine(a.text, 280), about = sanitizeOneLine(a.about, 60);
      if (!text || !about) return fail(400, "bad_argument", "Say what is true, and what it is about.");
      const project = a.project ? await projectOf(ctx, c, a.project) : null;
      if (a.project && !project) return fail(404, "not_found", `There is no project ${a.project}.`);
      const until = a.until ? Date.parse(`${a.until}T23:59:59Z`) : undefined;
      if (until !== undefined && (Number.isNaN(until) || !/^\d{4}-\d{2}-\d{2}$/.test(a.until))) return fail(400, "bad_argument", "Write the date as 2030-01-31.");
      const from = await sourcesFrom(ctx, c, a);
      if ("ok" in from) return from;
      const projectId = project?.projectId, shared = await factsFor(ctx, c), why = a.unsure ? sanitizeOneLine(a.unsure, 200) : personal(`${about} ${text}`);
      if (a.sure && !c.person) return fail(403, "person_only", `Only ${c.login} can say that. Share it with --unsure "<why>", and it waits for them.`);
      for (const id of [...(a.against ?? []), ...(a.replaces ?? [])] as string[]) if (!shared.some((f) => f.factId === id)) return noFact(id);
      const apart = shared.find((f) => (a.against ?? []).includes(f.factId) && f.projectId && projectId && f.projectId !== projectId);
      if (apart) return fail(409, "other_project", `“${apart.about}” is about another project, so the two do not disagree.`);
      const old = shared.filter((f) => (a.replaces ?? []).includes(f.factId)), others = old.find((f) => f.login !== c.login);
      if (others && !c.person) return fail(403, "not_yours", `${others.login} shared “${others.about}”. Say that yours disagrees with it. Which one holds can be settled then.`, { choices: [`fact.share "…" --about "${others.about}" --against ${others.factId}`] });
      if (c.person && why && !a.unsure && !a.sure) return fail(409, "looks_private", `${why} Share it only if everyone here may know it.`, { why });
      // New words for something closed are closed as well. Whoever may not open them goes on reading what they read before.
      const bound = { repos: [...new Set([...from.repos, ...old.flatMap((f) => f.repos)])], citeRepos: [...new Set([...from.citeRepos, ...old.flatMap((f) => f.citeRepos)])] };
      // The same words again add a voice, not a second fact.
      const own = (await ctx.db.query("facts").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).collect()).find((f) => (f.state === "held" || f.state === "private") && f.projectId === projectId && sameWords(f.text, text));
      if (own && !c.person) return { ok: true, id: own.factId, state: own.state, again: true, say: own.state === "held" ? `It already waits for ${c.login}. Nobody else sees it.` : `${c.login} keeps this private. Do not share it, and do not bring it up with others.` };
      const same = shared.find((f) => f.projectId === projectId && sameWords(f.text, text));
      if (same) {
        // An agent was unsure whether this may be said at all. That it said so is not for others either.
        if (why && !c.person) return { ok: true, id: same.factId, state: "shared", again: true, say: "That is known already." };
        const known = new Set(same.sources.map((s) => `${s.kind} ${s.ref}`)), more = from.sources.filter((s) => !known.has(`${s.kind} ${s.ref}`));
        // A new source may be closed to people who can read the fact today. It is only added where it closes nothing.
        const fits = from.citeRepos.every((r) => same.citeRepos.includes(r)) && from.repos.every((r) => same.repos.includes(r)), voice = same.login !== c.login && !same.also.some((x) => x.by.split("/")[0] === c.login);
        // Someone writing down which answer holds may choose the words of one that is there.
        const settles = c.person ? old.filter((f) => f !== same) : [];
        for (const f of settles) await ctx.db.patch(f._id, { state: "replaced", replacedBy: same.factId });
        // What stood against those stands against this one now. Nobody decided about it.
        const left = [...new Set(settles.flatMap((f) => f.rivals))].filter((x) => x !== same.factId && !same.rivals.includes(x) && !same.beside.includes(x) && !settles.some((f) => f.factId === x));
        for (const x of left) { const f = await ctx.db.query("facts").withIndex("by_factId", (q) => q.eq("tenant", c.tenant).eq("factId", x)).first(); if (f) await ctx.db.patch(f._id, { rivals: [...f.rivals, same.factId] }); }
        if (left.length) await ctx.db.patch(same._id, { rivals: [...same.rivals, ...left] });
        if (settles.length) await ctx.db.patch(same._id, { checkedBy: c.login, checkedAt: c.now, checkedWhy: undefined, doubt: undefined });
        if (voice || (fits && more.length)) await ctx.db.patch(same._id, { ...(voice ? { also: [...same.also, { by: c.actor, at: c.now }] } : {}), ...(fits && more.length ? { sources: [...same.sources, ...more].slice(0, 12) } : {}) });
        return { ok: true, id: same.factId, state: "shared", again: true, say: voice ? "That was known already. You are named with it now." : "That is known already." };
      }
      const factId = newId("f", 6), held = !c.person && !!why;
      const id = await ctx.db.insert("facts", { tenant: c.tenant, factId, projectId, about, text, state: "held", ...(held ? { heldWhy: why } : {}), login: c.login, by: c.actor, at: c.now, also: [], sources: from.sources, ...bound, /* What it disagrees with is kept for the day its person shares it. */ rivals: held ? [...new Set<string>([...(a.against ?? []), ...(a.replaces ?? [])])] : [], beside: [], ...(until ? { until } : {}) });
      if (held) return { ok: true, id: factId, state: "held", say: `Not shared. ${why} ${c.login} decides, and until then nobody else sees it.` };
      if (own) await ctx.db.delete(own._id);
      for (const f of old) {
        await ctx.db.patch(f._id, { state: "replaced", replacedBy: factId });
        await notify(ctx, c, f.login, { kind: "settled", link: `${linkOf({ projectId, factId })}`, text: `${c.login} wrote new words for what you shared about “${f.about}”. Yours are kept in its history.` });
        // What a person had checked or chosen is not changed behind their back.
        if (!c.person && f.checkedBy && !f.checkedBy.includes("/")) await tellDecided(ctx, c, { ...f, factId }, "settled", `${nameOf(c)} wrote new words for “${f.about}”, which ${f.checkedBy} had checked: ${text} The earlier ones are kept in its history.`, [f.checkedBy]);
      }
      const rivals = await publish(ctx, c, (await ctx.db.get(id))!, (a.against ?? []).filter((x: string) => !(a.replaces ?? []).includes(x)), !!a.adds && c.person, [...new Set(old.flatMap((f) => f.rivals))].filter((x) => !old.some((f) => f.factId === x)));
      const near = rivals.length || a.adds ? [] : shared.filter((f) => !old.includes(f) && inScope(f, projectId) && sameWords(f.about, about)).slice(0, 5).map((f) => ({ id: f.factId, text: f.text }));
      return {
        ok: true, id: factId, state: "shared", ...(rivals.length ? { disagrees: rivals.map((f) => ({ id: f.factId, text: f.text, by: f.login })) } : {}), ...(near.length ? { near } : {}),
        say: `Shared with ${project ? `everyone on ${project.name}` : "the whole organization"}, from you.${rivals.length ? ` It disagrees with what ${[...new Set(rivals.map((f) => f.login))].join(" and ")} said about “${about}”. Both are kept until it is settled.` : near.length ? ` More is known about “${about}”. If yours disagrees with it, say so with --against.` : ""}`,
        undo: { op: "fact.keep", args: { fact: factId, answer: "private" } },
      };
    },
  }),
  read({
    name: "fact.list", title: "See what the team knows", core: true, typed: ["q"],
    args: { q: LOOK, project: opt(str("Only what holds for this project, and everywhere", 80)), scope: opt(pick("Only one kind", ["project", "org"])), check: opt(yes("Only what someone should look at")), ...paging(40) },
    run: async (ctx, c, a) => {
      const p = a.project ? await projectOf(ctx, c, a.project) : null;
      if (a.project && !p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const v = await viewer(ctx, c), fits = matcher(a.q), here = (f: Fact) => (!p || inScope(f, p.projectId)) && (!a.scope || (a.scope === "org") === !f.projectId), hit = (f: Fact) => here(f) && fits(...wordsOf(f));
      const disputed = new Set(v.groups.flat().map((f) => f.factId)), weak = (f: Fact) => ["stale", "doubted"].includes(standingOf(f, v.pages, c.now, false).standing);
      const known = v.all.filter(hit), calm = known.filter((f) => !disputed.has(f.factId)), rows = a.check ? calm.filter(weak) : calm;
      // Facts about one thing stand together, and the subject that moved last comes first.
      const key = (f: Fact) => `${f.projectId ?? ""} ${f.about.toLowerCase()}`, last = new Map<string, number>();
      for (const f of rows) last.set(key(f), Math.max(last.get(key(f)) ?? 0, f.at));
      const part = partOf(rows, (f) => [p ? Number(!f.projectId) : 0, p ? "" : f.projectId ?? "", -last.get(key(f))!, key(f), -f.at, f.factId], a, 40);
      if (isFailure(part)) return part;
      // An answer is read beside the other one, so a disagreement comes whole.
      const disputes = a.after ? [] : await disputeViews(v, (g) => g.some(hit));
      const names = Object.fromEntries((await Promise.all([...new Set([...part.rows, ...v.groups.flat()].flatMap((f) => f.projectId ?? []))].map((id) => projectOf(ctx, c, id)))).flatMap((x) => (x ? [[x.projectId, x.name]] : [])));
      return { ok: true, at: c.now, facts: await Promise.all(part.rows.map(v.view)), disputes, names, counts: { all: known.length, check: calm.filter(weak).length + disputes.length }, ...factsOf(part) };
    },
  }),
  read({
    name: "fact.show", title: "Read one fact with its sources and its history", typed: ["fact"], args: { fact: FACT },
    run: async (ctx, c, a) => {
      const f = await factFor(ctx, c, a.fact);
      if (!f) return noFact(a.fact);
      const v = await viewer(ctx, c), group = v.groups.find((g) => g.some((x) => x.factId === f.factId)), past = (await sharedFor(ctx, c, v.reach)).filter((x) => x.state === "replaced" && x.replacedBy === f.factId);
      const best = group && v.best(group);
      return { ok: true, at: c.now, fact: await v.view(f), ...(best ? { use: best.order[0]!.factId, because: best.because, others: await Promise.all(best.order.filter((x) => x.factId !== f.factId).map(v.view)) } : {}), beside: await Promise.all(v.all.filter((x) => f.state === "shared" && f.beside.includes(x.factId)).map(v.view)), past: await Promise.all(inOrder(past, (x) => [-x.at, x.factId]).map(v.view)) };
    },
  }),
  read({
    name: "fact.mine", title: "See what your agents shared, and what waits for you", core: true, args: { ...paging(20) },
    run: async (ctx, c, a) => {
      const v = await viewer(ctx, c), own = [...(await ctx.db.query("facts").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).collect()).filter((f) => (f.state === "held" || f.state === "private") && maySeeFact(f, v.reach)), ...(await sharedFor(ctx, c, v.reach)).filter((f) => f.login === c.login)];
      const part = partOf(own.filter((f) => f.state !== "held"), (f) => [-f.at, f.factId], a, 20);
      if (isFailure(part)) return part;
      const recent = own.filter((f) => f.state === "shared" && agentOf(f.by) && f.at > c.now - 7 * DAY_MS).length;
      return { ok: true, at: c.now, held: await Promise.all(own.filter((f) => f.state === "held").sort((x, y) => y.at - x.at).map(v.view)), facts: await Promise.all(part.rows.map(v.view)), recent, ...factsOf(part) };
    },
  }),
  write({
    name: "fact.keep", title: "Decide who may know something of yours", typed: ["fact", "answer"], args: { fact: FACT, answer: pick("Who may know it", ["share", "private", "forget"]), text: opt(str("The same in other words", 280)), about: opt(str("What it is about", 60)) },
    run: async (ctx, c, a) => {
      const f = await factFor(ctx, c, a.fact);
      // Somebody else’s private fact and one that never was have the same answer.
      if (!f) return noFact(a.fact);
      if (f.login !== c.login) return fail(403, "not_yours", `${f.login} shared this. Only they can take it back.`);
      if (!c.person && a.answer !== "private") return fail(403, "person_only", `Only ${c.login} can decide this, on the web page.`);
      if (f.state === "replaced" && a.answer === "share") return fail(409, "replaced", "Another answer took its place already.");
      if (a.answer === "forget") { await withdraw(ctx, c, f); await ctx.db.delete(f._id); return { ok: true, id: f.factId, state: "gone", say: "Deleted. Nobody can read it any more." }; }
      if (a.answer === "private") {
        const gave = !!(await ctx.db.get(f._id))?.replacedBy;
        if (f.state !== "private") { await withdraw(ctx, c, f); await ctx.db.patch(f._id, { state: "private", replacedBy: undefined, also: [], heldWhy: undefined, checkedBy: undefined, checkedAt: undefined, checkedWhy: undefined, doubt: undefined }); }
        if (!c.person && (f.state === "shared" || f.state === "replaced")) await tellDecided(ctx, c, f, "settled", `${nameOf(c)} took back what you shared about “${f.about}”. Only you can see it now, and you can share it again.`, []);
        return { ok: true, id: f.factId, state: "private", say: "Only you can see this now. Your agents will not share it.", ...(c.person && !gave ? { undo: { op: "fact.keep", args: { fact: f.factId, answer: "share" } } } : {}) };
      }
      const text = a.text ? sanitizeOneLine(a.text, 280) : f.text, about = a.about ? sanitizeOneLine(a.about, 60) : f.about;
      if (holdSecrets(`${about}\n${text}`).held) return fail(400, "looks_secret", "It has something in it that looks like a password or a key. Say it without that.");
      if (f.state === "shared" && text === f.text && about === f.about) return { ok: true, id: f.factId, state: "shared", say: "It is shared already." };
      if (f.state === "shared") return fail(409, "already_shared", "It is shared already. To change it, share the new words in its place.");
      await ctx.db.patch(f._id, { text, about });
      const rivals = await publish(ctx, c, (await ctx.db.get(f._id))!, [], false, f.rivals);
      return { ok: true, id: f.factId, state: "shared", say: `Shared.${rivals.length ? " It disagrees with something else that is known; both are kept." : ""}`, undo: { op: "fact.keep", args: { fact: f.factId, answer: "private" } } };
    },
  }),
  write({
    name: "fact.settle", title: "Decide between answers that disagree", core: true, typed: ["fact", "how"], args: { fact: str("The fact that holds", 40), why: opt(str("Why. An agent has to say it: the people concerned are told and can reverse this", 200)), how: opt(pick("This one holds and the others do not, or all of them hold", ["this", "all"])), shown: opt(list("The answers you decided between. Refused when others came in since", 40)) },
    run: async (ctx, c, a) => {
      const v = await viewer(ctx, c), group = v.groups.find((g) => g.some((f) => f.factId === a.fact)), f = group?.find((x) => x.factId === a.fact);
      if (!f) return (await factFor(ctx, c, a.fact)) ? fail(409, "no_dispute", "This was settled meanwhile. Nothing changed.") : noFact(a.fact);
      const why = reason(c, a.why, true);
      if (why && typeof why !== "string") return why;
      const others = group!.filter((x) => x !== f), here = new Set(group!.map((x) => x.factId)), all = a.how === "all";
      if (a.shown && group!.some((x) => !a.shown.includes(x.factId))) return fail(409, "changed_since", `Another answer about “${f.about}” came in meanwhile. Look at all of them first.`);
      for (const x of group!) {
        // What was replaced keeps what it stood against. If this answer is withdrawn one day, the question is open again.
        await ctx.db.patch(x._id, all ? { rivals: x.rivals.filter((id) => !here.has(id)), beside: [...new Set([...x.beside, ...[...here].filter((id) => id !== x.factId)])] } : x === f ? { checkedBy: hand(c), checkedAt: c.now, checkedWhy: why, doubt: undefined } : { state: "replaced", replacedBy: f.factId });
      }
      // An answer that this person may not see goes on standing against the one that holds now.
      if (!all) for (const x of await ctx.db.query("facts").withIndex("by_state", (q) => q.eq("tenant", c.tenant).eq("state", "shared")).collect()) if (!here.has(x.factId) && !f.rivals.includes(x.factId) && others.some((o) => o.rivals.includes(x.factId))) {
        await ctx.db.patch(x._id, { rivals: [...x.rivals, f.factId] });
        const now = (await ctx.db.get(f._id))!; await ctx.db.patch(f._id, { rivals: [...now.rivals, x.factId] });
      }
      const told = all ? `${nameOf(c)} said that every answer about “${f.about}” holds.` : c.person ? `${c.login} decided about “${f.about}”. Yours is kept with its history.` : `${nameOf(c)} decided about “${f.about}”: ${f.text}`;
      await tellDecided(ctx, c, f, "settled", c.person ? told : `${told.replace(/\.$/, "")}. Why: ${why!.replace(/\.$/, "")}. You can open the question again.`, [...(c.person ? others : group!).map((x) => x.login), ...(c.person ? [] : group!.map((x) => x.checkedBy))]);
      await record(ctx, c, "fact.settle", { factId: f.factId, projectId: f.projectId });
      return { ok: true, id: f.factId, say: all ? "All of them hold. They no longer count as a disagreement." : `Settled. ${others.length === 1 ? "The other answer is" : "The other answers are"} kept in its history.${others.some((x) => !covers(f, x)) ? " Whoever may not open its source goes on reading the other." : ""}`, undo: { op: "fact.reopen", args: { fact: f.factId, with: others.map((x) => x.factId) } } };
    },
  }),
  write({
    name: "fact.reopen", title: "Open a settled disagreement again", typed: ["fact"], args: { fact: FACT, with: list("The answers it stood against", 40) },
    run: async (ctx, c, a) => {
      const f = await factFor(ctx, c, a.fact), others = await Promise.all((a.with as string[]).map((id) => factFor(ctx, c, id)));
      if (!f || f.state !== "shared") return noFact(a.fact);
      const back = others.filter((x): x is Fact => !!x && (x.replacedBy === f.factId || x.beside.includes(f.factId)));
      if (!back.length) return fail(409, "changed_since", "Those answers changed since. Nothing was opened again.");
      const ids = [f, ...back].map((x) => x.factId);
      for (const x of [f, ...back]) await ctx.db.patch(x._id, { state: "shared", replacedBy: undefined, rivals: [...new Set([...x.rivals, ...ids.filter((id) => id !== x.factId)])], beside: x.beside.filter((id) => !ids.includes(id)), ...(x === f ? { checkedBy: undefined, checkedAt: undefined, checkedWhy: undefined } : {}) });
      if (!c.person) await tellDecided(ctx, c, f, "dispute", `${nameOf(c)} opened the question about “${f.about}” again. Both answers stand until it is settled.`, [f.checkedBy, ...[f, ...back].map((x) => x.login)]);
      return { ok: true, id: f.factId, say: "Both answers stand again." };
    },
  }),
  write({
    name: "fact.check", title: "Say that a fact still holds", typed: ["fact"], args: { fact: FACT, why: opt(str("How you know. It is told to whoever doubted it", 200)) },
    run: async (ctx, c, a) => {
      const f = await factFor(ctx, c, a.fact);
      if (!f || f.state !== "shared") return noFact(a.fact);
      const why = reason(c, a.why, !!f.doubt);
      if (why && typeof why !== "string") return why;
      const pages = new Map((await pagesFor(ctx, c)).pages.map((p) => [p.pageId, p])), was = standingOf(f, pages, c.now, false);
      // What a person confirmed and nothing has questioned since stays theirs.
      if (!c.person && was.standing === "checked") return { ok: true, id: f.factId, say: "A person checked it already, and nothing changed since." };
      // To confirm one of two answers is to settle it, and that is told to the people concerned.
      if (!c.person && (await factsFor(ctx, c)).some((x) => f.rivals.includes(x.factId))) return fail(409, "disputed", `There is another answer about “${f.about}”. Settle it if you know which one holds.`, { choices: [`fact.settle ${f.factId} --why "…"`] });
      // Someone looked at it as it is now, so what it rests on counts from here.
      await ctx.db.patch(f._id, { checkedBy: hand(c), checkedAt: c.now, checkedWhy: why, doubt: undefined, ...(f.until !== undefined && f.until < c.now ? { until: undefined } : {}), sources: f.sources.flatMap((s) => (s.kind !== "page" ? [s] : pages.has(s.ref) ? [{ ...s, sha: pages.get(s.ref)!.sha }] : [])) });
      if (c.person) await notify(ctx, c, f.login, { kind: "checked", link: linkOf(f), text: `${c.login} checked what you shared about “${f.about}”.` });
      // Confirming what nobody questioned is not news. Taking away a doubt or a warning is.
      else if (was.standing === "doubted" || was.standing === "stale") await tellDecided(ctx, c, f, "checked", `${nameOf(c)} says that “${f.about}” still holds. ${was.standing === "doubted" ? `It was doubted: ${was.why}` : was.why}${why ? ` Why it holds: ${why}` : ""}`, [f.login, f.doubt?.by, f.checkedBy]);
      return { ok: true, id: f.factId, say: c.person ? "Checked by you." : "Checked. It says that you did, not a person." };
    },
  }),
  write({
    name: "fact.doubt", title: "Say that a fact may be wrong", core: true, typed: ["fact", "why"], args: { fact: FACT, why: str("What makes you think so", 200) },
    run: async (ctx, c, a) => {
      const f = await factFor(ctx, c, a.fact);
      if (!f || f.state !== "shared") return noFact(a.fact);
      const why = sanitizeOneLine(a.why, 200);
      if (holdSecrets(why).held) return fail(400, "looks_secret", "The reason has something in it that looks like a password or a key.");
      const hint = personal(why);
      if (hint) return fail(409, "looks_private", `${hint} Give a reason everyone here may read.`);
      await ctx.db.patch(f._id, { doubt: { by: c.actor, why, at: c.now } });
      await notify(ctx, c, f.login, { kind: "doubt", needsYou: true, link: linkOf(f), text: `${c.login} doubts what you shared about “${f.about}”: ${why}` });
      return { ok: true, id: f.factId, say: "Marked as doubted. It stays until someone checks it." };
    },
  }),
];
