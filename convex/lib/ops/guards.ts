// Safeguards: a mistake corrected twice becomes a rule nobody has to remember.
// Agents gather the evidence and write the rule. A person decides how much it
// may do, and nothing starts by blocking.
import type { Doc } from "../../_generated/dataModel";
import type { QueryCtx } from "../../_generated/server";
import { accessOf, atLeast, openPage, shutRepos as closedRepos, type Level } from "../access";
import { reachOf } from "../shared";
import { getItem, newId, notify, record } from "../coord";
import { DAY_MS } from "../constants";
import { PICTURE } from "../coverage";
import { badRule, BUILTINS, enforcement, LEVEL_NAME, LEVELS, METHOD_NAME, METHODS, missingFor, needsFor, recurring, type Guard, type GuardLevel, type Rule } from "../guards";
import { authorsOf, keptFor, seenByPeople } from "../merging";
import { normalizeFilePath, normalizeRepo, parseActor, sanitizeOneLine } from "../sanitize";
import { holdSecrets, slug } from "../vault";
import { pageRef } from "./context";
import { factsOf, isFailure, paging, partOf } from "./page";
import { fail, list, num, opt, pick, read, rows, str, write, yes, type Caller, type Op } from "./types";
import { findItem, maySee } from "./work";

type Db = { db: QueryCtx["db"] };
const GUARD = str("Safeguard id", 40), REPO = str("Repository name", 100), SHA = str("Full commit id", 64);

const guardsOf = (ctx: Db, c: Caller) => ctx.db.query("guards").withIndex("by_guardId", (q) => q.eq("tenant", c.tenant)).collect();
const correctionsOf = (ctx: Db, c: Caller) => ctx.db.query("corrections").withIndex("by_at", (q) => q.eq("tenant", c.tenant)).collect();
const profilesOf = (ctx: Db, c: Caller) => ctx.db.query("repo_profiles").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect();
const hitsOf = (ctx: Db, c: Caller, id: string, n = 300) => ctx.db.query("guard_hits").withIndex("by_guard", (q) => q.eq("tenant", c.tenant).eq("guardId", id)).order("desc").take(n);

async function findGuard(ctx: Db, c: Caller, id: string): Promise<Guard | null> {
  const g = await ctx.db.query("guards").withIndex("by_guardId", (q) => q.eq("tenant", c.tenant).eq("guardId", id)).first();
  if (!g) return null;
  const shut = await shutRepos(ctx, c);
  return g.repos.some((r) => shut.has(r)) ? null : g;
}
const noGuard = (id: string) => fail(404, "not_found", `There is no safeguard ${id}.`);

/** Corrections quote code, so a connected repository is shut even before it was read. */
const shutRepos = (ctx: Db, c: Caller) => closedRepos(ctx, c, true);

/** Mistakes this person may know about. Everything said about corrections, also a number, starts from these. */
async function openCorrections(ctx: Db, c: Caller) {
  const [all, shut] = await Promise.all([correctionsOf(ctx, c), shutRepos(ctx, c)]);
  return { shut, open: all.filter((r) => !shut.has(r.repo)), closed: new Set(all.filter((r) => shut.has(r.repo)).map((r) => r.cause)) };
}
type Seen = Awaited<ReturnType<typeof openCorrections>>;

/** A trial counts past mistakes wherever they were made. Someone who may not know all of those hears how it went, not how many. */
function trialFor(g: Guard, seen: Seen) {
  if (!g.trial || !seen.closed.has(g.cause)) return g.trial;
  const { caughtPast, totalPast, passedFixed, totalFixed, ...rest } = g.trial;
  return { ...rest, misses: caughtPast < totalPast, complains: passedFixed < totalFixed };
}

/** Changing what a repository enforces needs someone who maintains it. */
async function mayDecide(ctx: Db, c: Caller, repos: string[]): Promise<string | null> {
  const can = await accessOf(ctx, c);
  const need: Level = "maintain";
  const all = repos.length ? repos : (await ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect()).filter((s) => s.state !== "disconnected").map((s) => s.repo);
  if (!all.length) return "Connect a repository first, so GitHub can confirm who maintains it.";
  const missing = all.find((r) => !atLeast(can.get(r), need));
  return missing ? `Only someone who maintains ${missing} on GitHub can decide this.` : null;
}

function correctionView(r: Doc<"corrections">) {
  return { id: r.correctionId, repo: r.repo, ref: r.ref, path: r.path, said: r.said, bad: r.bad, good: r.good, cause: r.cause, kind: r.kind, by: r.by, madeBy: r.madeBy && parseActor(r.madeBy).agent, at: r.at };
}

function guardView(g: Guard, profiles: Doc<"repo_profiles">[], hits: Doc<"guard_hits">[], known: number, seen: Seen) {
  const trial = trialFor(g, seen), mine = new Set(seen.open.map((r) => r.correctionId));
  const required = g.repos.map((r) => profiles.find((p) => p.repo === r)?.required);
  const req = required.every((x) => x === true) ? true : required.some((x) => x === false) ? false : undefined;
  return {
    id: g.guardId, title: g.title, repos: g.repos, cause: g.cause, rootCause: g.rootCause, method: g.method, methodName: METHOD_NAME[g.method] ?? g.method, ladder: g.ladder, rule: g.rule, command: g.command,
    remedy: g.remedy, level: g.level, levelName: LEVEL_NAME[g.level], enforcement: enforcement(g.level, req), trial, by: g.proposedBy, at: g.at, startedAt: g.startedAt, history: g.history, page: g.pageId, known,
    caught: hits.filter((h) => !h.wrong && h.outcome !== "excepted").length, wrong: hits.filter((h) => h.wrong).length, corrections: g.correctionIds.filter((id) => mine.has(id)).length,
    next: LEVELS.map((level) => ({ level, name: LEVEL_NAME[level], missing: missingFor({ ...g, trial }, level, hits) })),
  };
}
const knownOf = async (ctx: Db, c: Caller, id: string) => (await ctx.db.query("guard_known").withIndex("by_guard", (q) => q.eq("tenant", c.tenant).eq("guardId", id)).collect()).filter((k) => k.goneAt === undefined);

