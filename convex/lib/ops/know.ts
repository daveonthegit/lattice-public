// The team's knowledge: read, ask, write, check. Every answer is cut from pages
// this person can open; a page they cannot open is never named.
import { internal } from "../../_generated/api";
import type { Doc } from "../../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../../_generated/server";
import { accessOf, askAccess, atLeast, mayOpen, openPage, pagesFor, textOf } from "../access";
import { filesOf, newId, notify, record } from "../coord";
import { DAY_MS, HOUR_MS } from "../constants";
import { makeSnippet, normalizeForSearch, resolveLink, extractLinks, tokenize } from "../knowledge";
import { normalizeRepo, sanitizeOneLine } from "../sanitize";
import { coverage, words } from "../similar";
import { withLastLook } from "../stamps";
import { atDepth, holdSecrets, minutesOf, passagesFor, ROLES, sectionsOf, slug, type Depth } from "../vault";
import { pageRef, readingFor } from "./context";
import { factsAnswering } from "./fact";
import { factsOf, isFailure, LOOK, matcher, paging, partOf } from "./page";
import { fail, list, num, opt, pick, read, str, write, yes, type Caller, type Op } from "./types";
import { byFinish, findItem } from "./work";
import { projectOf } from "./roadmap";
import { loadWorld, toView } from "./views";

type Page = Doc<"vault_pages">;
type Db = { db: QueryCtx["db"] };
const PAGE = str("Page id, such as reader-app:docs/setup.md", 400);
const DEPTHS = ["overview", "detailed", "technical"] as const;
const noPage = (id: string) => fail(404, "not_found", `There is no page ${id} that you can open.`);

const readsOf = async (ctx: Db, c: Caller) =>
  new Map((await ctx.db.query("vault_reads").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).collect()).map((r) => [r.pageId, r]));
const profileOf = (ctx: Db, c: Caller) => ctx.db.query("profiles").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).first();
const sourcesOf = (ctx: Db, tenant: string) => ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", tenant)).collect();
/** With the time each was last found to be up to date. */
const looksOf = async (ctx: Db, tenant: string) => withLastLook(ctx, tenant, await sourcesOf(ctx, tenant));

async function setProfile(ctx: MutationCtx, c: Caller, patch: Partial<Doc<"profiles">>) {
  const p = await profileOf(ctx, c);
  if (p) await ctx.db.patch(p._id, patch);
  else await ctx.db.insert("profiles", { tenant: c.tenant, login: c.login, startedAt: c.now, lastVisitAt: c.now, prevVisitAt: c.now, ...patch });
}
async function setRead(ctx: MutationCtx, c: Caller, p: Page, patch: Partial<Doc<"vault_reads">>) {
  const row = await ctx.db.query("vault_reads").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login).eq("pageId", p.pageId)).first();
  if (row) await ctx.db.patch(row._id, patch);
  else await ctx.db.insert("vault_reads", { tenant: c.tenant, login: c.login, pageId: p.pageId, sha: p.sha, progress: 0, at: c.now, ...patch });
}

/** Where a repository page lives on GitHub, at the exact revision that was read. */
export function sourceLink(p: Page, sources: Doc<"vault_sources">[]) {
  const s = sources.find((x) => x.repo === p.repo);
  return s ? `https://github.com/${s.owner}/${s.repo}/blob/${p.commit ?? s.headSha ?? "HEAD"}/${p.path}` : undefined;
}

/** Reading order for someone new: their role's kinds first, the basics before the deep parts. */
function pathFor(role: string, pages: Page[], repo?: string): Array<{ page: Page; because: string }> {
  const kinds = (ROLES[role] ?? ROLES.engineer!).kinds;
  const chosen: Array<{ page: Page; because: string }> = [];
  for (const kind of kinds) {
    const best = pages.filter((p) => p.kind === kind && p.status !== "superseded" && p.status !== "stale")
      .sort((a, b) => Number(b.roles.includes(role)) - Number(a.roles.includes(role)) || Number(b.repo === repo) - Number(a.repo === repo) || a.path.split("/").length - b.path.split("/").length || a.minutes - b.minutes)[0];
    if (best) chosen.push({ page: best, because: best.roles.includes(role) ? `Written for a ${ROLES[role]!.name.toLowerCase()}` : WHY_KIND[kind] ?? "Useful early" });
  }
  return chosen.slice(0, 5);
}
const WHY_KIND: Record<string, string> = {
  setup: "Gets it running", architecture: "How the parts fit", conventions: "How we work here", commands: "What you can run", decision: "Why it is this way",
  guide: "A common job, step by step", handbook: "How the team works", owners: "Who to ask",
};