/** One commit's checks, and which of them GitHub itself confirmed on that same commit. */
async function changeView(ctx: Db, c: Caller, k: Doc<"change_checks">) {
  const prs = await ctx.db.query("pull_requests").withIndex("by_repo", (q) => q.eq("tenant", c.tenant).eq("repo", k.repo)).order("desc").take(100);
  const pr = prs.find((p) => p.headSha === k.sha) ?? prs.find((p) => k.itemId && p.itemId === k.itemId);
  const run = pr?.checks.find((x) => x.sha === k.sha && x.name === "lattice-safeguards");
  const seen = (pr?.reviews ?? []).filter((r) => r.sha === k.sha && r.by !== pr!.author);
  const names = new Map(BUILTINS.map((b) => [b.id, b.name]));
  const old = !!pr && pr.headSha !== k.sha;
  return {
    repo: k.repo, sha: k.sha, base: k.base, itemId: k.itemId, risk: k.risk, blocked: k.blocked, by: k.by, at: k.at, old, newest: pr?.headSha, pr: pr && { ref: `${pr.repo}#${pr.number}`, url: pr.url, state: pr.state, title: pr.title },
    verified: run ? { state: run.conclusion === "success" ? "passed" : "failed", text: run.conclusion === "success" ? "GitHub ran this on the same revision and it passed." : `GitHub ran this on the same revision: ${run.conclusion}.` } : { state: "reported", text: "Reported from a developer’s machine. GitHub has not confirmed it on this revision." },
    needs: needsFor(k.risk).map((id) => {
      const row = k.rows.find((r) => r.id === id);
      if (id === "review") {
        const ok = k.reviews.some((r) => r.verdict === "pass") || seen.some((r) => r.state === "approved");
        const no = k.reviews.some((r) => r.verdict === "changes") || seen.some((r) => r.state === "changes_requested");
        return { id, name: names.get(id)!, state: no ? "failed" : ok ? "ok" : "open", text: no ? "Changes were asked for." : ok ? "Read by someone other than the author, on this revision." : "Nobody else has read this revision." };
      }
      return { id, name: names.get(id) ?? id, state: row?.state ?? "open", text: row?.text ?? "Not run on this revision." };
    }),
    rows: k.rows.map((r) => ({ ...r, name: names.get(r.id) ?? r.id })), reviews: k.reviews, githubReviews: seen,
  };
}