async function startFor(ctx: QueryCtx, c: Caller, pages: Page[], reads: Map<string, Doc<"vault_reads">>, profile: Doc<"profiles"> | null) {
  const w = await loadWorld(ctx, c);
  const [tokens] = await Promise.all([ctx.db.query("tokens").withIndex("by_login", (q) => q.eq("login", c.login)).collect()]);
  const role = profile?.role ?? "";
  const mine = w.stack.filter((i) => i.ownerLogin === c.login);
  const repo = mine[0]?.repo;
  const path = role ? pathFor(role, pages, repo) : [];
  const finished = path.filter((p) => reads.get(p.page.pageId)?.finishedAt).length;
  const can = await accessOf(ctx, c);
  // A good first task is small, free, blocked by nothing, and has something to read.
  const first = w.stack.filter((i) => !i.ownerLogin && i.state === "ready" && (!i.repo || atLeast(can.get(i.repo), "write") || !can.has(i.repo)) && toView(w, i, c.now).next.kind === "free")
    .map((i) => ({ i, reading: readingFor(i, [], pages).slice(0, 3) })).sort((a, b) => "SML".indexOf(a.i.size ?? "M") - "SML".indexOf(b.i.size ?? "M") || b.reading.length - a.reading.length).slice(0, 3)
    .map(({ i, reading }) => ({ item: toView(w, i, c.now), minutes: reading.reduce((n, r) => n + r.page.minutes, 0), reading: reading.map((r) => pageRef(r.page)) }));
  const agent = tokens.some((t) => t.tenant === c.tenant && t.revokedAt === undefined);
  const everDone = w.items.some((i) => i.state === "done" && i.completedBy?.startsWith(`${c.login}/`));
  // The first person in a new organization has nothing to read and nothing to take yet.
  const connected = (await sourcesOf(ctx, c.tenant)).some((s) => s.state !== "disconnected"), empty = !w.items.length;
  const agentStep = { key: "agent", title: "Connect your agent", done: agent, detail: "It gets the same pages you read" };
  const steps = [
    ...(connected ? [] : [{ key: "repo", title: "Connect a repository", done: false, detail: "Its documents, decisions and commands become pages for people and agents" }, agentStep]),
    ...(empty ? [{ key: "add", title: "Add the first assignment", done: false, detail: "One line that says what should exist when it is done" }] : []),
    { key: "role", title: "Say what you do", done: !!role },
    { key: "read", title: path.length ? `Read ${path.length} short ${path.length === 1 ? "page" : "pages"}` : "Read the basics", done: path.length > 0 && finished === path.length, detail: path.length ? `${finished} of ${path.length} read · ${path.filter((p) => !reads.get(p.page.pageId)?.finishedAt).reduce((n, p) => n + p.page.minutes, 0)} min left` : connected ? "" : "Pages appear once a repository is connected" },
    ...(connected ? [agentStep] : []),
    { key: "task", title: "Take a first assignment", done: mine.length > 0 || everDone, detail: mine[0]?.title },
    { key: "finish", title: "Finish it with your agent", done: everDone },
  ];
  return {
    role, roles: Object.entries(ROLES).map(([id, r]) => ({ id, name: r.name })), steps, path: path.map((p) => ({ ...pageRef(p.page), because: p.because, done: !!reads.get(p.page.pageId)?.finishedAt })),
    first, mine: mine.slice(0, 3).map((i) => toView(w, i, c.now)), hidden: profile?.hiddenStart ?? false, complete: steps.every((s) => s.done),
  };
}

/** Whole texts are read to rank them, so how many depends on how many words were asked for. */
const candidates = (terms: number) => Math.max(24, Math.floor(160 / terms));