export const GUARDS: Op[] = [
  read({
    name: "guard.list", title: "See safeguards", core: true, args: { repo: opt(REPO) },
    run: async (ctx, c, a) => {
      const [guards, may, profiles, exceptions] = await Promise.all([guardsOf(ctx, c), openCorrections(ctx, c), profilesOf(ctx, c), ctx.db.query("guard_exceptions").withIndex("by_guard", (q) => q.eq("tenant", c.tenant)).collect()]);
      const mine = guards.filter((g) => !g.repos.some((r) => may.shut.has(r)) && (!a.repo || g.repos.includes(a.repo)));
      const seen = may.open.filter((r) => !a.repo || r.repo === a.repo);
      const views = await Promise.all(mine.map(async (g) => guardView(g, profiles, await hitsOf(ctx, c, g.guardId), (await knownOf(ctx, c, g.guardId)).length, may)));
      const covered = new Set(mine.filter((g) => g.level !== "retired").map((g) => g.cause));
      return {
        ok: true, at: c.now, guards: views.sort((x, y) => Number(y.level === "proposed") - Number(x.level === "proposed") || y.at - x.at),
        patterns: recurring(seen).filter((p) => !covered.has(p.cause)).map((p) => ({ cause: p.cause, times: p.independent, said: p.list.at(-1)!.said, repos: [...new Set(p.list.map((x) => x.repo))], corrections: p.list.map(correctionView) })),
        single: seen.filter((r) => !covered.has(r.cause)).length, exceptions: exceptions.filter((e) => mine.some((g) => g.guardId === e.guardId) && (e.state === "asked" || (e.state === "agreed" && e.until > c.now))).map(exceptionView),
      };
    },
  }),
  read({
    name: "guard.show", title: "Open a safeguard", core: true, typed: ["guard"], args: { guard: GUARD, all: opt(yes("Every place it found something, not only the newest 30")) },
    run: async (ctx, c, a) => {
      const g = await findGuard(ctx, c, a.guard);
      if (!g) return noGuard(a.guard);
      const [profiles, hits, known, may, exceptions, page] = await Promise.all([
        profilesOf(ctx, c), hitsOf(ctx, c, g.guardId), knownOf(ctx, c, g.guardId), openCorrections(ctx, c),
        ctx.db.query("guard_exceptions").withIndex("by_guard", (q) => q.eq("tenant", c.tenant).eq("guardId", g.guardId)).collect(), g.pageId ? openPage(ctx, c, g.pageId) : null,
      ]);
      // The same mistake may also have been corrected in a repository that is closed to this person.
      const past = may.open.filter((r) => r.cause === g.cause);
      return {
        ok: true, guard: guardView(g, profiles, hits, known.length, may), corrections: past.map(correctionView), since: past.filter((r) => g.startedAt && r.at > g.startedAt).length,
        hits: hits.slice(0, a.all ? 300 : 30).map((h) => ({ id: h._id as string, repo: h.repo, sha: h.sha, path: h.path, line: h.line, outcome: h.outcome, wrong: h.wrong, by: h.actor, at: h.at })),
        known: known.slice(0, 50).map((k) => ({ repo: k.repo, path: k.path })), totals: { hits: hits.length, moreHits: hits.length === 300, known: known.length }, exceptions: exceptions.map(exceptionView), page: page && pageRef(page), mayDecide: (await mayDecide(ctx, c, g.repos)) === null,
      };
    },
  }),
  write({
    name: "guard.correct", title: "Record a correction", core: true, typed: ["repo", "cause", "said"],
    args: { repo: REPO, cause: str("Short name for the underlying mistake; the same mistake gets the same name", 60), said: str("What was wrong and what is right", 400), ref: str("Where it was corrected: a pull request link or a commit", 240), path: opt(str("File", 300)), bad: opt(str("The wrong code", 2000)), good: opt(str("The corrected code", 2000)), madeBy: opt(str("Actor that made the mistake", 100)), regression: opt(yes("It broke something that worked before")), item: opt(str("Assignment id", 40)) },
    run: async (ctx, c, a) => {
      const repo = normalizeRepo(a.repo), cause = slug(a.cause);
      const shut = await shutRepos(ctx, c);
      if (shut.has(repo)) return fail(404, "not_found", `There is no repository ${repo}.`);
      const item = a.item ? await findItem(ctx, c, a.item) : null;
      if (item && "ok" in item) return item;
      const [bad, good, said] = [a.bad, a.good, a.said].map((t) => (t ? holdSecrets(t).text : undefined));
      const rows = (await openCorrections(ctx, c)).open;
      const same = rows.find((r) => r.cause === cause && r.repo === repo && r.ref === a.ref && r.path === a.path);
      if (same) return { ok: true, id: same.correctionId, times: recurring(rows).find((x) => x.cause === cause)?.independent ?? 1, say: "Already recorded." };
      const correctionId = newId("c");
      await ctx.db.insert("corrections", { tenant: c.tenant, correctionId, repo, ref: a.ref, path: a.path && normalizeFilePath(a.path), said: sanitizeOneLine(said!, 400), bad, good, cause, kind: a.regression ? "regression" : "correction", by: c.login, madeBy: a.madeBy, itemId: item?.itemId, at: c.now });
      await record(ctx, c, "guard.correct", { repo, cause, correctionId });
      const now = recurring((await openCorrections(ctx, c)).open).find((x) => x.cause === cause);
      const covers = (await guardsOf(ctx, c)).filter((g) => g.cause === cause && g.level !== "retired"), guard = covers.find((g) => !g.repos.some((r) => shut.has(r))) ?? covers[0], owner = guard?.proposedBy.split("/")[0];
      // Whoever proposed it may not be allowed to know where it happened again.
      if (guard?.startedAt && !(await shutRepos(ctx, { ...c, login: owner! })).has(repo)) await notify(ctx, c, owner, { kind: "recurred", evenSelf: true, link: `/safeguards/${guard.guardId}`, text: `“${guard.title}” did not stop this from happening again in ${repo}. Look at the rule.` });
      const seen = guard && !guard.repos.some((r) => shut.has(r));
      return { ok: true, id: correctionId, times: now?.independent ?? 1, guard: seen ? guard.guardId : undefined, say: seen ? `Recorded. A safeguard already covers this: “${guard.title}”.` : now ? `Recorded. This has now been corrected on ${now.independent} separate changes. Propose a safeguard with guard.propose.` : "Recorded. If it happens again somewhere else, Lattice suggests a safeguard." };
    },
  }),
  write({
    name: "guard.propose", title: "Propose a safeguard", core: true, typed: ["title"],
    args: {
      title: str("What it stops, in plain words", 120), cause: str("The cause name used in the corrections", 60), repos: list("Repositories it is for", 100), rootCause: str("Why the mistake keeps happening", 600),
      method: pick("Strongest method that works", METHODS), ladder: rows("Every stronger method you ruled out: {method, why}"), remedy: str("What to do instead", 400),
      paths: opt(list("Files the rule reads, such as src/**/*.ts", 200)), pattern: opt(str("Regular expression for the wrong line", 400)), fix: opt(str("Replacement, only when one answer is right", 400)), command: opt(str("Command that must pass, for a type, a test or a model", 300)), page: opt(str("Knowledge page that explains it", 400)),
    },
    run: async (ctx, c, a) => {
      const cause = slug(a.cause), repos = [...new Set((a.repos as string[]).map(normalizeRepo))].filter(Boolean), shut = await shutRepos(ctx, c);
      if (!repos.length || repos.some((r) => shut.has(r))) return fail(400, "bad_repo", "Name at least one repository you can open.");
      const past = recurring((await openCorrections(ctx, c)).open).find((x) => x.cause === cause);
      if (!past) return fail(409, "one_time", "A safeguard needs the same mistake corrected on at least two separate changes. Record corrections first.");
      const stronger = METHODS.slice(0, METHODS.indexOf(a.method));
      const ladder = (a.ladder as Array<Record<string, unknown>>).map((x) => ({ method: String(x.method ?? ""), verdict: "ruled out", why: sanitizeOneLine(String(x.why ?? ""), 300) }));
      const skipped = stronger.filter((m) => m !== "formal" && !ladder.some((l) => l.method === m && l.why));
      if (skipped.length) return fail(400, "ladder", `Say why a stronger method does not work first: ${skipped.map((m) => METHOD_NAME[m]!.toLowerCase()).join("; ")}.`, { missing: skipped });
      const rule: Rule | undefined = a.pattern ? { pattern: a.pattern, paths: a.paths ?? [], message: sanitizeOneLine(a.remedy, 400), fix: a.fix } : undefined;
      const wrong = rule && badRule(rule);
      if (wrong) return fail(400, "bad_rule", wrong);
      if (a.method !== "doc" && !rule && !a.command) return fail(400, "nothing_to_run", "Give a pattern, or a command that fails on the mistake.");
      if (a.page && !(await openPage(ctx, c, a.page))) return fail(404, "not_found", `There is no page ${a.page} that you can open.`);
      const prior = (await guardsOf(ctx, c)).find((g) => g.cause === cause && g.level !== "retired" && g.repos.some((r) => repos.includes(r)));
      // It holds in a repository they can open, so they hear that much. Its name may speak of one they cannot.
      if (prior?.repos.some((r) => shut.has(r))) return fail(409, "exists", "A safeguard you cannot open already covers this here. Ask someone who maintains the repository.");
      if (prior) return fail(409, "exists", `“${prior.title}” already covers this.`, { guard: prior.guardId });
      const guardId = newId("g");
      await ctx.db.insert("guards", {
        tenant: c.tenant, guardId, title: sanitizeOneLine(a.title, 120), repos, cause, correctionIds: past.list.map((x) => x.correctionId), rootCause: sanitizeOneLine(a.rootCause, 600), method: a.method,
        ladder: [...ladder, { method: a.method, verdict: "chosen", why: sanitizeOneLine(a.remedy, 300) }], rule, command: a.command, remedy: sanitizeOneLine(a.remedy, 400), pageId: a.page, level: "proposed", history: [{ by: c.actor, text: "Proposed it", at: c.now }], proposedBy: c.actor, at: c.now,
      });
      await notify(ctx, c, c.login, { kind: "guard", evenSelf: true, needsYou: true, link: `/safeguards/${guardId}`, text: `Your agent proposes a safeguard: “${sanitizeOneLine(a.title, 120)}”. It does nothing until you start it.` });
      await record(ctx, c, "guard.propose", { guardId, cause, repos });
      return { ok: true, id: guardId, say: "Proposed. Prove it with lattice-guard prove, then a person can start it. It does nothing yet." };
    },
  }),
  write({
    name: "guard.trial", title: "Report how a safeguard did when tried", core: true, typed: ["guard"],
    args: { guard: GUARD, repo: REPO, sha: SHA, caughtPast: num("Past mistakes it finds"), totalPast: num("Past mistakes tried"), passedFixed: num("Corrected examples it accepts"), totalFixed: num("Corrected examples tried"), known: rows("Places that already break it: {path, print}"), scanned: num("Files read"), newStopped: yes("A new violation was found while old ones were left alone"), brokeOnce: yes("It failed on the mistake"), cleanRuns: num("Clean passes in a row") },
    run: async (ctx, c, a) => {
      const g = await findGuard(ctx, c, a.guard), repo = normalizeRepo(a.repo);
      if (!g || !g.repos.includes(repo)) return noGuard(a.guard);
      if (!/^[0-9a-f]{40}$/.test(a.sha)) return fail(400, "bad_sha", "Give the full commit id the trial ran on.");
      const have = await ctx.db.query("guard_known").withIndex("by_guard", (q) => q.eq("tenant", c.tenant).eq("guardId", g.guardId).eq("repo", repo)).collect();
      const found = (a.known as any[]).map((k) => ({ path: normalizeFilePath(String(k.path ?? "")), print: String(k.print ?? "").slice(0, 80) })).filter((k) => k.path && k.print);
      // Once it has started, the list of old places only shrinks: a new one is a violation.
      if (!g.startedAt) {
        for (const k of have) await ctx.db.delete(k._id);
        for (const k of found) await ctx.db.insert("guard_known", { tenant: c.tenant, guardId: g.guardId, repo, ...k, at: c.now });
      } else for (const k of have) if (k.goneAt === undefined && !found.some((f) => f.path === k.path && f.print === k.print)) await ctx.db.patch(k._id, { goneAt: c.now });
      const n = (x: number) => Math.max(0, Math.round(x));
      await ctx.db.patch(g._id, {
        trial: { caughtPast: n(a.caughtPast), totalPast: n(a.totalPast), passedFixed: n(a.passedFixed), totalFixed: n(a.totalFixed), known: found.length, falseAlarms: 0, scanned: n(a.scanned), newStopped: a.newStopped, brokeOnce: a.brokeOnce, cleanRuns: n(a.cleanRuns), by: c.actor, sha: a.sha, at: c.now },
        history: [...g.history, { by: c.actor, text: `Tried it on ${repo} at ${a.sha.slice(0, 7)}: ${n(a.caughtPast) < n(a.totalPast) ? "missed some of the past mistakes" : "found every past mistake"}`, at: c.now }].slice(-40),
      });
      await record(ctx, c, "guard.trial", { guardId: g.guardId, sha: a.sha });
      return { ok: true, id: g.guardId, say: `Recorded. ${found.length ? `${found.length} old ${found.length === 1 ? "place is" : "places are"} left alone; only new ones count.` : "Nothing breaks it today."}` };
    },
  }),
  write({
    name: "guard.level", title: "Decide what a safeguard may do", person: true, typed: ["guard", "level"], args: { guard: GUARD, level: pick("How much it may do: observe counts only, advise tells the agent, fix changes the line, block fails the check, retired switches it off, proposed leaves it undecided again", [...LEVELS, "retired", "proposed"]), why: opt(str("Reason", 200)) },
    ask: async (ctx, c, a) => {
      const g = await findGuard(ctx, c, a.guard);
      const what: Record<string, string> = { observe: "start counting, without interrupting anyone", advise: "advise agents", fix: "fix lines by itself", block: "block changes", retired: "be switched off", proposed: "wait for a decision again" };
      return g && { text: `Should “${g.title}” ${what[a.level]}?`, why: a.why ?? g.rootCause, link: `/safeguards/${g.guardId}` };
    },
    run: async (ctx, c, a) => {
      const g = await findGuard(ctx, c, a.guard);
      if (!g) return noGuard(a.guard);
      const no = await mayDecide(ctx, c, g.repos);
      if (no) return fail(403, "not_allowed", no);
      const level = a.level as GuardLevel;
      if (g.level === level) return { ok: true, id: g.guardId, level, say: `It already ${LEVEL_NAME[level].toLowerCase()}.` };
      const hits = await hitsOf(ctx, c, g.guardId), missing = missingFor({ ...g, trial: trialFor(g, await openCorrections(ctx, c)) }, level, hits);
      if (missing.length) return fail(409, "not_proved", missing.join(" "), { missing });
      await ctx.db.patch(g._id, { level, startedAt: level === "proposed" ? undefined : g.startedAt ?? (level === "retired" ? undefined : c.now), history: [...g.history, { by: c.actor, text: `${LEVEL_NAME[g.level]} → ${LEVEL_NAME[level]}${a.why ? `: ${sanitizeOneLine(a.why, 200)}` : ""}`, at: c.now }].slice(-40) });
      await notify(ctx, c, g.proposedBy.split("/")[0], { kind: "guard", link: `/safeguards/${g.guardId}`, text: `${c.login}: “${g.title}” now ${LEVEL_NAME[level].toLowerCase()}.` });
      await record(ctx, c, "guard.level", { guardId: g.guardId, from: g.level, to: level });
      const profiles = await profilesOf(ctx, c);
      const required = g.repos.every((r) => profiles.find((p) => p.repo === r)?.required === true) ? true : g.repos.some((r) => profiles.find((p) => p.repo === r)?.required === false) ? false : undefined;
      const back = missingFor({ ...g, level }, g.level, hits).length === 0;
      return { ok: true, id: g.guardId, level, say: level === "proposed" ? `“${g.title}” waits for a decision again.` : `“${g.title}” ${level === "block" ? `may block now. ${enforcement(level, required).text}` : { observe: "is counting.", advise: "tells agents now. Nothing is stopped.", fix: "fixes lines by itself now, and says so.", retired: "is switched off." }[level]}`, ...(back ? { undo: { op: "guard.level", args: { guard: g.guardId, level: g.level } } } : {}) };
    },
  }),
  write({
    name: "guard.wrong", title: "Say a safeguard was wrong here", typed: ["hit", "why"], args: { hit: str("Hit id", 80), why: str("Why this line is fine", 280) },
    run: async (ctx, c, a) => {
      const id = ctx.db.normalizeId("guard_hits", a.hit), h = id && (await ctx.db.get(id));
      if (!h || h.tenant !== c.tenant || (await shutRepos(ctx, c)).has(h.repo)) return fail(404, "not_found", "There is no such hit.");
      if (!h.wrong) await ctx.db.patch(h._id, { wrong: { by: c.actor, why: sanitizeOneLine(a.why, 280), at: c.now } });
      const g = await findGuard(ctx, c, h.guardId);
      if (g) await notify(ctx, c, g.proposedBy.split("/")[0], { kind: "guard", link: `/safeguards/${g.guardId}`, text: `“${g.title}” was wrong about ${h.path}: ${a.why}` });
      return { ok: true, say: "Noted. It cannot be given more power until the rule is corrected." };
    },
  }),
  write({
    name: "guard.except", title: "Ask for an exception", core: true, typed: ["guard", "path", "why"], args: { guard: GUARD, repo: REPO, path: str("File", 300), why: str("Why this one is different", 280), days: opt(num("How long, up to 90 days; 30 if left out")) },
    run: async (ctx, c, a) => {
      const g = await findGuard(ctx, c, a.guard), repo = normalizeRepo(a.repo), path = normalizeFilePath(a.path);
      if (!g || !g.repos.includes(repo)) return noGuard(a.guard);
      const rows = await ctx.db.query("guard_exceptions").withIndex("by_guard", (q) => q.eq("tenant", c.tenant).eq("guardId", g.guardId)).collect();
      const same = rows.find((e) => e.repo === repo && e.path === path && (e.state === "asked" || (e.state === "agreed" && e.until > c.now)));
      if (same) return { ok: true, id: same.exceptionId, state: same.state, say: same.state === "asked" ? "Already asked. Not decided yet." : "There is already an exception for this file." };
      const exceptionId = newId("e"), days = Math.min(90, Math.max(1, Math.round(a.days ?? 30)));
      await ctx.db.insert("guard_exceptions", { tenant: c.tenant, exceptionId, guardId: g.guardId, repo, path, why: sanitizeOneLine(a.why, 280), until: c.now + days * DAY_MS, by: c.actor, state: "asked", at: c.now });
      const deciders = (await ctx.db.query("repo_access").withIndex("by_repo", (q) => q.eq("tenant", c.tenant).eq("repo", repo)).collect()).filter((r) => atLeast(r.level, "maintain")).map((r) => r.login);
      for (const to of deciders.length ? deciders : [c.login]) await notify(ctx, c, to, { kind: "exception", needsYou: true, evenSelf: true, link: `/safeguards/${g.guardId}`, text: `An exception to “${g.title}” is asked for ${path}: ${a.why}` });
      return { ok: true, id: exceptionId, state: "asked", say: `Asked for ${days} days. The safeguard still applies until a person agrees.` };
    },
  }),
  write({
    name: "guard.decide", title: "Decide about an exception", person: true, typed: ["exception", "answer"], args: { exception: str("Exception id", 40), answer: pick("Decision; reopen takes one back", ["agree", "refuse", "reopen"]) },
    ask: async (ctx, c, a) => {
      const e = await ctx.db.query("guard_exceptions").withIndex("by_exceptionId", (q) => q.eq("tenant", c.tenant).eq("exceptionId", a.exception)).first(), g = e && (await findGuard(ctx, c, e.guardId));
      return g ? { text: a.answer === "reopen" ? `Should the exception for ${e!.path} be decided again?` : `Should ${e!.path} be ${a.answer === "agree" ? "excepted from" : "refused an exception to"} “${g.title}”?`, why: e!.why, link: `/safeguards/${g.guardId}` } : null;
    },
    run: async (ctx, c, a) => {
      const e = await ctx.db.query("guard_exceptions").withIndex("by_exceptionId", (q) => q.eq("tenant", c.tenant).eq("exceptionId", a.exception)).first();
      if (!e || !(await findGuard(ctx, c, e.guardId))) return fail(404, "not_found", "There is no such exception.");
      const no = await mayDecide(ctx, c, [e.repo]);
      if (no) return fail(403, "not_allowed", no);
      if (a.answer === "reopen") {
        await ctx.db.patch(e._id, { state: "asked", decidedBy: undefined, decidedAt: undefined });
        if (e.state !== "asked") await record(ctx, c, "guard.decide", { guardId: e.guardId, path: e.path, state: "asked" });
        return { ok: true, state: "asked", say: "Not decided again. The safeguard applies until it is." };
      }
      if (e.state !== "asked") return { ok: true, state: e.state, say: "Already decided." };
      const state = a.answer === "agree" ? ("agreed" as const) : ("refused" as const);
      await ctx.db.patch(e._id, { state, decidedBy: c.login, decidedAt: c.now });
      await notify(ctx, c, e.by.split("/")[0], { kind: "exception", link: `/safeguards/${e.guardId}`, text: `${c.login} ${state} to the exception for ${e.path}.` });
      await record(ctx, c, "guard.decide", { guardId: e.guardId, path: e.path, state });
      return { ok: true, state, say: state === "agreed" ? `Agreed until ${new Date(e.until).toLocaleDateString("en-GB", { day: "numeric", month: "short", timeZone: "UTC" })}. It ends by itself.` : "Refused. The safeguard still applies.", undo: { op: "guard.decide", args: { exception: e.exceptionId, answer: "reopen" } } };
    },
  }),
  read({
    name: "guard.profile", title: "See what a repository expects", core: true, typed: ["repo"], args: { repo: opt(str("Repository name; the organization’s defaults if left out", 100)) },
    run: async (ctx, c, a) => {
      const repo = a.repo ? normalizeRepo(a.repo) : "", shut = await shutRepos(ctx, c);
      if (repo && shut.has(repo)) return fail(404, "not_found", `There is no repository ${repo}.`);
      const rows = await profilesOf(ctx, c), p = rows.find((r) => r.repo === repo), org = rows.find((r) => r.repo === "");
      const level = (id: string): GuardLevel => p?.levels.find((l) => l.id === id)?.level ?? org?.levels.find((l) => l.id === id)?.level ?? "observe";
      const sources = await ctx.db.query("vault_sources").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect(), can = await accessOf(ctx, c);
      return {
        ok: true, repo, revision: p?.updatedAt ?? 0, updatedBy: p?.updatedBy, mayDecide: (await mayDecide(ctx, c, repo ? [repo] : [])) === null, required: p?.required, requiredCheckedAt: p?.requiredCheckedAt,
        checks: BUILTINS.map((b) => ({ ...b, level: level(b.id), levelName: LEVEL_NAME[level(b.id)], from: p?.levels.some((l) => l.id === b.id) ? "repo" : org?.levels.some((l) => l.id === b.id) ? "org" : "start", enforcement: enforcement(level(b.id), p?.required) })),
        commands: p?.commands ?? [], bounds: p?.bounds ?? [], risk: p?.risk ?? [], debt: p?.debt ?? [], repos: [...new Set([...rows.map((r) => r.repo).filter((r) => r && !shut.has(r)), ...sources.filter((s) => atLeast(can.get(s.repo), "read") && s.state !== "disconnected").map((s) => s.repo)])].sort(),
      };
    },
  }),
  write({
    name: "guard.set", title: "Change what a repository expects", person: true, typed: ["repo"],
    args: { repo: opt(str("Repository name; the organization’s defaults if left out", 100)), check: opt(pick("A built-in check", BUILTINS.map((b) => b.id))), level: opt(pick("How much it may do", ["observe", "advise", "block"])), commands: opt(list("Commands that must pass", 300)), bounds: opt(rows("Boundaries: {from, never, why}")), risk: opt(rows("Risky places: {path, why}")), debt: opt(list("Known debt, in plain words", 300)) },
    settles: async (_ctx, _c, asked, did) => ["repo", "check", "level", "commands", "bounds", "risk", "debt"].every((k) => JSON.stringify(asked[k]) === JSON.stringify(did[k])),
    ask: async (ctx, c, a) => a.repo && (await shutRepos(ctx, c)).has(normalizeRepo(a.repo)) ? null : ({ text: a.check ? `Should “${BUILTINS.find((b) => b.id === a.check)!.name}” ${({ observe: "only count", advise: "advise", block: "block" } as Record<string, string>)[a.level] ?? "change"} in ${a.repo || "every repository without its own choice"}?` : `Should what ${a.repo || "every repository"} expects be changed?`, why: a.commands ? `Commands that must pass: ${a.commands.join(", ")}` : undefined, link: `/safeguards/repos/${a.repo ?? ""}` }),
    run: async (ctx, c, a) => {
      const repo = a.repo ? normalizeRepo(a.repo) : "";
      const no = await mayDecide(ctx, c, repo ? [repo] : []);
      if (no) return fail(403, "not_allowed", no);
      if (!!a.check !== !!a.level) return fail(400, "bad_argument", "Give both the check and how much it may do.");
      if (!repo && a.level === "block") return fail(409, "no_blanket", "A default never blocks. Choose repositories one at a time, so nobody’s work stops without a decision about that repository.");
      const p = (await profilesOf(ctx, c)).find((r) => r.repo === repo);
      const text = (x: unknown, max = 300) => sanitizeOneLine(String(x ?? ""), max);
      const next = {
        levels: a.check ? [...(p?.levels ?? []).filter((l) => l.id !== a.check), { id: a.check as string, level: a.level as GuardLevel }] : p?.levels ?? [],
        commands: a.commands ?? p?.commands ?? [], bounds: a.bounds ? (a.bounds as any[]).map((b) => ({ from: text(b.from), never: text(b.never), why: text(b.why) })).filter((b) => b.from && b.never) : p?.bounds ?? [],
        risk: a.risk ? (a.risk as any[]).map((r) => ({ path: text(r.path), why: text(r.why) })).filter((r) => r.path) : p?.risk ?? [], debt: a.debt ?? p?.debt ?? [], updatedBy: c.actor, updatedAt: c.now,
      };
      if (p) await ctx.db.patch(p._id, next); else await ctx.db.insert("repo_profiles", { tenant: c.tenant, repo, ...next });
      await record(ctx, c, "guard.set", { repo, check: a.check, level: a.level });
      return { ok: true, repo, say: a.check ? `${BUILTINS.find((b) => b.id === a.check)!.name}: ${LEVEL_NAME[a.level as GuardLevel].toLowerCase()}${repo ? ` in ${repo}` : ", unless a repository says otherwise"}. ${enforcement(a.level, p?.required).text}` : "Saved." };
    },
  }),
  read({
    // Everything the runner needs for one repository, in one answer.
    name: "guard.bundle", title: "Get the rules for a repository", typed: ["repo"], args: { repo: REPO },
    run: async (ctx, c, a) => {
      const repo = normalizeRepo(a.repo);
      const shut = await shutRepos(ctx, c);
      if (shut.has(repo)) return fail(404, "not_found", `There is no repository ${repo}.`);
      const [guards, profiles, exceptions, corrections] = await Promise.all([guardsOf(ctx, c), profilesOf(ctx, c), ctx.db.query("guard_exceptions").withIndex("by_guard", (q) => q.eq("tenant", c.tenant)).collect(), correctionsOf(ctx, c)]);
      const p = profiles.find((r) => r.repo === repo), org = profiles.find((r) => r.repo === "");
      const mine = guards.filter((g) => g.repos.includes(repo) && g.level !== "retired");
      return {
        ok: true, repo, checks: Object.fromEntries(BUILTINS.map((b) => [b.id, p?.levels.find((l) => l.id === b.id)?.level ?? org?.levels.find((l) => l.id === b.id)?.level ?? "observe"])),
        commands: p?.commands ?? [], bounds: p?.bounds ?? [], risk: p?.risk ?? [], /** What change.report understands here beyond the results. */ takes: ["files", "pictures"],
        // The rule holds here, so it is given in full. Its name and author may belong to a repository that is closed to the caller.
        guards: await Promise.all(mine.map(async (g) => ({ id: g.guardId, ...(g.repos.some((r) => shut.has(r)) ? { title: `A rule for ${repo}` } : { title: g.title, by: g.proposedBy }), level: g.level, rule: g.rule, command: g.command, remedy: g.remedy, known: (await knownOf(ctx, c, g.guardId)).filter((k) => k.repo === repo).map((k) => ({ path: k.path, print: k.print })), exceptions: exceptions.filter((e) => e.guardId === g.guardId && e.repo === repo && e.state === "agreed" && e.until > c.now).map((e) => ({ path: e.path, until: e.until })), past: corrections.filter((r) => r.cause === g.cause && !shut.has(r.repo) && (r.bad || r.good)).map((r) => ({ path: r.path, bad: r.bad, good: r.good })) }))),
      };
    },
  }),
  write({
    name: "change.report", title: "Report the checks for one revision", core: true, typed: ["repo", "sha"],
    args: { repo: REPO, sha: SHA, base: SHA, item: opt(str("Assignment id", 40)), risk: pick("How risky the change is", ["low", "normal", "high"]), rows: rows("Results: {id, state: ok|open|failed|note, text}"), hits: opt(rows("Safeguard hits: {guard, path, line, print, outcome}")), files: opt(list("Every file the change touches; without them a person has to look before an agent may merge", 400)), pictures: opt(rows("Screens before and after: {before, after, where}, links")) },
    run: async (ctx, c, a) => {
      const repo = normalizeRepo(a.repo);
      if ((await shutRepos(ctx, c)).has(repo)) return fail(404, "not_found", `There is no repository ${repo}.`);
      if (![a.sha, a.base].every((s) => /^[0-9a-f]{40}$/.test(s))) return fail(400, "bad_sha", "Give full commit ids. A check counts for one exact revision.");
      const item = a.item ? await findItem(ctx, c, a.item) : null;
      if (item && "ok" in item) return item;
      const pictures = ((a.pictures ?? []) as any[]).slice(0, 40).map((x) => ({ before: String(x.before ?? ""), after: String(x.after ?? ""), ...(x.where ? { where: sanitizeOneLine(String(x.where), 120) } : {}) }));
      if (pictures.some((x) => ![x.before, x.after].every((l) => l.length <= 400 && PICTURE.test(l)))) return fail(400, "bad_link", "Give each picture as two https links, before and after.");
      const profiles = await profilesOf(ctx, c), p = profiles.find((r) => r.repo === repo), org = profiles.find((r) => r.repo === "");
      const guards = new Map((await guardsOf(ctx, c)).filter((g) => g.repos.includes(repo)).map((g) => [g.guardId, g]));
      // Levels come from the server, never from the report.
      const levelOf = (id: string): GuardLevel => guards.get(id)?.level ?? p?.levels.find((l) => l.id === id)?.level ?? org?.levels.find((l) => l.id === id)?.level ?? "observe";
      const known = new Set([...BUILTINS.map((b) => b.id), ...guards.keys()]);
      const results = (a.rows as any[]).filter((r) => known.has(String(r.id)) && r.id !== "review").slice(0, 100).map((r) => ({ id: String(r.id), state: (["ok", "open", "failed", "note"].includes(r.state) ? r.state : "open") as "ok" | "open" | "failed" | "note", text: sanitizeOneLine(String(r.text ?? ""), 400), level: levelOf(String(r.id)) }));
      const blocked = results.some((r) => r.level === "block" && r.state === "failed");
      const row = await ctx.db.query("change_checks").withIndex("by_sha", (q) => q.eq("tenant", c.tenant).eq("repo", repo).eq("sha", a.sha)).first();
      const facts = { base: a.base, itemId: item?.itemId ?? row?.itemId, risk: a.risk, rows: results, blocked, by: c.actor, at: c.now,
        kept: a.files ? keptFor(a.files, p?.risk) : undefined, visible: (a.files && seenByPeople(a.files)) || !["note", undefined].includes(results.find((r) => r.id === "ui_proof")?.state), pictures: pictures.length ? pictures : undefined };
      if (row) await ctx.db.patch(row._id, facts); else await ctx.db.insert("change_checks", { tenant: c.tenant, repo, sha: a.sha, reviews: [], ...facts });
      for (const h of ((a.hits ?? []) as any[]).slice(0, 200)) {
        const g = guards.get(String(h.guard));
        if (!g || g.level === "proposed" || g.level === "retired") continue;
        const print = String(h.print ?? "").slice(0, 80), path = normalizeFilePath(String(h.path ?? ""));
        const seen = (await hitsOf(ctx, c, g.guardId)).some((x) => x.repo === repo && x.path === path && x.print === print && x.sha === a.sha);
        const outcome = h.outcome === "excepted" ? "excepted" : h.outcome === "fixed" && g.level === "fix" ? "fixed" : ({ observe: "counted", advise: "advised", fix: "advised", block: "blocked" } as const)[g.level as "observe"];
        if (!seen && path && print) await ctx.db.insert("guard_hits", { tenant: c.tenant, guardId: g.guardId, repo, sha: a.sha, path, line: Math.max(0, Math.round(Number(h.line) || 0)), print, outcome, actor: c.actor, at: c.now });
      }
      await record(ctx, c, "change.report", { repo, sha: a.sha, itemId: item?.itemId, blocked });
      const open = needsFor(a.risk).filter((id) => id !== "review" && results.find((r) => r.id === id)?.state !== "ok");
      return { ok: true, sha: a.sha, blocked, say: blocked ? "Recorded. A blocking check failed; fix it before this merges." : open.length ? `Recorded. Still open: ${open.map((id) => BUILTINS.find((b) => b.id === id)!.name.toLowerCase()).join(", ")}.` : "Recorded. An independent review of this exact revision is next." };
    },
  }),
  read({
    name: "change.show", title: "See the checks for a change", core: true, args: { repo: opt(REPO), sha: opt(SHA), item: opt(str("Assignment id", 40)), ...paging(20) },
    run: async (ctx, c, a) => {
      const shut = await shutRepos(ctx, c), can = await maySee(ctx, c);
      const found = a.item ? await ctx.db.query("change_checks").withIndex("by_item", (q) => q.eq("tenant", c.tenant).eq("itemId", a.item)).collect()
        : a.sha && a.repo ? await ctx.db.query("change_checks").withIndex("by_sha", (q) => q.eq("tenant", c.tenant).eq("repo", normalizeRepo(a.repo)).eq("sha", a.sha)).collect()
          : await ctx.db.query("change_checks").withIndex("by_at", (q) => q.eq("tenant", c.tenant)).order("desc").take(400);
      const part = partOf(found.filter((k) => !shut.has(k.repo)), (k) => [-k.at, k._id], a, 20);
      if (isFailure(part)) return part;
      return { ok: true, ...factsOf(part), ...(!a.item && !a.sha && found.length === 400 ? { newestOnly: 400 } : {}), changes: await Promise.all(part.rows.map(async (k) => { const view = await changeView(ctx, c, k); return { ...view, title: (k.itemId && can(k.itemId) && (await getItem(ctx, c.tenant, k.itemId))?.title) || view.pr?.title }; })) };
    },
  }),
  write({
    name: "change.review", title: "Review one exact revision", core: true, typed: ["repo", "sha", "verdict"], args: { repo: REPO, sha: SHA, verdict: pick("Your view", ["pass", "changes"]), note: str("What you checked and what you found", 1000) },
    run: async (ctx, c, a) => {
      const repo = normalizeRepo(a.repo);
      const k = (await shutRepos(ctx, c)).has(repo) ? null : await ctx.db.query("change_checks").withIndex("by_sha", (q) => q.eq("tenant", c.tenant).eq("repo", repo).eq("sha", a.sha)).first();
      if (!k) return fail(404, "not_found", "Nothing was reported for that exact revision. Run lattice-guard on it first.");
      const item = k.itemId ? await getItem(ctx, c.tenant, k.itemId) : null;
      // Whoever did any part of it, also long ago, cannot judge it.
      const made = await authorsOf(ctx, item, k);
      if (made.has(c.actor) || (c.person && item?.ownerLogin === c.login)) return fail(403, "not_independent", "You worked on this change. Someone else, or a different agent, has to review it.");
      const view = await changeView(ctx, c, k);
      if (view.old) return fail(409, "old_revision", `There are newer commits. Review ${view.newest!.slice(0, 7)} instead.`, { newest: view.newest });
      const rows = k.reviews.filter((r) => r.by !== c.actor);
      await ctx.db.patch(k._id, { reviews: [...rows, { by: c.actor, login: c.login, person: c.person, verdict: a.verdict, note: sanitizeOneLine(a.note, 1000), at: c.now }] });
      await notify(ctx, c, item?.ownerLogin ?? k.by.split("/")[0], { kind: "review", itemId: item?.itemId, needsYou: a.verdict === "changes", evenSelf: true, text: `${c.login}’s ${parseActor(c.actor).agent} ${a.verdict === "pass" ? "reviewed" : "asks for changes on"} ${repo} ${a.sha.slice(0, 7)}: ${a.note}` });
      await record(ctx, c, "change.review", { repo, sha: a.sha, itemId: k.itemId, verdict: a.verdict });
      return { ok: true, sha: a.sha, say: a.verdict === "pass" ? "Recorded for this revision only. New commits need a new review." : "Recorded. The author was told." };
    },
  }),
  read({
    name: "guard.metrics", title: "See whether safeguards help", core: true, args: { days: opt(num("How many days back; 90 if left out")) },
    run: async (ctx, c, a) => {
      const days = Math.min(365, Math.max(7, Math.round(a.days ?? 90))), since = c.now - days * DAY_MS, shut = await shutRepos(ctx, c);
      const [guards, corrections, hits, exceptions, checks, prs, events] = await Promise.all([
        guardsOf(ctx, c), correctionsOf(ctx, c), ctx.db.query("guard_hits").withIndex("by_at", (q) => q.eq("tenant", c.tenant).gte("at", since)).order("desc").take(3000), ctx.db.query("guard_exceptions").withIndex("by_guard", (q) => q.eq("tenant", c.tenant)).collect(),
        ctx.db.query("change_checks").withIndex("by_at", (q) => q.eq("tenant", c.tenant).gte("at", since)).order("desc").take(1000), ctx.db.query("pull_requests").withIndex("by_repo", (q) => q.eq("tenant", c.tenant)).collect(),
        ctx.db.query("events").withIndex("by_tenant_at", (q) => q.eq("tenant", c.tenant).gte("at", since)).order("desc").take(4000),
      ]);
      const see = <T extends { repo: string }>(x: T[]) => x.filter((r) => !shut.has(r.repo));
      const mine = guards.filter((g) => !g.repos.some((r) => shut.has(r)));
      const cor = see(corrections), hit = see(hits), chk = see(checks), merged = see(prs).filter((p) => (p.mergedAt ?? 0) > since);
      const reviewed = merged.filter((p) => p.reviews.length), first = reviewed.filter((p) => [...p.reviews].sort((x, y) => x.at - y.at)[0]!.state === "approved");
      const reopened = events.filter((e) => e.type === "coord" && e.payloadJson.includes('"op":"item.reopen"')).length;
      const rate = (n: number, d: number) => (d ? Math.round((100 * n) / d) : null);
      // Per started safeguard: how often its mistake came back, before against after, per 30 days.
      const effect = mine.filter((g) => g.startedAt).map((g) => {
        const own = cor.filter((r) => r.cause === g.cause), before = own.filter((r) => r.at <= g.startedAt!), after = own.filter((r) => r.at > g.startedAt!);
        const spanBefore = Math.max(1, (g.startedAt! - Math.min(...before.map((r) => r.at), g.startedAt!)) / DAY_MS), spanAfter = Math.max(1, (c.now - g.startedAt!) / DAY_MS);
        const h = hit.filter((x) => x.guardId === g.guardId);
        return { id: g.guardId, title: g.title, level: g.level, before: before.length, after: after.length, perMonthBefore: Math.round((300 * before.length) / Math.max(30, spanBefore)) / 10, perMonthAfter: Math.round((300 * after.length) / Math.max(30, spanAfter)) / 10, days: Math.floor(spanAfter), caught: h.filter((x) => !x.wrong && x.outcome !== "excepted").length, wrong: h.filter((x) => x.wrong).length, enough: spanAfter >= 30 };
      });
      return {
        ok: true, days, effect,
        // Counted from the newest back. Said when the period holds more than was read.
        ...(hits.length === 3000 || checks.length === 1000 || events.length === 4000 ? { countedFrom: Math.max(hits.length === 3000 ? hits.at(-1)!.at : 0, checks.length === 1000 ? checks.at(-1)!.at : 0, events.length === 4000 ? events.at(-1)!.at : 0) } : {}),
        numbers: {
          recurred: { n: cor.filter((r) => r.at > since && mine.some((g) => g.cause === r.cause && g.startedAt && r.at > g.startedAt)).length, of: cor.filter((r) => r.at > since).length },
          regressions: cor.filter((r) => r.at > since && r.kind === "regression").length, caught: hit.filter((h) => !h.wrong && h.outcome !== "excepted").length, wrong: hit.filter((h) => h.wrong).length,
          exceptions: { open: exceptions.filter((e) => !shut.has(e.repo) && e.state === "agreed" && e.until > c.now).length, asked: exceptions.filter((e) => !shut.has(e.repo) && e.state === "asked").length },
          rework: { n: merged.filter((p) => p.reviews.some((r) => r.state === "changes_requested")).length + reopened, of: merged.length },
          firstPass: { percent: rate(first.length, reviewed.length), n: first.length, of: reviewed.length },
          verified: { n: chk.filter((k) => prs.some((p) => p.repo === k.repo && p.checks.some((x) => x.sha === k.sha && x.name === "lattice-safeguards" && x.conclusion === "success"))).length, of: chk.length },
        },
      };
    },
  }),
];