/** Finds pages by their words. Candidates come from the index; access is applied before anything is returned. */
export async function searchPages(ctx: QueryCtx, c: Caller, q: string, kind?: string, limit = 20) {
  const terms = [...new Set(tokenize(q))].slice(0, 8);
  if (!terms.length) return [];
  const { pages } = await pagesFor(ctx, c);
  const open = new Map(pages.map((p) => [p.pageId, p]));
  const each = candidates(terms.length);
  // One look per word, so a page is found by any of them and ranked by all.
  const looks = await Promise.all(terms.map((t) => ctx.db.query("vault_texts").withSearchIndex("search_text", (s) => s.search("searchText", t).eq("tenant", c.tenant)).take(each)));
  const hits = [...new Map(looks.flat().map((h) => [h.pageId, h])).values()];
  return hits.flatMap((h) => {
    const page = open.get(h.pageId);
    if (!page || (kind && page.kind !== kind)) return [];
    const found = terms.filter((t) => h.searchText.includes(t)).length / terms.length;
    if (found < 0.5) return [];
    const title = coverage(words(q), words(page.title));
    const good = { verified: 0.3, inferred: 0.1, proposed: 0, stale: -0.2, superseded: -0.6 }[page.status];
    return [{ page, snippet: makeSnippet(h.body.replace(/^\s*#\s+.*\n+/, "").replace(/^```mermaid[\s\S]*?^```/gm, ""), terms) || page.lead, score: found * 2 + title * 2 + good, text: h }];
  }).sort((a, b) => b.score - a.score).slice(0, limit);
}

/** An article is kept in two lengths, read apart so that a quote keeps its own heading. */
const lengths = (page: Page, t: { body: string; detail?: string } | null) => (t ? [t.detail, t.body] : []).flatMap((body) => (body ? [{ pageId: page.pageId, title: page.title, body }] : []));

async function changesFor(ctx: QueryCtx, c: Caller, since: number, pages: Page[]) {
  const reads = await readsOf(ctx, c);
  return pages.filter((p) => p.changedAt > since || (p.checkedAt ?? 0) > since).sort((a, b) => Math.max(b.changedAt, b.checkedAt ?? 0) - Math.max(a.changedAt, a.checkedAt ?? 0))
    .map((p) => ({ ...pageRef(p), at: Math.max(p.changedAt, p.checkedAt ?? 0), what: p.status === "stale" ? "May be out of date" : p.status === "superseded" ? "Replaced" : (p.checkedAt ?? 0) > p.changedAt ? `Checked by ${p.checkedBy}` : p.kind === "decision" ? "Decision" : reads.has(p.pageId) ? "Changed since you read it" : "New or changed", readBefore: reads.has(p.pageId) }));
}

/** A page belongs to a project when it was written for it, or when it describes only repositories of that project. */
export const belongs = (page: Pick<Page, "projectId" | "repo" | "citeRepos">, p: Pick<Doc<"projects">, "projectId" | "repos">) =>
  page.projectId ? page.projectId === p.projectId : page.repo ? p.repos.includes(page.repo) : page.citeRepos.length > 0 && page.citeRepos.every((r) => p.repos.includes(r));

const SHELVES: Record<string, { title: string; kinds: string[] }> = {
  start: { title: "Start working", kinds: ["setup", "commands", "conventions"] }, how: { title: "How it works", kinds: ["architecture", "guide", "article"] },
  why: { title: "Why it is this way", kinds: ["decision"] }, team: { title: "The team and what it learned", kinds: ["handbook", "owners", "lesson"] },
};
export const toCheck = (p: Page) => p.status === "stale" || p.status === "proposed" || p.conflicts.length > 0;

export const KNOW: Op[] = [
  read({
    name: "know.home", title: "Open knowledge", args: {},
    run: async (ctx, c) => {
      const [{ pages, can }, reads, profile, sources, w] = await Promise.all([pagesFor(ctx, c), readsOf(ctx, c), profileOf(ctx, c), looksOf(ctx, c.tenant), loadWorld(ctx, c)]);
      const byId = new Map(pages.map((p) => [p.pageId, p]));
      const open = [...reads.values()].filter((r) => byId.has(r.pageId));
      const task = w.stack.find((i) => i.ownerLogin === c.login);
      const reading = task ? readingFor(task, (await filesOf(ctx, c.tenant, task.itemId)).map((f) => f.path), pages).slice(0, 4) : [];
      const since = profile?.prevVisitAt ?? c.now - 7 * DAY_MS;
      const group = (kinds: string[]) => pages.filter((p) => kinds.includes(p.kind) && p.status !== "superseded").sort((a, b) => b.changedAt - a.changedAt);
      const changes = await changesFor(ctx, c, since, pages);
      const visible = sources.filter((s) => atLeast(can.get(s.repo), "read") && s.state !== "disconnected");
      return {
        ok: true, at: c.now, since, total: pages.length,
        reading: open.filter((r) => !r.finishedAt && r.progress > 0.02).sort((a, b) => b.at - a.at).slice(0, 3).map((r) => ({ ...pageRef(byId.get(r.pageId)!), progress: r.progress, left: Math.max(1, Math.round(byId.get(r.pageId)!.minutes * (1 - r.progress))) })),
        task: task && { id: task.itemId, title: task.title, n: w.place.get(task.itemId) ?? null, reading: reading.map((r) => ({ ...pageRef(r.page), because: r.because, read: !!reads.get(r.page.pageId)?.finishedAt })), minutes: reading.filter((r) => !reads.get(r.page.pageId)?.finishedAt).reduce((n, r) => n + r.page.minutes, 0) },
        bookmarks: open.filter((r) => r.bookmarkedAt).sort((a, b) => b.bookmarkedAt! - a.bookmarkedAt!).slice(0, 6).map((r) => pageRef(byId.get(r.pageId)!)),
        changes: changes.slice(0, 6),
        shelves: Object.entries(SHELVES).map(([key, x]) => { const own = group(x.kinds); return { key, title: x.title, count: own.length, pages: own.slice(0, 5).map(pageRef) }; }).filter((x) => x.count),
        check: pages.filter(toCheck).sort((a, b) => b.changedAt - a.changedAt || (a.pageId < b.pageId ? -1 : 1)).slice(0, 6).map((p) => ({ ...pageRef(p), why: p.conflicts[0]?.why ?? p.why })), checkTotal: pages.filter(toCheck).length,
        changesTotal: changes.length, bookmarksTotal: open.filter((r) => r.bookmarkedAt).length,
        repos: visible.map((s) => ({ repo: s.repo, what: s.what, state: s.state, pages: s.pages, syncedAt: s.syncedAt })),
        start: await startFor(ctx, c, pages, reads, profile),
        // Said plainly, without naming what is closed to them.
        checking: sources.some((s) => !can.has(s.repo) && s.state !== "disconnected"),
        connected: sources.some((s) => s.state !== "disconnected"),
      };
    },
  }),
  read({
    name: "know.search", title: "Search knowledge", core: true, typed: ["q"], args: { q: str("Words to look for", 200), kind: opt(str("Only this kind, such as decision", 40)), ...paging(20) },
    run: async (ctx, c, a) => {
      const hits = await searchPages(ctx, c, a.q, a.kind, Infinity), found = new Set(hits.map((h) => h.page.pageId)), fits = matcher(a.q);
      // The word index gives the best candidates. A page whose own name says it is never left out, however many there are.
      const named = a.q.trim() ? (await pagesFor(ctx, c)).pages.filter((p) => !found.has(p.pageId) && (!a.kind || p.kind === a.kind) && fits(p.title, p.path, p.repo)) : [];
      const part = partOf([...hits.map((h) => ({ page: h.page, snippet: h.snippet, score: h.score })), ...named.map((page) => ({ page, snippet: page.lead, score: page.status === "superseded" ? 0 : 1 }))], (h) => [-h.score, h.page.pageId], a, 20);
      return isFailure(part) ? part : { ok: true, results: part.rows.map((h) => ({ ...pageRef(h.page), snippet: h.snippet })), ...factsOf(part) };
    },
  }),
  read({
    name: "know.pages", title: "See every page", typed: ["q"],
    args: { q: LOOK, shelf: opt(pick("Only this shelf", Object.keys(SHELVES))), repo: opt(str("Only this repository", 100)), kind: opt(str("Only this kind, such as decision", 40)), check: opt(yes("Only pages someone should check")), kept: opt(yes("Only pages you bookmarked")), ...paging() },
    run: async (ctx, c, a) => {
      const [{ pages }, reads] = await Promise.all([pagesFor(ctx, c), readsOf(ctx, c)]), fits = matcher(a.q);
      const part = partOf(pages.filter((p) => (!a.shelf || (SHELVES[a.shelf]!.kinds.includes(p.kind) && p.status !== "superseded")) && (!a.repo || p.repo === a.repo) && (!a.kind || p.kind === a.kind) && (!a.check || toCheck(p)) && (!a.kept || !!reads.get(p.pageId)?.bookmarkedAt) && fits(p.title, p.lead, p.path, p.repo, p.kind)), (p) => [-p.changedAt, p.pageId], a);
      return isFailure(part) ? part : { ok: true, at: c.now, pages: part.rows.map((p) => ({ ...pageRef(p), why: p.conflicts[0]?.why ?? p.why })), ...factsOf(part) };
    },
  }),
  read({
    name: "know.read", title: "Read a page", core: true, typed: ["page", "depth"], args: { page: PAGE, depth: opt(pick("How much of it", DEPTHS)) },
    run: async (ctx, c, a) => {
      const p = await openPage(ctx, c, a.page);
      const t = p && (await textOf(ctx, c.tenant, p.pageId));
      if (!p || !t) return noPage(a.page);
      const article = !!p.by;
      const depth = (a.depth ?? "detailed") as Depth;
      const [{ pages }, sources, notes, mine, w] = await Promise.all([
        pagesFor(ctx, c), sourcesOf(ctx, c.tenant), ctx.db.query("vault_notes").withIndex("by_page", (q) => q.eq("tenant", c.tenant).eq("pageId", p.pageId)).collect(),
        ctx.db.query("vault_reads").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login).eq("pageId", p.pageId)).first(), loadWorld(ctx, c),
      ]);
      const byId = new Map(pages.map((x) => [x.pageId, x]));
      const text = atDepth({ lead: p.lead, body: t.body, detail: t.detail, article }, depth);
      const depths = DEPTHS.map((d) => ({ depth: d, minutes: minutesOf(atDepth({ lead: p.lead, body: t.body, detail: t.detail, article }, d)) }));
      const linked = article ? [] : extractLinks(t.body).flatMap((l) => { const r = resolveLink(p.path, l.href); return r.type === "page" ? byId.get(`${p.repo}:${r.path}`) ?? [] : []; });
      const about = words(`${p.title}`);
      const near = pages.filter((x) => x.pageId !== p.pageId && !linked.includes(x) && x.status !== "superseded").map((x) => ({ x, s: coverage(about, words(`${x.title} ${x.lead}`)) + (x.repo && x.repo === p.repo ? 0.15 : 0) + (x.cites.some((k) => k.pageId === p.pageId) ? 1 : 0) }))
        .filter((r) => r.s >= 0.45).sort((x, y) => y.s - x.s).map((r) => r.x);
      const tasks = w.stack.map((i) => ({ i, r: readingFor(i, w.files.filter((f) => f.itemId === i.itemId).map((f) => f.path), [p])[0] })).filter((x) => x.r && x.r.score >= 2).slice(0, 4);
      return {
        ok: true, page: { ...pageRef(p), path: p.path, article, by: p.by, checkedBy: p.checkedBy, checkedAt: p.checkedAt, held: p.held, commit: p.commit, source: sourceLink(p, sources), roles: p.roles, projectId: p.projectId },
        depth, depths, text, sections: sectionsOf(text).filter((s) => s.title && s.level <= 3 && s.level > 1).map((s) => ({ id: s.id, title: s.title, level: s.level })),
        conflicts: p.conflicts.flatMap((x) => { const o = byId.get(x.pageId); return o ? [{ why: x.why, page: pageRef(o) }] : []; }),
        replacedBy: p.supersededBy && byId.has(p.supersededBy) ? pageRef(byId.get(p.supersededBy)!) : undefined,
        cites: p.cites.flatMap((x) => { const o = byId.get(x.pageId); return o ? [{ ...pageRef(o), changed: o.sha !== x.sha }] : []; }),
        code: p.codePaths.map((x) => x.path), related: [...new Set([...linked, ...near])].slice(0, 5).map(pageRef),
        tasks: tasks.map(({ i }) => ({ id: i.itemId, title: i.title, n: w.place.get(i.itemId) ?? null })),
        notes: notes.filter((n) => n.shared || n.login === c.login).sort((x, y) => x.at - y.at).map((n) => ({ id: n._id as string, by: n.login, quote: n.quote, section: n.section, text: n.text, shared: n.shared, at: n.at, mine: n.login === c.login })),
        me: { progress: mine?.progress ?? 0, finished: !!mine?.finishedAt, bookmarked: !!mine?.bookmarkedAt, changedSince: !!mine && mine.sha !== p.sha && mine.progress > 0 },
      };
    },
  }),
  write({
    name: "know.ask", title: "Ask about the code or the team", core: true, typed: ["text"], args: { text: str("The question", 400), page: opt(PAGE), quote: opt(str("The words it is about", 600)), project: opt(str("Only from what belongs to this project", 80)) },
    run: async (ctx, c, a) => {
      const near = a.page ? await openPage(ctx, c, a.page) : null;
      if (a.page && !near) return noPage(a.page);
      // A question like "why?" only means something with the words it points at.
      const asked = a.quote && words(a.text).size < 4 ? `${a.text} ${a.quote}` : a.text;
      const p = a.project ? await projectOf(ctx, c, a.project) : null;
      if (a.project && !p) return fail(404, "not_found", `There is no project ${a.project}.`);
      const hits = (await searchPages(ctx, c, asked, undefined, p ? Infinity : 14)).filter((h) => !p || belongs(h.page, p)).slice(0, 14);
      const bodies = hits.filter((h) => h.page.status !== "superseded").flatMap((h) => lengths(h.page, h.text));
      if (near && !bodies.some((b) => b.pageId === near.pageId)) bodies.push(...lengths(near, await textOf(ctx, c.tenant, near.pageId)));
      const found = passagesFor(asked, bodies, near?.pageId).filter((x) => !a.quote || !a.quote.includes(x.text)).slice(0, 3);
      const byId = new Map(hits.map((h) => [h.page.pageId, h.page]));
      if (near) byId.set(near.pageId, near);
      // “Where is this?” is answered with files, when the page names any.
      const files = /\b(where|which files?|code)\b/i.test(a.text) ? [...new Set([near, byId.get(found[0]?.pageId ?? "")].flatMap((p) => p?.codePaths.map((x) => x.path) ?? []))].slice(0, 6) : [];
      const questionId = newId("q", 6);
      await ctx.db.insert("vault_questions", { tenant: c.tenant, questionId, login: c.login, pageId: near?.pageId, quote: a.quote, text: sanitizeOneLine(a.text, 400), found: found.map((f) => ({ pageId: f.pageId, section: f.section, text: f.text })), answerCites: [], at: c.now });
      const facts = near ? [] : await factsAnswering(ctx, c, a.text, p?.projectId);
      return { ok: true, id: questionId, files, ...(facts.length ? { facts } : {}), found: found.map((f) => ({ page: pageRef(byId.get(f.pageId)!), section: f.section, title: f.title, text: f.text })),
        say: files.length ? `In ${files.join(", ")}.` : facts.length ? `The team knows ${facts.length === 1 ? "one thing" : `${facts.length} things`} about this${found.length ? ", and pages say more" : ""}.` : found.length ? `Found in ${[...new Set(found.map((f) => byId.get(f.pageId)!.title))].join(" and ")}.` : "No page you can open answers this. An agent can answer it, or ask a teammate." };
    },
  }),
  read({
    name: "know.questions", title: "See questions and answers", args: { page: opt(PAGE), open: opt(yes("Only those with no answer yet")), q: LOOK, ...paging(30) },
    run: async (ctx, c, a) => {
      const { pages } = await pagesFor(ctx, c);
      const byId = new Map(pages.map((p) => [p.pageId, p]));
      const rows = await ctx.db.query("vault_questions").withIndex("by_login", (q) => q.eq("tenant", c.tenant).eq("login", c.login)).collect(), fits = matcher(a.q);
      const part = partOf(rows.filter((r) => (!a.page || r.pageId === a.page) && (!a.open || !r.answer) && (!r.pageId || byId.has(r.pageId)) && fits(r.text, r.quote, r.answerCites.every((x) => byId.has(x)) ? r.answer : "")), (r) => [-r.at, r.questionId], a, 30);
      if (isFailure(part)) return part;
      return { ok: true, ...factsOf(part), questions: part.rows.map((r) => {
        // Access can be taken away after an answer was written.
        const open = r.answerCites.every((x) => byId.has(x));
        return { id: r.questionId, text: r.text, quote: r.quote, page: r.pageId && pageRef(byId.get(r.pageId)!), at: r.at, found: r.found.filter((f) => byId.has(f.pageId)).map((f) => ({ ...f, page: pageRef(byId.get(f.pageId)!) })), answer: open ? r.answer : undefined, answeredBy: open ? r.answeredBy : undefined, cites: open ? r.answerCites.map((x) => pageRef(byId.get(x)!)) : [] };
      }) };
    },
  }),
  write({
    name: "know.answer", title: "Answer a knowledge question from its sources", typed: ["question", "text"], args: { question: str("Question id", 40), text: str("The answer", 2000), cites: list("Page ids it is drawn from; at least one", 400) },
    run: async (ctx, c, a) => {
      const q = await ctx.db.query("vault_questions").withIndex("by_questionId", (x) => x.eq("tenant", c.tenant).eq("questionId", a.question)).first();
      if (!q || q.login !== c.login) return fail(404, "not_found", `There is no question ${a.question} of yours.`);
      const cites = [...new Set(a.cites as string[])];
      if (!cites.length) return fail(400, "cite_needed", "Name at least one page this comes from.");
      for (const id of cites) if (!(await openPage(ctx, c, id))) return noPage(id);
      const { text, held } = holdSecrets(a.text);
      if (held) return fail(400, "looks_secret", "The answer contains something that looks like a secret. Leave it out.");
      await ctx.db.patch(q._id, { answer: text, answerCites: cites, answeredBy: c.actor, answeredAt: c.now });
      return { ok: true, id: q.questionId, say: "Answered, with its sources." };
    },
  }),
  write({
    name: "know.write", title: "Write an article or a lesson", core: true, typed: ["title"],
    args: {
      title: str("Title", 140), overview: str("One or two sentences that stand on their own", 500), detail: str("The explanation, in Markdown", 20_000), technical: opt(str("Everything, for someone changing the code", 60_000)),
      cites: opt(list("Page ids it is drawn from", 400)), repo: opt(str("Repository, for a lesson with no other source")), kind: opt(pick("Kind", ["article", "lesson", "handbook"])), project: opt(str("Project id")), item: opt(str("The assignment that taught this", 40)),
      roles: opt(list(`Who it is for: ${Object.keys(ROLES).join(", ")}`, 20)), replaces: opt(PAGE),
    },
    run: async (ctx, c, a) => {
      const cites = [...new Set((a.cites ?? []) as string[])];
      const kind = a.kind ?? "article";
      const item = a.item ? await findItem(ctx, c, a.item) : null;
      if (item && "ok" in item) return item;
      const repo = a.repo ? normalizeRepo(a.repo) : item?.repo;
      if (!cites.length && !(kind !== "article" && repo)) return fail(400, "cite_needed", "Name the pages this is drawn from, so readers can check it. A lesson can name its repository instead.");
      const can = await accessOf(ctx, c);
      if (!cites.length && !atLeast(can.get(repo!), "read")) return fail(403, "no_access", `You cannot write about ${repo}: GitHub has not confirmed that you can open it.`);
      const pages: Page[] = [];
      for (const id of cites) { const p = await openPage(ctx, c, id); if (!p) return noPage(id); pages.push(p); }
      const whole = `${a.title}\n${a.overview}\n${a.detail}\n${a.technical ?? ""}`;
      if (holdSecrets(whole).held) return fail(400, "looks_secret", "Something in it looks like a secret. Leave it out.");
      const pageId = `article:${slug(a.title)}`;
      const prior = await ctx.db.query("vault_pages").withIndex("by_pageId", (q) => q.eq("tenant", c.tenant).eq("pageId", pageId)).first();
      if (prior && !mayOpen(prior, can)) return fail(409, "title_taken", "That title is already used. Choose another.");
      const old = a.replaces ? await openPage(ctx, c, a.replaces) : null;
      if (a.replaces && !old) return noPage(a.replaces);
      const body = a.technical || a.detail;
      const facts = {
        repo: cites.length ? "" : repo!, path: "", title: sanitizeOneLine(a.title, 140), kind, lead: sanitizeOneLine(a.overview, 500), sha: `${c.now.toString(36)}`, changedAt: c.now,
        // A person's own words are still only checked once someone else, or they, say so.
        status: "proposed" as const, why: "Written by an agent or teammate and not checked yet.", conflicts: [], codePaths: [], cites: pages.map((p) => ({ pageId: p.pageId, sha: p.sha })),
        citeRepos: [...new Set(pages.flatMap((p) => [p.repo, ...p.citeRepos]).filter(Boolean))], held: 0, minutes: minutesOf(a.detail), roles: ((a.roles ?? []) as string[]).filter((r) => r in ROLES), projectId: a.project ?? item?.projectId, by: c.actor, flagged: undefined, checkedBy: undefined, checkedAt: undefined,
      };
      const searchText = normalizeForSearch(whole).slice(0, 200_000);
      if (prior) await ctx.db.patch(prior._id, facts); else await ctx.db.insert("vault_pages", { tenant: c.tenant, pageId, ...facts });
      const text = await textOf(ctx, c.tenant, pageId);
      if (text) await ctx.db.patch(text._id, { body, detail: a.detail, searchText }); else await ctx.db.insert("vault_texts", { tenant: c.tenant, pageId, body, detail: a.detail, searchText });
      if (old?.by) await ctx.db.patch(old._id, { status: "superseded", supersededBy: pageId, why: `Replaced by “${facts.title}”.`, base: { status: "superseded", why: `Replaced by “${facts.title}”.` } });
      await record(ctx, c, "know.write", { pageId, title: facts.title, itemId: item?.itemId });
      return { ok: true, id: pageId, say: `Saved “${facts.title}” as proposed. A person checks it before it counts as verified.` };
    },
  }),
  write({
    name: "know.check", title: "Say a page is right", person: true, typed: ["page"], args: { page: PAGE },
    ask: async (ctx, c, a) => { const p = await openPage(ctx, c, a.page); return p && { text: `Is “${p.title}” still right?`, why: p.why, link: `/knowledge/page/${encodeURIComponent(p.pageId)}` }; },
    run: async (ctx, c, a) => {
      const p = await openPage(ctx, c, a.page);
      if (!p) return noPage(a.page);
      if (p.status === "superseded") return fail(409, "superseded", "A newer page replaced this one. Check that one instead.");
      const cites = await Promise.all(p.cites.map(async (x) => ({ pageId: x.pageId, sha: (await openPage(ctx, c, x.pageId))?.sha ?? x.sha })));
      await ctx.db.patch(p._id, { status: "verified", why: undefined, flagged: undefined, checkedBy: c.login, checkedAt: c.now, cites, codePaths: p.codePaths.map((x) => ({ ...x, sha: x.now ?? x.sha })) });
      await notify(ctx, c, p.by?.split("/")[0], { kind: "checked", link: `/knowledge/page/${encodeURIComponent(p.pageId)}`, text: `${c.login} checked “${p.title}”. It counts as verified now.` });
      await record(ctx, c, "know.check", { pageId: p.pageId });
      return { ok: true, id: p.pageId, say: `“${p.title}” is verified, checked by you.` };
    },
  }),
  write({
    name: "know.flag", title: "Say a page is wrong or out of date", core: true, typed: ["page", "why"], args: { page: PAGE, why: str("What is wrong", 280) },
    run: async (ctx, c, a) => {
      const p = await openPage(ctx, c, a.page);
      if (!p) return noPage(a.page);
      await ctx.db.patch(p._id, { status: "stale", why: `${c.login}: ${sanitizeOneLine(a.why, 260)}`, flagged: `${c.login}: ${sanitizeOneLine(a.why, 260)}`, checkedBy: undefined, checkedAt: undefined });
      await notify(ctx, c, p.by?.split("/")[0], { kind: "flagged", link: `/knowledge/page/${encodeURIComponent(p.pageId)}`, text: `${c.login} says “${p.title}” is wrong: ${a.why}` });
      await record(ctx, c, "know.flag", { pageId: p.pageId });
      return { ok: true, id: p.pageId, say: "Marked. Readers see your reason until someone fixes or checks it." };
    },
  }),
  write({
    name: "know.note", title: "Write a note on some words", typed: ["page", "text"], args: { page: PAGE, text: str("The note", 1000), quote: str("The words it is about", 600), section: opt(str("Section id", 80)), shared: opt(yes("Let teammates who can open the page see it")) },
    run: async (ctx, c, a) => {
      const p = await openPage(ctx, c, a.page);
      if (!p) return noPage(a.page);
      const id = await ctx.db.insert("vault_notes", { tenant: c.tenant, login: c.login, pageId: p.pageId, quote: sanitizeOneLine(a.quote, 600), section: a.section, text: a.text.trim(), shared: a.shared ?? false, at: c.now });
      return { ok: true, id, say: a.shared ? "Note added. Teammates who can open this page see it." : "Note added. Only you see it." };
    },
  }),
  write({
    name: "know.unnote", title: "Delete your note", typed: ["note"], args: { note: str("Note id", 80) },
    run: async (ctx, c, a) => {
      const id = ctx.db.normalizeId("vault_notes", a.note), n = id && (await ctx.db.get(id));
      if (!n || n.tenant !== c.tenant || n.login !== c.login) return fail(404, "not_found", "There is no such note of yours.");
      await ctx.db.delete(n._id);
      return { ok: true, say: "Note deleted." };
    },
  }),
  write({
    name: "know.bookmark", title: "Keep a page for later", typed: ["page"], args: { page: PAGE, off: opt(yes("Remove it instead")) },
    run: async (ctx, c, a) => {
      const p = await openPage(ctx, c, a.page);
      if (!p) return noPage(a.page);
      await setRead(ctx, c, p, { bookmarkedAt: a.off ? undefined : c.now });
      return { ok: true, say: a.off ? "Removed from your bookmarks." : "Kept for later." };
    },
  }),
  write({
    name: "know.progress", title: "Remember how far you read", typed: ["page", "progress"], args: { page: PAGE, progress: num("0 to 1"), finished: opt(yes("Finished it")) },
    run: async (ctx, c, a) => {
      const p = await openPage(ctx, c, a.page);
      if (!p) return noPage(a.page);
      const progress = Math.min(1, Math.max(0, a.progress));
      await setRead(ctx, c, p, { progress, sha: p.sha, at: c.now, ...(a.finished || progress >= 0.98 ? { finishedAt: c.now } : a.finished === false ? { finishedAt: undefined } : {}) });
      return { ok: true };
    },
  }),
  read({
    name: "know.history", title: "See what you read", args: { q: LOOK, ...paging(200) },
    run: async (ctx, c, a) => {
      const [{ pages }, reads] = await Promise.all([pagesFor(ctx, c), readsOf(ctx, c)]), fits = matcher(a.q);
      const part = partOf(pages.filter((p) => reads.has(p.pageId) && fits(p.title, p.repo, p.path)), (p) => [-reads.get(p.pageId)!.at, p.pageId], a, 200);
      return isFailure(part) ? part : { ok: true, ...factsOf(part), pages: part.rows.map((p) => ({ ...pageRef(p), at: reads.get(p.pageId)!.at, progress: reads.get(p.pageId)!.progress, finished: !!reads.get(p.pageId)!.finishedAt, bookmarked: !!reads.get(p.pageId)!.bookmarkedAt })) };
    },
  }),
  read({
    name: "know.changes", title: "See what changed", core: true, args: { days: opt(num("How many days back; since your last visit if left out")), q: LOOK, ...paging(30) },
    run: async (ctx, c, a) => {
      const [{ pages }, profile, w] = await Promise.all([pagesFor(ctx, c), profileOf(ctx, c), loadWorld(ctx, c)]), fits = matcher(a.q);
      const since = a.days ? c.now - Math.min(90, Math.max(1, a.days)) * DAY_MS : profile?.prevVisitAt ?? c.now - 7 * DAY_MS;
      const part = partOf((await changesFor(ctx, c, since, pages)).filter((p) => fits(p.title, p.repo, p.what, p.lead)), (p) => [-p.at, p.id], a, 30);
      if (isFailure(part)) return part;
      const done = partOf(w.items.filter((i) => i.state === "done" && (i.completedAt ?? 0) > since && fits(i.title, i.completedSummary, i.ownerLogin, i.repo)), byFinish, { limit: 15 });
      if (isFailure(done)) return done;
      // Finished work goes on in done.list.
      return { ok: true, since, pages: part.rows, ...factsOf(part), work: done.rows.map((i) => ({ id: i.itemId, title: i.title, summary: i.completedSummary, by: i.ownerLogin, at: i.completedAt, proof: i.proof?.kind ?? "said", ref: i.proof?.ref })), workTotal: done.total };
    },
  }),
  read({
    name: "know.map", title: "See how the repositories fit together", core: true, args: {},
    run: async (ctx, c) => {
      const [{ pages, can }, sources, w] = await Promise.all([pagesFor(ctx, c), sourcesOf(ctx, c.tenant), loadWorld(ctx, c)]);
      const open = sources.filter((s) => atLeast(can.get(s.repo), "read") && s.state !== "disconnected"), names = new Set(open.map((s) => s.repo));
      return {
        ok: true,
        repos: open.map((s) => {
          const own = pages.filter((p) => p.repo === s.repo);
          return { repo: s.repo, what: s.what ?? own.find((p) => p.kind === "setup")?.lead, areas: s.areas.map((x) => ({ ...x, page: own.find((p) => p.codePaths.some((k) => k.path === x.path || k.path.startsWith(`${x.path}/`)))?.pageId, working: w.files.filter((f) => f.repo === s.repo && f.state === "holding" && f.path.startsWith(`${x.path}/`)).map((f) => f.itemId).filter((v, n, l) => l.indexOf(v) === n) })), pages: own.length, open: w.stack.filter((i) => i.repo === s.repo).length, main: own.find((p) => p.kind === "architecture")?.pageId ?? own.find((p) => p.kind === "setup")?.pageId };
        }),
        // Drawn only from pages this person can open, so a line never hints at a closed repository.
        links: open.flatMap((s) => [...names].filter((n) => n !== s.repo).flatMap((n) => { const via = pages.filter((p) => p.repo === s.repo && p.names?.includes(n)); const best = via.find((p) => p.path === "package.json") ?? via.find((p) => p.kind === "architecture") ?? via[0]; return best ? [{ from: s.repo, to: n, via: best.pageId, title: best.path === "package.json" ? "uses its package" : best.title }] : []; })),
      };
    },
  }),
  read({
    name: "know.sources", title: "See connected repositories", args: {},
    run: async (ctx, c) => {
      const [sources, can] = await Promise.all([looksOf(ctx, c.tenant), accessOf(ctx, c)]);
      return { ok: true, sources: sources.filter((s) => atLeast(can.get(s.repo), "read") || (s.connectedBy === c.login && !can.has(s.repo))).map((s) => ({ repo: s.repo, state: s.state, pages: s.pages, held: s.held, syncedAt: s.syncedAt, headSha: s.headSha, error: s.error, by: s.connectedBy })) };
    },
  }),
  write({
    name: "know.connect", title: "Add a repository to knowledge", core: true, typed: ["repo"], args: { repo: opt(str("Repository name; every repository the GitHub App can open if left out")), dir: opt(str("Read only this folder, for a repository of notes", 200)) },
    run: async (ctx, c, a) => {
      if (!a.repo) {
        await ctx.scheduler.runAfter(0, internal.vaultSync.discover, { tenant: c.tenant, login: c.login });
        await record(ctx, c, "know.connect", { all: true });
        return { ok: true, say: "Looking for every repository the GitHub App and you can both open. They appear as they are read." };
      }
      const repo = normalizeRepo(a.repo);
      if (!/^[a-z0-9._-]+$/i.test(repo)) return fail(400, "bad_repo", "Give only the repository name, without its owner.");
      const s = (await sourcesOf(ctx, c.tenant)).find((x) => x.repo === repo);
      if (s && s.state !== "disconnected" && s.state !== "failed") return { ok: true, repo, say: `${repo} is already connected.` };
      const row = { state: "waiting" as const, dir: a.dir, error: undefined, connectedBy: c.login, connectedAt: c.now, claim: (s?.claim ?? 0) + 1 };
      if (s) await ctx.db.patch(s._id, row); else await ctx.db.insert("vault_sources", { tenant: c.tenant, repo, owner: c.tenant, pages: 0, held: 0, areas: [], ...row });
      await ctx.scheduler.runAfter(0, internal.vaultSync.syncRepo, { tenant: c.tenant, repo });
      await record(ctx, c, "know.connect", { repo });
      return { ok: true, repo, say: `Reading ${repo}. Only people who can open it on GitHub see its pages.` };
    },
  }),
  write({
    name: "know.disconnect", title: "Remove a repository from knowledge", typed: ["repo"], args: { repo: str("Repository name") },
    run: async (ctx, c, a) => {
      const repo = normalizeRepo(a.repo), can = await accessOf(ctx, c);
      const s = (await sourcesOf(ctx, c.tenant)).find((x) => x.repo === repo);
      if (!s || !(atLeast(can.get(repo), "read") || s.connectedBy === c.login)) return fail(404, "not_found", `${repo} is not connected.`);
      if (!atLeast(can.get(repo), "maintain") && s.connectedBy !== c.login) return fail(403, "not_allowed", `Only someone who maintains ${repo}, or whoever connected it, can remove it.`);
      await ctx.db.patch(s._id, { state: "disconnected", pages: 0, held: 0, areas: [], headSha: undefined, claim: s.claim + 1 });
      await ctx.scheduler.runAfter(0, internal.vaultSync.forget, { tenant: c.tenant, repo });
      await record(ctx, c, "know.disconnect", { repo });
      return { ok: true, repo, say: `${repo} is removed. Its pages and anything drawn from them are hidden now.` };
    },
  }),
  write({
    name: "know.refresh", title: "Read a repository again", typed: ["repo"], args: { repo: opt(str("Repository name; only your access is checked if left out")) },
    run: async (ctx, c, a) => {
      if (a.repo) {
        const repo = normalizeRepo(a.repo);
        const s = (await sourcesOf(ctx, c.tenant)).find((x) => x.repo === repo);
        const can = await accessOf(ctx, c);
        if (!s || s.state === "disconnected" || !(atLeast(can.get(repo), "read") || s.connectedBy === c.login)) return fail(404, "not_found", `${repo} is not connected.`);
        if (s.state === "reading" && c.now - (s.startedAt ?? 0) < HOUR_MS / 6) return { ok: true, repo, say: `Already reading ${repo}.` };
        await ctx.scheduler.runAfter(0, internal.vaultSync.syncRepo, { tenant: c.tenant, repo });
        return { ok: true, repo, say: `Reading ${repo} again. Only what changed is fetched.` };
      }
      await ctx.scheduler.runAfter(0, internal.vaultSync.refreshAccess, { tenant: c.tenant, login: c.login });
      return { ok: true, say: "Asking GitHub what you can open." };
    },
  }),
  read({
    name: "start.show", title: "See your first steps", core: true, args: {},
    run: async (ctx, c) => {
      const [{ pages }, reads, profile] = await Promise.all([pagesFor(ctx, c), readsOf(ctx, c), profileOf(ctx, c)]);
      return { ok: true, ...(await startFor(ctx, c, pages, reads, profile)) };
    },
  }),
  write({
    name: "start.role", title: "Say what you do", typed: ["role"], args: { role: pick("Your work", Object.keys(ROLES)) },
    run: async (ctx, c, a) => { await setProfile(ctx, c, { role: a.role }); return { ok: true, role: a.role, say: `Reading is chosen for ${/^[aeiou]/.test(a.role) ? "an" : "a"} ${ROLES[a.role]!.name.toLowerCase()} now.` }; },
  }),
  write({
    name: "start.hide", title: "Hide the first steps", args: { show: opt(yes("Bring them back")) },
    run: async (ctx, c, a) => { await setProfile(ctx, c, { hiddenStart: !a.show }); return { ok: true, say: a.show ? "They are back." : "Hidden. Find them again under Knowledge." }; },
  }),
  write({
    // A page load, not a decision: rolls "since you were last here" forward.
    name: "know.visit", title: "Note a visit", args: {},
    run: async (ctx, c) => {
      const p = await profileOf(ctx, c);
      if (!p) await setProfile(ctx, c, { prevVisitAt: c.now - 7 * DAY_MS });
      else if (c.now - p.lastVisitAt > HOUR_MS / 2) await ctx.db.patch(p._id, { prevVisitAt: p.lastVisitAt, lastVisitAt: c.now });
      return { ok: true, checking: await askAccess(ctx, c) };
    },
  }),
];