/** What this person may know about safeguards, for lists that only point at one. */
export async function sightOf(ctx: Db, c: Caller) {
  const [reach, guards, exceptions] = await Promise.all([reachOf(ctx, c), guardsOf(ctx, c), ctx.db.query("guard_exceptions").withIndex("by_guard", (q) => q.eq("tenant", c.tenant)).collect()]);
  const { shut } = reach, seen = new Set(guards.filter((g) => !g.repos.some((r) => shut.has(r))).map((g) => g.guardId)), of = new Map(exceptions.map((e) => [e.exceptionId, e.guardId]));
  return { reach, repo: (r: string) => !shut.has(normalizeRepo(r)), guard: (id: string) => seen.has(id), exception: (id: string) => seen.has(of.get(id) ?? "") };
}
export type Sight = Awaited<ReturnType<typeof sightOf>>;

/** Exceptions this person may decide about. */
export async function exceptionsFor(ctx: QueryCtx, c: Caller) {
  const [asked, can, guards, sight] = await Promise.all([ctx.db.query("guard_exceptions").withIndex("by_guard", (q) => q.eq("tenant", c.tenant)).collect(), accessOf(ctx, c), guardsOf(ctx, c), sightOf(ctx, c)]);
  return asked.filter((e) => e.state === "asked" && sight.guard(e.guardId) && atLeast(can.get(e.repo), "maintain")).map((e) => ({ ...exceptionView(e), title: guards.find((g) => g.guardId === e.guardId)!.title }));
}

const exceptionView = (e: Doc<"guard_exceptions">) => ({ id: e.exceptionId, guard: e.guardId, repo: e.repo, path: e.path, why: e.why, until: e.until, by: e.by, state: e.state, decidedBy: e.decidedBy });
